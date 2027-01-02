//go:build integration

package sidecar

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEndToEndSearchStreamDownloadSettings(t *testing.T) {
	mgr := NewManager()
	if err := mgr.Start(); err != nil {
		t.Fatalf("start sidecar: %v", err)
	}
	defer mgr.Shutdown()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	// 1. Settings GET
	st, body, err := mgr.Forward(ctx, http.MethodGet, "/api/settings", "")
	if err != nil || st != 200 || !strings.Contains(body, `"ok":true`) {
		t.Fatalf("settings failed: st=%d err=%v body=%s", st, err, body)
	}

	// 2. Search kuwo
	st, body, err = mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"晴天 周杰伦","sources":["kuwo"],"limit":3,"probe":true}`)
	if err != nil || st != 200 {
		t.Fatalf("search failed: st=%d err=%v body=%s", st, err, body)
	}
	var sr struct {
		OK    bool `json:"ok"`
		Items []struct {
			ID     string `json:"id"`
			Src    string `json:"src"`
			Name   string `json:"name"`
			Artist string `json:"artist"`
			Album  string `json:"album"`
			Ext    string `json:"ext"`
			URL    string `json:"url"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(body), &sr); err != nil || !sr.OK || len(sr.Items) == 0 {
		t.Fatalf("unexpected search result: %s", body)
	}
	song := sr.Items[0]

	// 3. Stream Range 206 via MediaHandler (token-authenticated path with .ext for WKWebView AVFoundation)
	info := mgr.Info()
	streamURL := info.MediaBaseURL + "/stream." + song.Ext + "?src=" + song.Src + "&id=" + song.ID + "&ext=" + song.Ext
	for _, rng := range []string{"bytes=0-1", "bytes=0-15"} {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, streamURL, nil)
		req.Header.Set("Range", rng)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("stream request (%s) failed: %v", rng, err)
		}
		chunk, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		ct := resp.Header.Get("Content-Type")
		if resp.StatusCode != 206 && resp.StatusCode != 200 {
			t.Fatalf("stream (%s): expected 206/200, got %d body=%q", rng, resp.StatusCode, string(chunk))
		}
		if ct != "audio/flac" {
			t.Fatalf("stream (%s): expected Content-Type audio/flac, got %q", rng, ct)
		}
		if rng == "bytes=0-15" && (len(chunk) < 4 || string(chunk[:4]) != "fLaC") {
			t.Fatalf("expected fLaC header, got %q", string(chunk))
		}
	}

	// 3b. Cover proxy returns valid image bytes with Cache-Control
	covResp, err := http.Get(info.MediaBaseURL + "/cover?src=" + song.Src + "&id=" + song.ID)
	if err != nil {
		t.Fatalf("cover request failed: %v", err)
	}
	covBytes, _ := io.ReadAll(covResp.Body)
	covResp.Body.Close()
	if covResp.StatusCode != 200 || len(covBytes) < 512 {
		t.Fatalf("expected 200 cover image, got st=%d len=%d ct=%q", covResp.StatusCode, len(covBytes), covResp.Header.Get("Content-Type"))
	}

	// 4. Native Go DownloadTrack to temp dir
	tmpOut := filepath.Join(t.TempDir(), "dl")
	dl := mgr.DownloadTrack(ctx, DownloadTrackRequest{
		ID:        song.ID,
		Src:       song.Src,
		Name:      song.Name,
		Artist:    song.Artist,
		Album:     song.Album,
		Ext:       song.Ext,
		URL:       song.URL,
		OutDir:    tmpOut,
		Mode:      "download",
		WantLyric: true,
		Cover:     true,
	})
	if !dl.OK || dl.Bytes < 100000 {
		t.Fatalf("download failed: %+v", dl)
	}
	if _, err := os.Stat(dl.Path); err != nil {
		t.Fatalf("downloaded file missing: %v", err)
	}
	t.Logf("E2E OK: downloaded %s (%s, lyric=%d bytes, cover=%s)", dl.Path, dl.SizeText, dl.LyricBytes, dl.CoverPath)

	// 5. Concurrency test: while searchLane is busy with netease, fastLane must serve /api/track/url immediately.
	searchDone := make(chan struct{})
	go func() {
		defer close(searchDone)
		_, _, _ = mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"周杰伦","sources":["netease"],"limit":5,"probe":true,"probeBudget":5000}`)
	}()
	time.Sleep(150 * time.Millisecond)
	t0 := time.Now()
	rs, err := mgr.resolveStreamURLCached(ctx, song.Src, song.ID, false, true)
	elapsed := time.Since(t0)
	if err != nil || rs.URL == "" {
		t.Fatalf("concurrent fastLane resolveStreamURLCached failed: %v", err)
	}
	if elapsed > 3*time.Second {
		t.Fatalf("fastLane was blocked by searchLane! elapsed=%v", elapsed)
	}
	t.Logf("Concurrent fastLane OK in %v while searchLane was busy", elapsed)
	<-searchDone
}

func TestSearchPreemptionMidFlight(t *testing.T) {
	mgr := NewManager()
	if err := mgr.Start(); err != nil {
		t.Fatalf("start sidecar: %v", err)
	}
	defer mgr.Shutdown()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	firstDone := make(chan error, 1)
	go func() {
		_, _, err := mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"周杰伦","sources":["netease","kugou","qq"],"limit":10,"probe":true,"probeBudget":5000}`)
		firstDone <- err
	}()

	time.Sleep(250 * time.Millisecond)

	t0 := time.Now()
	st, body, err := mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"稻香","sources":["kuwo"],"limit":5,"probe":true,"probeBudget":5000}`)
	elapsed := time.Since(t0)
	if err != nil || st != 200 {
		t.Fatalf("preempting search failed: st=%d err=%v body=%s", st, err, body)
	}
	var sr struct {
		OK      bool   `json:"ok"`
		Keyword string `json:"keyword"`
		Items   []struct {
			Name string `json:"name"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(body), &sr); err != nil || !sr.OK || sr.Keyword != "稻香" || len(sr.Items) == 0 {
		t.Fatalf("unexpected preempted search result: %s", body)
	}
	if elapsed > 8*time.Second {
		t.Fatalf("preempting search was too slow: %v", elapsed)
	}

	select {
	case <-firstDone:
	case <-time.After(3 * time.Second):
		t.Fatalf("first search was not cancelled promptly")
	}
}

func TestIntegrationMultiSourceStreamAndStuckRecovery(t *testing.T) {
	mgr := NewManager()
	if err := mgr.Start(); err != nil {
		t.Fatalf("start sidecar: %v", err)
	}
	defer mgr.Shutdown()

	info := mgr.Info()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	// 1. Verify kuwo and netease search -> harvested/resolved /stream.<ext> with Range 0-1 & 0-15 + WKWebView Origin
	for _, src := range []string{"kuwo", "netease"} {
		st, body, err := mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"晴天 周杰伦","sources":["`+src+`"],"limit":3,"probe":true,"probeBudget":5000}`)
		if err != nil || st != 200 {
			t.Fatalf("[%s] search failed: st=%d err=%v", src, st, err)
		}
		var sr struct {
			Items []struct {
				ID           string `json:"id"`
				Src          string `json:"src"`
				Ext          string `json:"ext"`
				Downloadable bool   `json:"downloadable"`
			} `json:"items"`
		}
		if err := json.Unmarshal([]byte(body), &sr); err != nil {
			t.Fatalf("[%s] decode search: %v", src, err)
		}
		var pickedID, pickedExt string
		for _, it := range sr.Items {
			if it.Downloadable && it.ID != "" {
				pickedID = it.ID
				pickedExt = it.Ext
				if pickedExt == "" {
					pickedExt = "mp3"
				}
				break
			}
		}
		if pickedID == "" {
			t.Logf("[%s] no downloadable track returned right now", src)
			continue
		}
		streamURL := info.MediaBaseURL + "/stream." + pickedExt + "?src=" + src + "&id=" + pickedID + "&ext=" + pickedExt
		for _, origin := range []string{"", "mygo://localhost"} {
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, streamURL, nil)
			req.Header.Set("Range", "bytes=0-15")
			if origin != "" {
				req.Header.Set("Origin", origin)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("[%s] stream (origin=%q) error: %v", src, origin, err)
			}
			chunk, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != 206 && resp.StatusCode != 200 {
				t.Fatalf("[%s] stream (origin=%q): want 206/200, got %d body=%q", src, origin, resp.StatusCode, string(chunk))
			}
			t.Logf("[%s] origin=%q -> st=%d ct=%q cr=%q ar=%q magic=%q",
				src, origin, resp.StatusCode, resp.Header.Get("Content-Type"),
				resp.Header.Get("Content-Range"), resp.Header.Get("Accept-Ranges"), string(chunk[:min(len(chunk), 4)]))
		}
	}

	// 2. Simulate Search #1 stuck on slow qq source -> caller ctx cancels at 600ms -> Search #2 (kuwo) must return fast (<3s)!
	slowCtx, slowCancel := context.WithTimeout(ctx, 600*time.Millisecond)
	_, _, slowErr := mgr.Forward(slowCtx, http.MethodPost, "/api/search", `{"keyword":"周杰伦","sources":["qq"],"limit":5,"probe":true,"probeBudget":5000}`)
	slowCancel()
	t.Logf("Simulated slow qq search cancelled: err=%v", slowErr)

	t0 := time.Now()
	st2, body2, err2 := mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"稻香","sources":["kuwo"],"limit":3,"probe":true,"probeBudget":5000}`)
	elapsed := time.Since(t0)
	if err2 != nil || st2 != 200 || !strings.Contains(body2, `"ok":true`) {
		t.Fatalf("Search #2 after cancelled qq failed: st=%d err=%v body=%s", st2, err2, body2)
	}
	if elapsed > 4*time.Second {
		t.Fatalf("Search #2 was still blocked after cancelled slow search: elapsed=%v", elapsed)
	}
	t.Logf("Search #2 after cancelled slow qq succeeded in %v!", elapsed)
}
