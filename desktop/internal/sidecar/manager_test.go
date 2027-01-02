package sidecar

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// tinyValidPNG is a minimal 1x1 PNG image (67 bytes) for cover proxy tests.
var tinyValidPNG = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
	0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
	0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
	0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
	0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
	0x44, 0xae, 0x42, 0x60, 0x82,
}

func makeFakeAudioPayload(size int) []byte {
	buf := make([]byte, size)
	copy(buf, []byte("fLaC\x00\x00\x00\x22"))
	for i := 8; i < size; i++ {
		buf[i] = byte((i*31 + 7) & 0xff)
	}
	return buf
}

func newTestManagerWithMockFastLane(t *testing.T, handler http.Handler) (*Manager, string) {
	t.Helper()
	ts := httptest.NewServer(handler)
	t.Cleanup(ts.Close)

	m := NewManager()
	m.token = "test-session-token-abc"
	m.coverCacheDir = filepath.Join(t.TempDir(), "covers")
	m.fastLane.mu.Lock()
	m.fastLane.baseURL = ts.URL
	m.fastLane.exited = false
	m.fastLane.handshake = Handshake{Ready: true, Port: 1, PluginOk: true, Sources: 5}
	m.fastLane.mu.Unlock()

	if err := m.startMediaProxy(m.token); err != nil {
		t.Fatalf("startMediaProxy: %v", err)
	}
	t.Cleanup(m.Shutdown)
	return m, m.Info().MediaBaseURL
}

func TestMediaHandlerTokenAndCORS(t *testing.T) {
	m, baseURL := newTestManagerWithMockFastLane(t, http.NotFoundHandler())
	dir := t.TempDir()
	m.RegisterAllowedDir(dir)
	audioFile := filepath.Join(dir, "sample.flac")
	if err := os.WriteFile(audioFile, makeFakeAudioPayload(4096), 0o644); err != nil {
		t.Fatal(err)
	}

	u, _ := url.Parse(baseURL)
	hostRoot := u.Scheme + "://" + u.Host

	// 1. Missing or invalid token -> 403
	for _, bad := range []string{
		hostRoot + "/file?path=" + url.QueryEscape(audioFile),
		hostRoot + "/wrong-token/file?path=" + url.QueryEscape(audioFile),
		hostRoot + "/wrong-token/stream?src=kuwo&id=1",
	} {
		resp, err := http.Get(bad)
		if err != nil {
			t.Fatalf("GET %s: %v", bad, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("GET %s: want 403, got %d", bad, resp.StatusCode)
		}
	}

	// 2. Trusted origin gets exact Origin echo (NEVER *), Vary: Origin, and OPTIONS 204
	req, _ := http.NewRequest(http.MethodOptions, baseURL+"/file?path="+url.QueryEscape(audioFile), nil)
	req.Header.Set("Origin", "mygo://localhost")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("trusted OPTIONS: want 204, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "mygo://localhost" {
		t.Fatalf("trusted ACAO: want mygo://localhost, got %q", got)
	}
	if got := resp.Header.Get("Vary"); !strings.Contains(got, "Origin") {
		t.Fatalf("expected Vary: Origin, got %q", got)
	}

	// 3. Untrusted origin must NOT receive ACAO, and OPTIONS returns 403
	req2, _ := http.NewRequest(http.MethodOptions, baseURL+"/file?path="+url.QueryEscape(audioFile), nil)
	req2.Header.Set("Origin", "https://evil.example")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusForbidden {
		t.Fatalf("untrusted OPTIONS: want 403, got %d", resp2.StatusCode)
	}
	if got := resp2.Header.Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("untrusted origin must not receive ACAO, got %q", got)
	}

	req3, _ := http.NewRequest(http.MethodGet, baseURL+"/file?path="+url.QueryEscape(audioFile), nil)
	req3.Header.Set("Origin", "https://evil.example")
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	resp3.Body.Close()
	if got := resp3.Header.Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("untrusted GET must not receive ACAO, got %q", got)
	}
}

func TestMediaHandlerFileConfinement(t *testing.T) {
	m, baseURL := newTestManagerWithMockFastLane(t, http.NotFoundHandler())
	allowedDir := t.TempDir()
	outsideDir := t.TempDir()
	m.RegisterAllowedDir(allowedDir)

	goodAudio := filepath.Join(allowedDir, "ok.flac")
	nonAudio := filepath.Join(allowedDir, "secret.txt")
	outsideAudio := filepath.Join(outsideDir, "outside.flac")
	symlinkEscape := filepath.Join(allowedDir, "link.flac")

	_ = os.WriteFile(goodAudio, makeFakeAudioPayload(1024), 0o644)
	_ = os.WriteFile(nonAudio, []byte("top-secret"), 0o644)
	_ = os.WriteFile(outsideAudio, makeFakeAudioPayload(1024), 0o644)
	_ = os.Symlink(outsideAudio, symlinkEscape)

	// Allowed audio file -> 200
	resp, err := http.Get(baseURL + "/file?path=" + url.QueryEscape(goodAudio))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("allowed audio: want 200, got %d", resp.StatusCode)
	}

	// Non-audio extension inside allowed dir -> 403
	resp, err = http.Get(baseURL + "/file?path=" + url.QueryEscape(nonAudio))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-audio ext: want 403, got %d", resp.StatusCode)
	}

	// Outside directory -> 403
	resp, err = http.Get(baseURL + "/file?path=" + url.QueryEscape(outsideAudio))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outside audio: want 403, got %d", resp.StatusCode)
	}

	// Traversal path -> 403
	traversal := filepath.Join(allowedDir, "..", filepath.Base(outsideDir), "outside.flac")
	resp, err = http.Get(baseURL + "/file?path=" + url.QueryEscape(traversal))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("traversal path: want 403, got %d", resp.StatusCode)
	}

	// Symlink escaping allowed dir -> 403
	resp, err = http.Get(baseURL + "/file?path=" + url.QueryEscape(symlinkEscape))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("symlink escape: want 403, got %d", resp.StatusCode)
	}
}

func TestMediaHandlerStreamSSRFBlockedAndSingleflightCache(t *testing.T) {
	audioData := makeFakeAudioPayload(64 * 1024)
	var cdnHits atomic.Int32
	var gotReferer atomic.Value
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cdnHits.Add(1)
		gotReferer.Store(r.Header.Get("Referer"))
		w.Header().Set("Content-Type", "audio/flac")
		http.ServeContent(w, r, "song.flac", time.Now(), bytes.NewReader(audioData))
	}))
	defer cdn.Close()

	var resolveCalls atomic.Int32
	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/track/url" {
			resolveCalls.Add(1)
			time.Sleep(40 * time.Millisecond) // allow concurrent callers to hit singleflight
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":       true,
				"url":      cdn.URL + "/song.flac",
				"coverUrl": cdn.URL + "/cover.png",
				"headers":  []string{"TestUA/1.0", "Referer: https://y.qq.com/"},
			})
			return
		}
		http.NotFound(w, r)
	})

	m, baseURL := newTestManagerWithMockFastLane(t, sidecarMux)

	// 1. Open SSRF ?url= without src/id -> 400
	resp, err := http.Get(baseURL + "/stream?url=" + url.QueryEscape(cdn.URL+"/song.flac"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("open ?url= without src/id: want 400, got %d", resp.StatusCode)
	}

	// 2. Default SSRF protection blocks loopback upstream resolved by sidecar
	resp, err = http.Get(baseURL + "/stream?src=qq&id=100")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("loopback upstream must be blocked (502), got %d", resp.StatusCode)
	}

	// 3. Now enable loopback upstream ONLY for testing Range + singleflight + cache + refresh
	m.allowLoopbackUpstream = true
	resolveCalls.Store(0)
	m.streamCacheMu.Lock()
	m.streamCache = make(map[string]resolvedStream)
	m.streamCacheMu.Unlock()

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodGet, baseURL+"/stream?src=qq&id=200&ext=flac", nil)
			req.Header.Set("Range", "bytes=0-15")
			r, rerr := http.DefaultClient.Do(req)
			if rerr != nil {
				t.Errorf("concurrent range stream failed: %v", rerr)
				return
			}
			chunk, _ := io.ReadAll(r.Body)
			r.Body.Close()
			if r.StatusCode != http.StatusPartialContent {
				t.Errorf("want 206, got %d", r.StatusCode)
			}
			if string(chunk[:4]) != "fLaC" {
				t.Errorf("unexpected chunk magic: %q", string(chunk[:4]))
			}
		}()
	}
	wg.Wait()

	if calls := resolveCalls.Load(); calls != 1 {
		t.Fatalf("singleflight + cache failed: expected 1 /api/track/url call, got %d", calls)
	}
	if ref, _ := gotReferer.Load().(string); ref != "https://y.qq.com/" {
		t.Fatalf("source Referer header not propagated: got %q", ref)
	}

	// 4. HEAD request returns headers with empty body
	headReq, _ := http.NewRequest(http.MethodHead, baseURL+"/stream?src=qq&id=200&ext=flac", nil)
	headResp, err := http.DefaultClient.Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	headBody, _ := io.ReadAll(headResp.Body)
	headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK || len(headBody) != 0 {
		t.Fatalf("HEAD stream failed: status=%d bodyLen=%d", headResp.StatusCode, len(headBody))
	}

	// 5. refresh=1 forces cache invalidation and re-resolution
	reqRef, _ := http.NewRequest(http.MethodGet, baseURL+"/stream?src=qq&id=200&ext=flac&refresh=1", nil)
	reqRef.Header.Set("Range", "bytes=0-7")
	respRef, err := http.DefaultClient.Do(reqRef)
	if err != nil {
		t.Fatal(err)
	}
	respRef.Body.Close()
	if resolveCalls.Load() != 2 {
		t.Fatalf("refresh=1 should trigger 2nd resolve, got %d", resolveCalls.Load())
	}
}

func TestMediaHandlerCoverProxyCacheAndValidation(t *testing.T) {
	var coverFetches atomic.Int32
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/good.png":
			coverFetches.Add(1)
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyValidPNG)
		case "/bad.html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>not an image</html>"))
		case "/huge.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyValidPNG)
			_, _ = w.Write(make([]byte, maxCoverBytes+1024))
		default:
			http.NotFound(w, r)
		}
	}))
	defer cdn.Close()

	var urlResolves atomic.Int32
	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/track/url" {
			var body struct {
				NeedCover bool `json:"needCover"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if !body.NeedCover {
				t.Errorf("expected needCover:true on cover lookup")
			}
			urlResolves.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":       true,
				"url":      cdn.URL + "/audio.flac",
				"coverUrl": cdn.URL + "/good.png",
				"headers":  []string{"CoverUA/1.0"},
			})
			return
		}
		http.NotFound(w, r)
	})

	m, baseURL := newTestManagerWithMockFastLane(t, sidecarMux)

	// 1. SSRF protection blocks loopback cover URL by default -> 404
	resp, err := http.Get(baseURL + "/cover?url=" + url.QueryEscape(cdn.URL+"/good.png"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("blocked loopback cover: want 404, got %d", resp.StatusCode)
	}

	m.allowLoopbackUpstream = true

	// 2. Fetch by src+id (empty url) resolves via /api/track/url (needCover:true) + caches in memory & disk
	resp, err = http.Get(baseURL + "/cover?src=kuwo&id=777")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(body, tinyValidPNG) {
		t.Fatalf("cover fetch failed: status=%d len=%d", resp.StatusCode, len(body))
	}
	if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "max-age=86400") {
		t.Fatalf("missing Cache-Control header: %q", cc)
	}

	// 3. Clear memory cache and re-fetch -> must hit disk cache, NOT upstream CDN!
	m.coverMu.Lock()
	m.coverMem = make(map[string]coverEntry)
	m.coverMu.Unlock()

	resp2, err := http.Get(baseURL + "/cover?src=kuwo&id=777")
	if err != nil {
		t.Fatal(err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || !bytes.Equal(body2, tinyValidPNG) {
		t.Fatalf("disk-cached cover failed: status=%d", resp2.StatusCode)
	}
	if coverFetches.Load() != 1 || urlResolves.Load() != 1 {
		t.Fatalf("expected disk cache hit (fetches=%d resolves=%d)", coverFetches.Load(), urlResolves.Load())
	}

	// 4. Reject non-image HTML and oversized (>5MB) payloads with 404
	for _, badPath := range []string{"/bad.html", "/huge.png"} {
		r, rerr := http.Get(baseURL + "/cover?url=" + url.QueryEscape(cdn.URL+badPath))
		if rerr != nil {
			t.Fatal(rerr)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("cover %s: want 404, got %d", badPath, r.StatusCode)
		}
	}
}

func TestDownloadTrackSecurityValidationConcurrencyAndCover(t *testing.T) {
	goodAudio := makeFakeAudioPayload(64 * 1024)
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/good.flac":
			w.Header().Set("Content-Type", "audio/flac")
			_, _ = w.Write(goodAudio)
		case "/html.flac":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>403 Forbidden</body></html>"))
		case "/tiny.flac":
			w.Header().Set("Content-Type", "audio/flac")
			_, _ = w.Write(makeFakeAudioPayload(1024))
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyValidPNG)
		default:
			http.NotFound(w, r)
		}
	}))
	defer cdn.Close()

	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/track/url":
			var body struct {
				ID string `json:"id"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			target := cdn.URL + "/good.flac"
			if body.ID == "html" {
				target = cdn.URL + "/html.flac"
			} else if body.ID == "tiny" {
				target = cdn.URL + "/tiny.flac"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":       true,
				"url":      target,
				"coverUrl": cdn.URL + "/cover.png",
				"headers":  []string{"DL-UA/1.0"},
			})
		case "/api/track/lyric":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":  true,
				"lrc": "[00:01.00]Hello World\n",
			})
		default:
			http.NotFound(w, r)
		}
	})

	m, _ := newTestManagerWithMockFastLane(t, sidecarMux)
	m.allowLoopbackUpstream = true
	outDir := t.TempDir()

	// 1. Path traversal / unsupported extension blocked
	for _, badExt := range []string{"../../evil", "flac/../../escape", "exe"} {
		res := m.DownloadTrack(context.Background(), DownloadTrackRequest{
			ID: "1", Src: "kuwo", Name: "Song", Artist: "Singer", Ext: badExt, OutDir: outDir,
		})
		if res.OK {
			t.Fatalf("expected bad ext %q to fail, got %+v", badExt, res)
		}
	}

	// 2. HTML error page and <32KB tiny file rejected
	for _, badID := range []string{"html", "tiny"} {
		res := m.DownloadTrack(context.Background(), DownloadTrackRequest{
			ID: badID, Src: "kuwo", Name: "Bad-" + badID, Artist: "A", Ext: "flac", OutDir: outDir,
		})
		if res.OK {
			t.Fatalf("expected bad payload %q to fail, got %+v", badID, res)
		}
		if _, err := os.Stat(res.Path); !os.IsNotExist(err) {
			t.Fatalf("rejected file must not remain on disk: %s", res.Path)
		}
	}

	// 3. Concurrent downloads of the same song use unique .part temp files & produce valid audio + cover + lyric
	var wg sync.WaitGroup
	results := make([]DownloadTrackResult, 4)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx] = m.DownloadTrack(context.Background(), DownloadTrackRequest{
				ID:        "good1",
				Src:       "kuwo",
				Name:      "CON", // Windows reserved device name check
				Artist:    "Jay...",
				Ext:       "flac",
				OutDir:    outDir,
				WantLyric: true,
				Cover:     true,
				CoverURL:  cdn.URL + "/cover.png",
			})
		}(i)
	}
	wg.Wait()

	okCount := 0
	var finalPath, coverPath string
	for _, r := range results {
		if r.OK {
			okCount++
			finalPath = r.Path
			if r.CoverPath != "" {
				coverPath = r.CoverPath
			}
		}
	}
	if okCount == 0 || finalPath == "" {
		t.Fatalf("expected concurrent download success, got %+v", results)
	}
	raw, err := os.ReadFile(finalPath)
	if err != nil || !bytes.Equal(raw, goodAudio) {
		t.Fatalf("downloaded audio corrupted: err=%v len=%d", err, len(raw))
	}
	if coverPath == "" || !fileExists(coverPath) {
		t.Fatalf("expected cover .jpg saved alongside audio, got %q", coverPath)
	}
	// Verify no leftover .part files
	entries, _ := os.ReadDir(outDir)
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".part") {
			t.Fatalf("stray temp file left behind: %s", e.Name())
		}
	}
}

func TestSanitizeFilenameAndScanLocalFiles(t *testing.T) {
	cases := map[string]string{
		"CON":             "_CON",
		"nul.txt":         "_nul.txt",
		"a/b:c*d?e\"f<g>": "a_b_c_d_e_f_g_",
		"trailing...   ":  "trailing",
		"..":              "untitled",
		"hello\x00\x07\n": "hello",
	}
	for in, want := range cases {
		if got := sanitizeFilename(in); got != want {
			t.Fatalf("sanitizeFilename(%q) = %q, want %q", in, got, want)
		}
	}

	m := NewManager()
	outDir := t.TempDir()
	cacheDir := filepath.Join(outDir, "试听缓存")
	_ = os.MkdirAll(filepath.Join(cacheDir, "_lrc_tmp"), 0o755)
	_ = os.MkdirAll(filepath.Join(outDir, ".hidden"), 0o755)
	_ = os.MkdirAll(filepath.Join(outDir, "@eaDir"), 0o755)

	_ = os.WriteFile(filepath.Join(outDir, "晴天 - 周杰伦.flac"), makeFakeAudioPayload(2048), 0o644)
	_ = os.WriteFile(filepath.Join(outDir, "空歌手 - .mp3"), makeFakeAudioPayload(2048), 0o644)
	_ = os.WriteFile(filepath.Join(outDir, "note.txt"), []byte("ignore"), 0o644)
	_ = os.WriteFile(filepath.Join(outDir, ".hidden", "secret.flac"), makeFakeAudioPayload(2048), 0o644)
	_ = os.WriteFile(filepath.Join(outDir, "@eaDir", "thumb.flac"), makeFakeAudioPayload(2048), 0o644)
	_ = os.WriteFile(filepath.Join(cacheDir, "缓存曲 - 歌手.mp3"), makeFakeAudioPayload(2048), 0o644)
	_ = os.WriteFile(filepath.Join(cacheDir, "_lrc_tmp", "tmp.mp3"), makeFakeAudioPayload(2048), 0o644)

	dl, cached, normOut, normCache := m.ScanLocalFiles(outDir, "", "name_artist")
	if normOut != filepath.Clean(outDir) || normCache != filepath.Clean(cacheDir) {
		t.Fatalf("unexpected normalized dirs: out=%s cache=%s", normOut, normCache)
	}
	if len(dl) != 2 {
		t.Fatalf("expected 2 downloaded files (excluding cache/.hidden/@eaDir/txt), got %+v", dl)
	}
	if len(cached) != 1 || cached[0].Name != "缓存曲" || cached[0].Artist != "歌手" {
		t.Fatalf("expected 1 cached file (excluding _lrc_tmp), got %+v", cached)
	}
	// Verify empty-artist filename parsed without dropping or panicking
	foundEmptyArtist := false
	for _, f := range dl {
		if f.Filename == "空歌手 - .mp3" && f.Name == "空歌手" && f.Artist == "" {
			foundEmptyArtist = true
		}
	}
	if !foundEmptyArtist {
		t.Fatalf("expected empty-artist filename parsed cleanly, got %+v", dl)
	}
}

func TestValidateSidecarPathBlocksInjection(t *testing.T) {
	m, _ := newTestManagerWithMockFastLane(t, http.NotFoundHandler())
	for _, bad := range []string{"@evil.com/steal", "/other/path", "http://evil.com", "/api/x\r\nInject: 1"} {
		st, _, err := m.Forward(context.Background(), http.MethodGet, bad, "")
		if err == nil || st != http.StatusBadRequest {
			t.Fatalf("expected bad path %q rejected with 400, got st=%d err=%v", bad, st, err)
		}
	}
}

// TestHelperSidecarProcess runs as a lightweight mock sidecar subprocess when invoked with
// GO_WANT_MOCK_SIDECAR=1, exercising real process spawn, handshake prologue skipping,
// search preemption, aux-lane isolation, idle reclaim, and Shutdown races completely offline.
func TestHelperSidecarProcess(t *testing.T) {
	if os.Getenv("GO_WANT_MOCK_SIDECAR") != "1" {
		return
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(2)
	}
	port := ln.Addr().(*net.TCPAddr).Port

	mux := http.NewServeMux()
	var srv *http.Server
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/search", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Keyword string `json:"keyword"`
			DelayMs int    `json:"delayMs"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.DelayMs > 0 {
			time.Sleep(time.Duration(req.DelayMs) * time.Millisecond)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "keyword": req.Keyword, "pid": os.Getpid()})
	})
	mux.HandleFunc("/api/library/scan", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(450 * time.Millisecond)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "pid": os.Getpid()})
	})
	mux.HandleFunc("/api/shutdown", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		go func() {
			time.Sleep(15 * time.Millisecond)
			_ = srv.Close()
		}()
	})
	srv = &http.Server{Handler: mux}

	// Emit non-JSON prologue noise to verify Manager skips prologue lines safely.
	fmt.Println("[mock-sidecar] warming up...")
	_ = json.NewEncoder(os.Stdout).Encode(Handshake{
		Ready:        true,
		Host:         "127.0.0.1",
		Port:         port,
		PluginOk:     true,
		PluginStatus: "mock-ok",
		Sources:      3,
	})
	_ = os.Stdout.Sync()

	_ = srv.Serve(ln)
	os.Exit(0)
}

func newMockProcessManager(t *testing.T, idleTimeout time.Duration) *Manager {
	t.Helper()
	t.Setenv("GO_WANT_MOCK_SIDECAR", "1")
	m := NewManager()
	m.idleTimeout = idleTimeout
	m.resolvePathsFn = func() (string, string, string, string, error) {
		return os.Args[0], "mock.lenb", "", t.TempDir(), nil
	}
	m.buildCmdFn = func(binPath string, args []string) *exec.Cmd {
		cmdArgs := append([]string{"-test.run=^TestHelperSidecarProcess$", "--"}, args...)
		return exec.Command(binPath, cmdArgs...)
	}
	return m
}

func TestManagerLifecycleLazyReclaimPreemptionAndShutdownRace(t *testing.T) {
	m := newMockProcessManager(t, 450*time.Millisecond)
	if err := m.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer m.Shutdown()

	// 1. After Start(), ONLY fastLane is alive; searchLane is lazy!
	info := m.Info()
	if !info.Started || !info.FastAlive || info.SearchAlive {
		t.Fatalf("expected FastAlive=true SearchAlive=false after Start, got %+v", info)
	}

	// 2. Concurrent /api/library/scan on auxLane MUST survive searchLane preemption!
	libErrCh := make(chan error, 1)
	go func() {
		st, _, err := m.Forward(context.Background(), http.MethodPost, "/api/library/scan", `{}`)
		if err != nil || st != 200 {
			libErrCh <- fmt.Errorf("library scan failed: st=%d err=%v", st, err)
			return
		}
		libErrCh <- nil
	}()

	// Start a slow search on searchLane, then preempt immediately with a fast search.
	slowSearchDone := make(chan error, 1)
	go func() {
		_, _, err := m.Forward(context.Background(), http.MethodPost, "/api/search", `{"keyword":"slow","delayMs":3000}`)
		slowSearchDone <- err
	}()
	time.Sleep(120 * time.Millisecond)

	t0 := time.Now()
	st, body, err := m.Forward(context.Background(), http.MethodPost, "/api/search", `{"keyword":"fast","delayMs":0}`)
	if err != nil || st != 200 || !strings.Contains(body, `"fast"`) {
		t.Fatalf("preempting search failed: st=%d err=%v body=%s", st, err, body)
	}
	if time.Since(t0) > 2*time.Second {
		t.Fatalf("preempting search took too long: %v", time.Since(t0))
	}
	if !m.Info().SearchAlive {
		t.Fatalf("expected searchLane alive right after search")
	}
	select {
	case firstErr := <-slowSearchDone:
		if firstErr == nil {
			t.Fatalf("expected slow search to be cancelled by preemption")
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("slow search did not abort promptly")
	}

	// Library scan on auxLane must complete cleanly despite searchLane kill!
	if lerr := <-libErrCh; lerr != nil {
		t.Fatalf("auxLane was collateral-killed by search preemption: %v", lerr)
	}

	// 3. Idle reclaim automatically shuts down searchLane after idleTimeout
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !m.Info().SearchAlive {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if m.Info().SearchAlive {
		t.Fatalf("expected searchLane to be reclaimed after idle timeout")
	}

	// 4. Concurrent Shutdown() vs CancelSearch() / Forward() must not race or respawn orphans
	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); _, _, _ = m.Forward(context.Background(), http.MethodPost, "/api/search", `{"keyword":"race","delayMs":500}`) }()
	go func() { defer wg.Done(); time.Sleep(20 * time.Millisecond); m.CancelSearch() }()
	go func() { defer wg.Done(); time.Sleep(30 * time.Millisecond); m.Shutdown() }()
	wg.Wait()

	// Post-shutdown calls must be rejected without starting processes
	if err := m.Start(); err == nil {
		t.Fatalf("expected Start() after Shutdown() to fail")
	}
	if st, _, err := m.Forward(context.Background(), http.MethodGet, "/api/health", ""); err == nil || st != 503 {
		t.Fatalf("expected Forward after Shutdown to fail with 503, got st=%d err=%v", st, err)
	}
	if m.Info().FastAlive || m.Info().SearchAlive {
		t.Fatalf("expected all lanes dead after Shutdown, got %+v", m.Info())
	}
}

func TestSearchCancelViaCtxMarksDirtyAndNextSearchPreemptsImmediately(t *testing.T) {
	m := newMockProcessManager(t, 5*time.Minute)
	if err := m.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer m.Shutdown()

	// Simulate frontend AppService.sidecarRequest.with({ signal }) cancelling Search #1 mid-flight
	// (e.g. 12s single-source timeout or user re-search abort). Previously, cancelling ctx made
	// searchInFlight drop to 0 without killing the blocked single-threaded leno_vm, causing
	// Search #2 to stall behind Search #1!
	ctx1, cancel1 := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel1()

	st1, _, err1 := m.Forward(ctx1, http.MethodPost, "/api/search", `{"keyword":"stuck-qq","delayMs":4000}`)
	if err1 == nil || st1 != 499 {
		t.Fatalf("expected Search #1 aborted with 499, got st=%d err=%v", st1, err1)
	}

	// Search #2 arrives immediately after Search #1's ctx was cancelled (searchInFlight == 0).
	// It MUST NOT stall for 4s behind the old process.
	t0 := time.Now()
	st2, body2, err2 := m.Forward(context.Background(), http.MethodPost, "/api/search", `{"keyword":"instant-kuwo","delayMs":0}`)
	elapsed := time.Since(t0)
	if err2 != nil || st2 != 200 || !strings.Contains(body2, `"instant-kuwo"`) {
		t.Fatalf("Search #2 failed: st=%d err=%v body=%s", st2, err2, body2)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("Search #2 was blocked by dirty searchLane! elapsed=%v", elapsed)
	}
}

func TestSSRFPolicyAllowsFakeIPAndProxyBlocksLoopbackAndLAN(t *testing.T) {
	// Clash / Mihomo / Surge / Sing-box TUN Fake-IP (198.18.0.0/15) must be allowed.
	for _, allowed := range []string{"198.18.17.56", "198.19.0.1", "8.8.8.8", "1.1.1.1"} {
		ip := net.ParseIP(allowed)
		if isPrivateOrReservedIP(ip) {
			t.Fatalf("expected IP %s to be allowed, but was blocked", allowed)
		}
	}
	// Loopback, LAN RFC1918, link-local/metadata, and unspecified must remain blocked.
	for _, blocked := range []string{
		"127.0.0.1", "::1", "10.0.0.1", "172.16.0.1", "192.168.1.1",
		"169.254.169.254", "fe80::1", "fc00::1", "0.0.0.0",
	} {
		ip := net.ParseIP(blocked)
		if !isPrivateOrReservedIP(ip) {
			t.Fatalf("expected IP %s to be blocked by SSRF policy", blocked)
		}
	}

	// Configured HTTP_PROXY on loopback must be permitted by isConfiguredProxyAddr,
	// while unrelated loopback ports stay blocked.
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:7890")
	if !isConfiguredProxyAddr("127.0.0.1:7890") {
		t.Fatalf("expected configured HTTP_PROXY 127.0.0.1:7890 to be allowed")
	}
	if isConfiguredProxyAddr("127.0.0.1:9999") {
		t.Fatalf("expected unconfigured loopback 127.0.0.1:9999 to be denied")
	}

	// MIME parameter stripping and GET Content-Type filtering
	if got := normalizeAudioMIME("audio/mpeg; charset=UTF-8", "flac", ""); got != "audio/mpeg" {
		t.Fatalf("normalizeAudioMIME: want audio/mpeg, got %q", got)
	}
	req, _ := http.NewRequest(http.MethodGet, "https://example.com/a.mp3", nil)
	applyHeaders(req, []string{"MyUA/1.0", "Referer: https://music.163.com/", "Content-Type: application/x-www-form-urlencoded"})
	if req.Header.Get("Content-Type") != "" {
		t.Fatalf("GET request must not carry POST Content-Type header, got %q", req.Header.Get("Content-Type"))
	}
	if req.Header.Get("Referer") != "https://music.163.com/" {
		t.Fatalf("expected Referer preserved, got %q", req.Header.Get("Referer"))
	}
}

func TestHarvestProbedURLAndMagicMIMEOverride(t *testing.T) {
	flacPayload := makeFakeAudioPayload(64 * 1024)
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Simulate Netease CDN lying with "audio/mpeg; charset=UTF-8" for real fLaC audio bytes!
		w.Header().Set("Content-Type", "audio/mpeg; charset=UTF-8")
		http.ServeContent(w, r, "track-blob", time.Now(), bytes.NewReader(flacPayload))
	}))
	defer cdn.Close()

	var trackURLCalls atomic.Int32
	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/track/url" {
			trackURLCalls.Add(1)
			// Simulate Kugou VIP where directUrl returns empty after probe already found a URL.
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "url": ""})
			return
		}
		http.NotFound(w, r)
	})

	m, baseURL := newTestManagerWithMockFastLane(t, sidecarMux)
	m.allowLoopbackUpstream = true

	// Simulate trusted sidecar /api/search response harvested server-side into streamCache
	searchResp, _ := json.Marshal(map[string]any{
		"ok": true,
		"items": []map[string]any{
			{
				"src": "netease",
				"id":  "vip-flac-1",
				"url": cdn.URL + "/blob-no-ext",
			},
		},
	})
	m.harvestProbedTracksFromJSON(string(searchResp))

	// 1. Offset-0 Range request must use harvested URL (0 /api/track/url calls!) and override
	// lying "audio/mpeg; charset=UTF-8" to "audio/flac" via fLaC magic bytes.
	req1, _ := http.NewRequest(http.MethodGet, baseURL+"/stream.flac?src=netease&id=vip-flac-1&ext=flac", nil)
	req1.Header.Set("Range", "bytes=0-31")
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatal(err)
	}
	chunk1, _ := io.ReadAll(resp1.Body)
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusPartialContent || len(chunk1) != 32 || string(chunk1[:4]) != "fLaC" {
		t.Fatalf("unexpected chunk1: st=%d len=%d", resp1.StatusCode, len(chunk1))
	}
	if ct := resp1.Header.Get("Content-Type"); ct != "audio/flac" {
		t.Fatalf("expected magic-overridden audio/flac, got %q", ct)
	}
	if trackURLCalls.Load() != 0 {
		t.Fatalf("expected harvested URL used directly without /api/track/url call, got %d", trackURLCalls.Load())
	}

	// 2. Subsequent mid-song Range request (offset > 0, no magic bytes) must reuse DetectedMIME!
	req2, _ := http.NewRequest(http.MethodGet, baseURL+"/stream.flac?src=netease&id=vip-flac-1&ext=flac", nil)
	req2.Header.Set("Range", "bytes=1024-2047")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	chunk2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusPartialContent || len(chunk2) != 1024 {
		t.Fatalf("unexpected chunk2: st=%d len=%d", resp2.StatusCode, len(chunk2))
	}
	if ct := resp2.Header.Get("Content-Type"); ct != "audio/flac" {
		t.Fatalf("expected cached DetectedMIME audio/flac on mid-song Range, got %q", ct)
	}
}

func TestLocalSiblingCoverAndLyricAndExistsBackfill(t *testing.T) {
	goodAudio := makeFakeAudioPayload(64 * 1024)
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/song.flac":
			w.Header().Set("Content-Type", "audio/flac")
			_, _ = w.Write(goodAudio)
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyValidPNG)
		default:
			http.NotFound(w, r)
		}
	}))
	defer cdn.Close()

	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/track/url":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":       true,
				"url":      cdn.URL + "/song.flac",
				"coverUrl": cdn.URL + "/cover.png",
				"headers":  []string{"TestUA/1.0"},
			})
		case "/api/track/lyric":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":  true,
				"lrc": "[00:05.00]本地歌词测试\n",
			})
		default:
			http.NotFound(w, r)
		}
	})

	m, baseURL := newTestManagerWithMockFastLane(t, sidecarMux)
	m.allowLoopbackUpstream = true

	allowedDir := t.TempDir()
	outsideDir := t.TempDir()
	m.RegisterAllowedDir(allowedDir)

	// 1. /<tok>/cover?path=... reads sibling PNG/JPG cover with detected MIME & private cache header
	localAudio := filepath.Join(allowedDir, "晴天 - 周杰伦.flac")
	localCover := filepath.Join(allowedDir, "晴天 - 周杰伦.png")
	localLrc := filepath.Join(allowedDir, "晴天 - 周杰伦.lrc")
	_ = os.WriteFile(localAudio, goodAudio, 0o644)
	_ = os.WriteFile(localCover, tinyValidPNG, 0o644)
	_ = os.WriteFile(localLrc, []byte("\ufeff[00:01.00]故事的小黄花\n"), 0o644)

	resp, err := http.Get(baseURL + "/cover?path=" + url.QueryEscape(localAudio))
	if err != nil {
		t.Fatal(err)
	}
	covBody, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(covBody, tinyValidPNG) {
		t.Fatalf("local sibling cover failed: st=%d len=%d", resp.StatusCode, len(covBody))
	}
	if ct := resp.Header.Get("Content-Type"); ct != "image/png" {
		t.Fatalf("expected image/png for local sibling png, got %q", ct)
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "private, max-age=300" {
		t.Fatalf("expected private, max-age=300, got %q", cc)
	}

	// 2. Traversal / outside / symlink-escaping paths blocked with 403
	outsideAudio := filepath.Join(outsideDir, "secret.flac")
	_ = os.WriteFile(outsideAudio, goodAudio, 0o644)
	_ = os.WriteFile(filepath.Join(outsideDir, "secret.png"), tinyValidPNG, 0o644)
	_ = os.WriteFile(filepath.Join(outsideDir, "secret.lrc"), []byte("[00:00.00]secret"), 0o644)

	traversalPath := filepath.Join(allowedDir, "..", filepath.Base(outsideDir), "secret.flac")
	for _, bad := range []string{outsideAudio, traversalPath} {
		r, rerr := http.Get(baseURL + "/cover?path=" + url.QueryEscape(bad))
		if rerr != nil {
			t.Fatal(rerr)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusForbidden {
			t.Fatalf("cover traversal %q: want 403, got %d", bad, r.StatusCode)
		}
		if _, lerr := m.ReadLocalLyric(bad); lerr == nil {
			t.Fatalf("ReadLocalLyric traversal %q must return error", bad)
		}
	}

	// 3. No local cover -> 404 for src=local, fallback online when src+id provided
	noCoverAudio := filepath.Join(allowedDir, "无封面 - 歌手.mp3")
	_ = os.WriteFile(noCoverAudio, goodAudio, 0o644)
	r404, err := http.Get(baseURL + "/cover?path=" + url.QueryEscape(noCoverAudio) + "&src=local")
	if err != nil {
		t.Fatal(err)
	}
	r404.Body.Close()
	if r404.StatusCode != http.StatusNotFound {
		t.Fatalf("missing local cover without online id: want 404, got %d", r404.StatusCode)
	}
	rFallback, err := http.Get(baseURL + "/cover?path=" + url.QueryEscape(noCoverAudio) + "&src=kuwo&id=123")
	if err != nil {
		t.Fatal(err)
	}
	fbBody, _ := io.ReadAll(rFallback.Body)
	rFallback.Body.Close()
	if rFallback.StatusCode != http.StatusOK || !bytes.Equal(fbBody, tinyValidPNG) {
		t.Fatalf("online cover fallback failed: st=%d len=%d", rFallback.StatusCode, len(fbBody))
	}

	// 4. ReadLocalLyric reads sibling .lrc (stripping UTF-8 BOM) and returns "", nil when absent
	lrcText, err := m.ReadLocalLyric(localAudio)
	if err != nil || lrcText != "[00:01.00]故事的小黄花\n" {
		t.Fatalf("ReadLocalLyric: got %q err=%v", lrcText, err)
	}
	emptyLrc, err := m.ReadLocalLyric(noCoverAudio)
	if err != nil || emptyLrc != "" {
		t.Fatalf("ReadLocalLyric absent: want empty nil, got %q err=%v", emptyLrc, err)
	}

	// 5. DownloadTrack mode="cache" saves audio + .lrc + .jpg, and status="exists" backfills missing .lrc + .jpg
	cacheDir := filepath.Join(t.TempDir(), "试听缓存")
	dlCache := m.DownloadTrack(context.Background(), DownloadTrackRequest{
		ID:        "c1",
		Src:       "kuwo",
		Name:      "稻香",
		Artist:    "周杰伦",
		Ext:       "flac",
		CacheDir:  cacheDir,
		Mode:      "cache",
		WantLyric: true,
		Cover:     true,
		CoverURL:  cdn.URL + "/cover.png",
	})
	if !dlCache.OK || dlCache.Status != "done" || dlCache.LyricBytes == 0 || dlCache.CoverPath == "" {
		t.Fatalf("cache DownloadTrack should save audio+lrc+cover, got %+v", dlCache)
	}
	cachedLrc := filepath.Join(cacheDir, "稻香 - 周杰伦.lrc")
	if !fileExists(cachedLrc) || !fileExists(dlCache.CoverPath) {
		t.Fatalf("expected cached lrc and cover on disk: lrc=%s cov=%s", cachedLrc, dlCache.CoverPath)
	}

	// Remove .lrc and .jpg, leaving only the audio file -> next DownloadTrack must hit status="exists" AND backfill both!
	_ = os.Remove(cachedLrc)
	_ = os.Remove(dlCache.CoverPath)
	dlBackfill := m.DownloadTrack(context.Background(), DownloadTrackRequest{
		ID:        "c1",
		Src:       "kuwo",
		Name:      "稻香",
		Artist:    "周杰伦",
		Ext:       "flac",
		CacheDir:  cacheDir,
		Mode:      "cache",
		WantLyric: true,
		Cover:     true,
		CoverURL:  cdn.URL + "/cover.png",
	})
	if !dlBackfill.OK || dlBackfill.Status != "exists" || dlBackfill.LyricBytes == 0 || dlBackfill.CoverPath == "" {
		t.Fatalf("exists DownloadTrack must backfill missing lrc & cover, got %+v", dlBackfill)
	}
	if !fileExists(cachedLrc) || !fileExists(dlBackfill.CoverPath) {
		t.Fatalf("backfilled lrc or cover missing on disk")
	}
}

func TestDownloadTrackFormatAgnosticDeduplication(t *testing.T) {
	goodAudio := makeFakeAudioPayload(64 * 1024)
	var audioDownloads atomic.Int32
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/song.flac":
			audioDownloads.Add(1)
			w.Header().Set("Content-Type", "audio/flac")
			_, _ = w.Write(goodAudio)
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyValidPNG)
		default:
			http.NotFound(w, r)
		}
	}))
	defer cdn.Close()

	sidecarMux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/track/url":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":       true,
				"url":      cdn.URL + "/song.flac",
				"coverUrl": cdn.URL + "/cover.png",
				"headers":  []string{"TestUA/1.0"},
			})
		case "/api/track/lyric":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":  true,
				"lrc": "[00:02.00]不重复下载测试\n",
			})
		default:
			http.NotFound(w, r)
		}
	})

	m, _ := newTestManagerWithMockFastLane(t, sidecarMux)
	m.allowLoopbackUpstream = true

	// Case 1: mode="download" — existing .mp3 in outDir blocks downloading .flac (even with swapped nameorder)
	outDir := filepath.Join(t.TempDir(), "dl")
	cacheDir := filepath.Join(t.TempDir(), "cache")
	_ = os.MkdirAll(outDir, 0o755)
	existingMP3 := filepath.Join(outDir, "周杰伦 - 晴天.mp3") // artist_name order!
	if err := os.WriteFile(existingMP3, goodAudio, 0o644); err != nil {
		t.Fatal(err)
	}

	res1 := m.DownloadTrack(context.Background(), DownloadTrackRequest{
		ID:        "d1",
		Src:       "kuwo",
		Name:      "晴天",
		Artist:    "周杰伦",
		Ext:       "flac",
		OutDir:    outDir,
		CacheDir:  cacheDir,
		NameOrder: "name_artist",
		Mode:      "download",
		WantLyric: true,
		Cover:     true,
		CoverURL:  cdn.URL + "/cover.png",
	})
	if !res1.OK || res1.Status != "exists" || res1.Path != existingMP3 {
		t.Fatalf("case 1: want exists returning %s, got %+v", existingMP3, res1)
	}
	if fileExists(filepath.Join(outDir, "晴天 - 周杰伦.flac")) {
		t.Fatalf("case 1: must not write duplicate .flac file")
	}
	if !fileExists(filepath.Join(outDir, "周杰伦 - 晴天.lrc")) || !fileExists(filepath.Join(outDir, "周杰伦 - 晴天.jpg")) {
		t.Fatalf("case 1: expected sibling .lrc and .jpg backfilled matching existing stem")
	}
	if audioDownloads.Load() != 0 {
		t.Fatalf("case 1: expected 0 upstream audio downloads, got %d", audioDownloads.Load())
	}

	// Case 2: mode="cache" — existing .mp3 in outDir prevents caching .flac into cacheDir!
	res2 := m.DownloadTrack(context.Background(), DownloadTrackRequest{
		ID:        "d1",
		Src:       "kuwo",
		Name:      "晴天",
		Artist:    "周杰伦",
		Ext:       "flac",
		OutDir:    outDir,
		CacheDir:  cacheDir,
		NameOrder: "name_artist",
		Mode:      "cache",
		WantLyric: true,
		Cover:     true,
		CoverURL:  cdn.URL + "/cover.png",
	})
	if !res2.OK || res2.Status != "exists" || res2.Path != existingMP3 {
		t.Fatalf("case 2: want exists returning outDir %s, got %+v", existingMP3, res2)
	}
	if _, err := os.Stat(filepath.Join(cacheDir, "晴天 - 周杰伦.flac")); !os.IsNotExist(err) {
		t.Fatalf("case 2: must not duplicate into cacheDir when already in outDir")
	}
	if audioDownloads.Load() != 0 {
		t.Fatalf("case 2: expected 0 upstream audio downloads, got %d", audioDownloads.Load())
	}

	// Case 3: mode="cache" — existing .mp3 in cacheDir prevents caching .flac AND backfills missing .lrc/.jpg next to it!
	_ = os.MkdirAll(cacheDir, 0o755)
	cachedMP3 := filepath.Join(cacheDir, "稻香 - 周杰伦.mp3")
	if err := os.WriteFile(cachedMP3, goodAudio, 0o644); err != nil {
		t.Fatal(err)
	}
	res3 := m.DownloadTrack(context.Background(), DownloadTrackRequest{
		ID:        "d2",
		Src:       "kuwo",
		Name:      "稻香",
		Artist:    "周杰伦",
		Ext:       "flac",
		OutDir:    outDir,
		CacheDir:  cacheDir,
		NameOrder: "name_artist",
		Mode:      "cache",
		WantLyric: true,
		Cover:     true,
		CoverURL:  cdn.URL + "/cover.png",
	})
	if !res3.OK || res3.Status != "exists" || res3.Path != cachedMP3 {
		t.Fatalf("case 3: want exists returning %s, got %+v", cachedMP3, res3)
	}
	if fileExists(filepath.Join(cacheDir, "稻香 - 周杰伦.flac")) {
		t.Fatalf("case 3: must not write duplicate .flac into cacheDir")
	}
	if !fileExists(filepath.Join(cacheDir, "稻香 - 周杰伦.lrc")) || !fileExists(filepath.Join(cacheDir, "稻香 - 周杰伦.jpg")) {
		t.Fatalf("case 3: expected sibling .lrc and .jpg backfilled next to cached .mp3")
	}
	if audioDownloads.Load() != 0 {
		t.Fatalf("case 3: expected 0 upstream audio downloads, got %d", audioDownloads.Load())
	}
}
