package sidecar

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Handshake matches the first JSON line emitted by sidecar/musicdl_server.leno.
type Handshake struct {
	Ready        bool   `json:"ready"`
	Host         string `json:"host"`
	Port         int    `json:"port"`
	PluginOk     bool   `json:"pluginOk"`
	PluginStatus string `json:"pluginStatus"`
	Sources      int    `json:"sources"`
	Error        string `json:"error"`
}

// RuntimeInfo describes the running sidecar lanes and local media proxy endpoints.
type RuntimeInfo struct {
	SidecarURL   string `json:"sidecarUrl"`
	SidecarToken string `json:"sidecarToken"`
	MediaBaseURL string `json:"mediaBaseUrl"`
	PluginOk     bool   `json:"pluginOk"`
	PluginStatus string `json:"pluginStatus"`
	SourcesCount int    `json:"sourcesCount"`
	Started      bool   `json:"started"`
	LastError    string `json:"lastError,omitempty"`
}

// lane represents a single isolated leno_vm process (either fast-interactive or search).
type lane struct {
	name          string
	startMu       sync.Mutex
	mu            sync.RWMutex
	cmd           *exec.Cmd
	waitDone      chan struct{}
	exited        bool
	baseURL       string
	handshake     Handshake
	lastErr       string
	lastStartTime time.Time
}

// Manager owns two isolated Leno headless sidecar lanes (fast + search) and the Go media Range proxy.
type Manager struct {
	mu           sync.RWMutex
	token        string
	mediaBaseURL string
	mediaSrv     *http.Server
	httpClient   *http.Client

	fastLane   *lane
	searchLane *lane

	// Search preemption state: Leno HTTP sidecar is single-threaded per lane, so an
	// in-flight /api/search blocks searchLane until completion. Tracking the active
	// search generation lets us abort stale Go HTTP calls and recycle searchLane
	// immediately when the user cancels or starts a new search mid-flight.
	searchMu       sync.Mutex
	searchGen      uint64
	searchInFlight int
	searchCancel   context.CancelFunc
}

func NewManager() *Manager {
	return &Manager{
		httpClient: &http.Client{
			Timeout: 45 * time.Second,
			Transport: &http.Transport{
				DisableKeepAlives: true,
			},
		},
		fastLane:   &lane{name: "fast"},
		searchLane: &lane{name: "search"},
	}
}

func generateToken() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("tok-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func (m *Manager) resolvePaths() (binPath, targetPath, pluginPath, workDir string, err error) {
	exe, _ := os.Executable()
	exeDir := filepath.Dir(exe)
	cwd, _ := os.Getwd()

	vmName := "leno_vm"
	lenoName := "leno"
	if runtime.GOOS == "windows" {
		vmName = "leno_vm.exe"
		lenoName = "leno.exe"
	}
	platDir := fmt.Sprintf("%s-%s", runtime.GOOS, runtime.GOARCH)

	packagedRoots := []string{
		exeDir,
		filepath.Join(exeDir, "..", "Resources"),
		filepath.Join(exeDir, "resources"),
		cwd,
		filepath.Join(cwd, "resources"),
		filepath.Join(cwd, "..", "..", "resources"),
	}
	for _, root := range packagedRoots {
		vmCandidates := []string{
			filepath.Join(root, "sidecar", vmName),
			filepath.Join(root, platDir, "sidecar", vmName),
		}
		lenb := filepath.Join(root, "sidecar", "musicdl_server.lenb")
		plug := filepath.Join(root, "sidecar", "plugins", "sources.bin")
		for _, vm := range vmCandidates {
			if fileExists(vm) && fileExists(lenb) {
				if !fileExists(plug) {
					plug = ""
				}
				return vm, lenb, plug, filepath.Dir(vm), nil
			}
		}
	}

	repoCandidates := []string{
		filepath.Join(cwd, ".."),
		cwd,
	}
	for _, repo := range repoCandidates {
		leno := filepath.Join(repo, "macos", "work", "build", lenoName)
		script := filepath.Join(repo, "sidecar", "musicdl_server.leno")
		plug := filepath.Join(repo, "plugins", "sources.bin")
		if fileExists(leno) && fileExists(script) {
			if !fileExists(plug) {
				plug = ""
			}
			return leno, script, plug, repo, nil
		}
	}

	return "", "", "", "", errors.New("未找到 Leno Sidecar 运行时或 musicdl_server.lenb")
}

func (m *Manager) startLane(l *lane) error {
	l.startMu.Lock()
	defer l.startMu.Unlock()

	l.mu.Lock()
	if l.cmd != nil && !l.exited && l.baseURL != "" {
		l.mu.Unlock()
		return nil
	}
	// Cooldown guard: prevent rapid restart loops.
	if !l.lastStartTime.IsZero() && time.Since(l.lastStartTime) < 3*time.Second {
		l.mu.Unlock()
		return errors.New("sidecar 重启冷却中，请稍后重试")
	}
	oldCmd := l.cmd
	l.cmd = nil
	l.baseURL = ""
	l.lastStartTime = time.Now()
	l.mu.Unlock()

	if oldCmd != nil && oldCmd.Process != nil {
		_ = oldCmd.Process.Kill()
	}

	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()

	binPath, targetPath, pluginPath, workDir, err := m.resolvePaths()
	if err != nil {
		l.setErr(err)
		return err
	}

	home, _ := os.UserHomeDir()
	defaultOutDir := filepath.Join(home, "Music", "LenoMusic")
	args := []string{targetPath, "--port", "0", "--token", tok, "--outdir", defaultOutDir}
	if pluginPath != "" {
		args = append(args, "--plugin", pluginPath)
	}

	cmd := exec.Command(binPath, args...)
	cmd.Dir = workDir
	configureCmd(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		l.setErr(err)
		return err
	}
	// Drain stderr asynchronously so child never blocks on pipe buffers.
	stderr, err := cmd.StderrPipe()
	if err != nil {
		l.setErr(err)
		return err
	}

	if err := cmd.Start(); err != nil {
		l.setErr(err)
		return fmt.Errorf("启动 sidecar(%s) 失败: %w", l.name, err)
	}

	var stderrMu sync.Mutex
	var stderrBuf strings.Builder
	go func() {
		buf := make([]byte, 1024)
		for {
			n, rerr := stderr.Read(buf)
			if n > 0 {
				stderrMu.Lock()
				if stderrBuf.Len() < 2048 {
					stderrBuf.Write(buf[:n])
				}
				stderrMu.Unlock()
			}
			if rerr != nil {
				return
			}
		}
	}()

	doneCh := make(chan Handshake, 1)
	errCh := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
		if scanner.Scan() {
			var h Handshake
			if err := json.Unmarshal([]byte(scanner.Text()), &h); err != nil {
				errCh <- fmt.Errorf("解析 sidecar(%s) 握手失败: %w", l.name, err)
				return
			}
			doneCh <- h
			for scanner.Scan() {
			}
			return
		}
		stderrMu.Lock()
		se := strings.TrimSpace(stderrBuf.String())
		stderrMu.Unlock()
		if se != "" {
			errCh <- fmt.Errorf("sidecar(%s) 未输出握手信息: %s", l.name, se)
			return
		}
		errCh <- fmt.Errorf("sidecar(%s) 未输出握手信息", l.name)
	}()

	select {
	case h := <-doneCh:
		if !h.Ready || h.Port <= 0 {
			_ = cmd.Process.Kill()
			e := fmt.Errorf("sidecar(%s) 启动失败: %s", l.name, h.Error)
			l.setErr(e)
			return e
		}
		done := make(chan struct{})
		l.mu.Lock()
		l.cmd = cmd
		l.waitDone = done
		l.exited = false
		l.handshake = h
		l.baseURL = fmt.Sprintf("http://127.0.0.1:%d", h.Port)
		l.lastErr = ""
		l.mu.Unlock()
		go func(c *exec.Cmd, ch chan struct{}) {
			_ = c.Wait()
			l.mu.Lock()
			if l.cmd == c {
				l.exited = true
				l.baseURL = ""
			}
			l.mu.Unlock()
			close(ch)
		}(cmd, done)
		return nil
	case e := <-errCh:
		_ = cmd.Process.Kill()
		l.setErr(e)
		return e
	case <-time.After(15 * time.Second):
		_ = cmd.Process.Kill()
		e := fmt.Errorf("等待 sidecar(%s) 启动超时", l.name)
		l.setErr(e)
		return e
	}
}

func (l *lane) setErr(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err != nil {
		l.lastErr = err.Error()
	}
}

func (l *lane) shutdown(client *http.Client, tok string) {
	l.mu.Lock()
	url := l.baseURL
	cmd := l.cmd
	done := l.waitDone
	l.cmd = nil
	l.waitDone = nil
	l.baseURL = ""
	l.exited = true
	l.mu.Unlock()

	if url != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, url+"/api/shutdown", strings.NewReader("{}"))
		req.Close = true
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		_, _ = client.Do(req)
		cancel()
	}
	if cmd != nil && cmd.Process != nil {
		if done != nil {
			select {
			case <-done:
			case <-time.After(1500 * time.Millisecond):
				_ = cmd.Process.Kill()
			}
		} else {
			_ = cmd.Process.Kill()
		}
	}
}

// Start launches the local media proxy and both isolated Sidecar lanes (fast + search).
func (m *Manager) Start() error {
	m.mu.Lock()
	if m.token == "" {
		m.token = generateToken()
	}
	tok := m.token
	m.mu.Unlock()

	if err := m.startMediaProxy(tok); err != nil {
		m.fastLane.setErr(err)
		return err
	}

	var wg sync.WaitGroup
	var fastErr, searchErr error
	wg.Add(2)
	go func() {
		defer wg.Done()
		fastErr = m.startLane(m.fastLane)
	}()
	go func() {
		defer wg.Done()
		searchErr = m.startLane(m.searchLane)
	}()
	wg.Wait()

	if fastErr != nil {
		return fastErr
	}
	return searchErr
}

func (m *Manager) Info() RuntimeInfo {
	m.mu.RLock()
	tok := m.token
	media := m.mediaBaseURL
	m.mu.RUnlock()

	m.fastLane.mu.RLock()
	fURL := m.fastLane.baseURL
	fAlive := fURL != "" && !m.fastLane.exited
	fHand := m.fastLane.handshake
	fErr := m.fastLane.lastErr
	m.fastLane.mu.RUnlock()

	m.searchLane.mu.RLock()
	sURL := m.searchLane.baseURL
	sAlive := sURL != "" && !m.searchLane.exited
	sHand := m.searchLane.handshake
	sErr := m.searchLane.lastErr
	m.searchLane.mu.RUnlock()

	started := fAlive || sAlive
	activeURL := fURL
	hand := fHand
	if !fAlive && sAlive {
		activeURL = sURL
		hand = sHand
	}
	lastErr := fErr
	if lastErr == "" {
		lastErr = sErr
	}
	return RuntimeInfo{
		SidecarURL:   activeURL,
		SidecarToken: tok,
		MediaBaseURL: media,
		PluginOk:     hand.PluginOk,
		PluginStatus: hand.PluginStatus,
		SourcesCount: hand.Sources,
		Started:      started,
		LastError:    lastErr,
	}
}

// Shutdown gracefully stops both sidecar lanes and the local media proxy.
func (m *Manager) Shutdown() {
	m.mu.RLock()
	tok := m.token
	srv := m.mediaSrv
	m.mu.RUnlock()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		m.fastLane.shutdown(m.httpClient, tok)
	}()
	go func() {
		defer wg.Done()
		m.searchLane.shutdown(m.httpClient, tok)
	}()
	wg.Wait()

	if srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = srv.Shutdown(ctx)
		cancel()
	}
}

func (m *Manager) pickLane(path string) *lane {
	if strings.HasPrefix(path, "/api/search") ||
		strings.HasPrefix(path, "/api/probe") ||
		strings.HasPrefix(path, "/api/import") ||
		strings.HasPrefix(path, "/api/library") {
		return m.searchLane
	}
	return m.fastLane
}

// killLaneIfGen kills a lane process only if searchGen still matches expectedGen,
// preventing a superseded search from killing a newer search's freshly started lane.
func (m *Manager) killLaneIfGen(l *lane, expectedGen uint64) {
	l.startMu.Lock()
	defer l.startMu.Unlock()

	m.searchMu.Lock()
	stillCurrent := m.searchGen == expectedGen
	m.searchMu.Unlock()
	if !stillCurrent {
		return
	}

	l.mu.Lock()
	oldCmd := l.cmd
	l.cmd = nil
	l.baseURL = ""
	l.exited = true
	l.lastStartTime = time.Time{}
	l.mu.Unlock()

	if oldCmd != nil && oldCmd.Process != nil {
		_ = oldCmd.Process.Kill()
	}
}

// CancelSearch aborts any in-flight /api/search request and, if searchLane is busy,
// kills the blocked searchLane and warms up a fresh process asynchronously.
func (m *Manager) CancelSearch() {
	m.searchMu.Lock()
	m.searchGen++
	gen := m.searchGen
	cancel := m.searchCancel
	m.searchCancel = nil
	busy := m.searchInFlight > 0
	m.searchMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if busy {
		m.killLaneIfGen(m.searchLane, gen)
		go func() {
			_ = m.startLane(m.searchLane)
		}()
	}
}

// forwardSearch handles /api/search with single-flight preemption: if a previous
// search is still blocking searchLane, it cancels the stale Go request and recycles
// searchLane immediately so the new search runs on a clean process.
func (m *Manager) forwardSearch(ctx context.Context, method, path, bodyJSON string) (int, string, error) {
	reqCtx, cancel := context.WithCancel(ctx)

	m.searchMu.Lock()
	m.searchGen++
	myGen := m.searchGen
	prevCancel := m.searchCancel
	m.searchCancel = cancel
	needRecycle := m.searchInFlight > 0
	m.searchInFlight++
	m.searchMu.Unlock()

	defer func() {
		cancel()
		m.searchMu.Lock()
		m.searchInFlight--
		if m.searchGen == myGen {
			m.searchCancel = nil
		}
		m.searchMu.Unlock()
	}()

	if prevCancel != nil {
		prevCancel()
	}
	if needRecycle {
		m.killLaneIfGen(m.searchLane, myGen)
	}
	if reqCtx.Err() != nil {
		return 499, `{"ok":false,"cancelled":true}`, reqCtx.Err()
	}

	l := m.searchLane
	l.mu.RLock()
	alive := l.baseURL != "" && !l.exited
	l.mu.RUnlock()
	if !alive {
		if err := m.startLane(l); err != nil {
			return 503, "", err
		}
	}
	if reqCtx.Err() != nil {
		return 499, `{"ok":false,"cancelled":true}`, reqCtx.Err()
	}

	status, body, err := m.forwardToLane(reqCtx, l, method, path, bodyJSON)
	if err != nil && reqCtx.Err() == nil {
		l.mu.RLock()
		dead := l.exited || l.baseURL == ""
		l.mu.RUnlock()
		if dead {
			if restartErr := m.startLane(l); restartErr == nil {
				return m.forwardToLane(reqCtx, l, method, path, bodyJSON)
			}
		}
	}
	return status, body, err
}

// Forward routes each API path to its dedicated lane (search vs fast-interactive).
// Only restarts a lane if its process has actually exited.
func (m *Manager) Forward(ctx context.Context, method, path, bodyJSON string) (int, string, error) {
	if path == "/api/search/cancel" {
		m.CancelSearch()
		return http.StatusOK, `{"ok":true,"cancelled":true}`, nil
	}
	if path == "/api/search" {
		return m.forwardSearch(ctx, method, path, bodyJSON)
	}

	l := m.pickLane(path)
	l.mu.RLock()
	alive := l.baseURL != "" && !l.exited
	l.mu.RUnlock()
	if !alive {
		if err := m.startLane(l); err != nil {
			return 503, "", err
		}
	}

	status, body, err := m.forwardToLane(ctx, l, method, path, bodyJSON)
	if err != nil && ctx.Err() == nil {
		l.mu.RLock()
		dead := l.exited || l.baseURL == ""
		l.mu.RUnlock()
		if dead {
			if restartErr := m.startLane(l); restartErr == nil {
				return m.forwardToLane(ctx, l, method, path, bodyJSON)
			}
		}
	}
	return status, body, err
}

func (m *Manager) forwardToLane(ctx context.Context, l *lane, method, path, bodyJSON string) (int, string, error) {
	l.mu.RLock()
	base := l.baseURL
	l.mu.RUnlock()
	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()
	if base == "" {
		return 503, "", fmt.Errorf("sidecar(%s) 尚未启动", l.name)
	}
	if method == "" {
		method = http.MethodGet
	}
	var bodyReader io.Reader
	if bodyJSON != "" && method != http.MethodGet && method != http.MethodHead {
		bodyReader = strings.NewReader(bodyJSON)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, bodyReader)
	if err != nil {
		return 0, "", err
	}
	req.Close = true
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return resp.StatusCode, "", err
	}
	return resp.StatusCode, string(raw), nil
}

func audioContentType(extOrURL string) string {
	low := strings.ToLower(extOrURL)
	if idx := strings.Index(low, "?"); idx >= 0 {
		low = low[:idx]
	}
	switch {
	case strings.HasSuffix(low, ".flac") || low == "flac":
		return "audio/flac"
	case strings.HasSuffix(low, ".mp3") || low == "mp3":
		return "audio/mpeg"
	case strings.HasSuffix(low, ".m4a") || strings.HasSuffix(low, ".aac") || low == "m4a" || low == "aac":
		return "audio/mp4"
	case strings.HasSuffix(low, ".ogg") || low == "ogg":
		return "audio/ogg"
	case strings.HasSuffix(low, ".wav") || low == "wav":
		return "audio/wav"
	default:
		return "audio/mpeg"
	}
}

func normalizeAudioMIME(ct, extHint, targetURL string) string {
	low := strings.ToLower(strings.TrimSpace(ct))
	if low == "audio/x-flac" || low == "application/flac" {
		return "audio/flac"
	}
	if low == "" || strings.Contains(low, "octet-stream") || strings.Contains(low, "text/") {
		if extHint != "" {
			return audioContentType(extHint)
		}
		return audioContentType(targetURL)
	}
	return ct
}

// MediaHandler serves /file and /stream with proper audio MIME types and Range support.
func (m *Manager) MediaHandler() http.Handler {
	handleFile := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		p := r.URL.Query().Get("path")
		if p == "" || !fileExists(p) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", audioContentType(p))
		http.ServeFile(w, r, p)
	}
	handleStream := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		src := r.URL.Query().Get("src")
		id := r.URL.Query().Get("id")
		direct := r.URL.Query().Get("url")
		extHint := r.URL.Query().Get("ext")
		targetURL, hdrs, err := m.resolveStreamURL(r.Context(), src, id, direct)
		if err != nil || targetURL == "" {
			http.Error(w, "failed to resolve stream url", http.StatusBadGateway)
			return
		}

		upReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, targetURL, nil)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		if rng := r.Header.Get("Range"); rng != "" {
			upReq.Header.Set("Range", rng)
		}
		for i, h := range hdrs {
			if i == 0 && !strings.Contains(h, ":") {
				upReq.Header.Set("User-Agent", h)
				continue
			}
			if k, v, ok := strings.Cut(h, ":"); ok {
				upReq.Header.Set(strings.TrimSpace(k), strings.TrimSpace(v))
			}
		}

		resp, err := m.httpClient.Do(upReq)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()

		w.Header().Set("Content-Type", normalizeAudioMIME(resp.Header.Get("Content-Type"), extHint, targetURL))
		for _, key := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
			if v := resp.Header.Get(key); v != "" {
				w.Header().Set(key, v)
			}
		}
		if w.Header().Get("Accept-Ranges") == "" {
			w.Header().Set("Accept-Ranges", "bytes")
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		switch {
		case strings.HasPrefix(p, "/file"), strings.HasPrefix(p, "/media/file"):
			handleFile(w, r)
		case strings.HasPrefix(p, "/stream"), strings.HasPrefix(p, "/media/stream"):
			handleStream(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

// DownloadParams describes a Go-native audio download request.
type DownloadParams struct {
	ID        string `json:"id"`
	Src       string `json:"src"`
	Name      string `json:"name"`
	Artist    string `json:"artist"`
	Album     string `json:"album"`
	Ext       string `json:"ext"`
	URL       string `json:"url"`
	OutDir    string `json:"outdir"`
	CacheDir  string `json:"cachedir"`
	NameOrder string `json:"nameorder"`
	Mode      string `json:"mode"` // "download" | "cache"
	WantLyric bool   `json:"wantLyric"`
	LyricOnly bool   `json:"lyricOnly"`
}

// DownloadResult reports the outcome of a Go-native download.
type DownloadResult struct {
	OK         bool   `json:"ok"`
	Path       string `json:"path"`
	Bytes      int64  `json:"bytes"`
	SizeText   string `json:"sizetext"`
	LyricBytes int    `json:"lyricBytes"`
	Status     string `json:"status"`
	Error      string `json:"error,omitempty"`
}

func sanitizeFilename(s string) string {
	repl := strings.NewReplacer(
		"/", "_", "\\", "_", ":", "_", "*", "_", "?", "_",
		"\"", "_", "<", "_", ">", "_", "|", "_", "\n", " ", "\r", " ",
	)
	out := strings.TrimSpace(repl.Replace(s))
	if out == "" {
		return "untitled"
	}
	return out
}

func fmtSize(n int64) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	kb := float64(n) / 1024
	if kb < 1024 {
		return fmt.Sprintf("%.1f KB", kb)
	}
	mb := kb / 1024
	if mb < 1024 {
		return fmt.Sprintf("%.2f MB", mb)
	}
	return fmt.Sprintf("%.2f GB", mb/1024)
}

// DownloadTrack downloads audio natively in Go using the direct URL + headers resolved by the fast lane.
func (m *Manager) DownloadTrack(ctx context.Context, req DownloadParams) DownloadResult {
	targetDir := strings.TrimSpace(req.OutDir)
	if req.Mode == "cache" {
		if strings.TrimSpace(req.CacheDir) != "" {
			targetDir = strings.TrimSpace(req.CacheDir)
		} else if targetDir != "" {
			targetDir = filepath.Join(targetDir, "试听缓存")
		}
	}
	if targetDir == "" {
		home, _ := os.UserHomeDir()
		targetDir = filepath.Join(home, "Music", "LenoMusic")
		if req.Mode == "cache" {
			targetDir = filepath.Join(targetDir, "试听缓存")
		}
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return DownloadResult{OK: false, Status: "failed", Error: err.Error()}
	}

	ext := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(req.Ext), "."))
	if ext == "" {
		ext = "flac"
	}
	stem := req.Name + " - " + req.Artist
	if req.NameOrder == "artist_name" {
		stem = req.Artist + " - " + req.Name
	}
	base := sanitizeFilename(stem)
	outPath := filepath.Join(targetDir, base+"."+ext)
	lrcPath := filepath.Join(targetDir, base+".lrc")

	saveLyric := func() int {
		payload, _ := json.Marshal(map[string]any{
			"id": req.ID, "src": req.Src, "name": req.Name, "artist": req.Artist, "album": req.Album,
		})
		st, body, err := m.Forward(ctx, http.MethodPost, "/api/track/lyric", string(payload))
		if err != nil || st != 200 {
			return 0
		}
		var lr struct {
			OK  bool   `json:"ok"`
			Lrc string `json:"lrc"`
		}
		if json.Unmarshal([]byte(body), &lr) == nil && lr.OK && lr.Lrc != "" {
			if os.WriteFile(lrcPath, []byte(lr.Lrc), 0o644) == nil {
				return len(lr.Lrc)
			}
		}
		return 0
	}

	if req.LyricOnly {
		lb := saveLyric()
		return DownloadResult{OK: lb > 0, Path: lrcPath, LyricBytes: lb, Status: map[bool]string{true: "done", false: "no_lyric"}[lb > 0]}
	}

	if st, err := os.Stat(outPath); err == nil && st.Size() > 1024 {
		return DownloadResult{OK: true, Path: outPath, Bytes: st.Size(), SizeText: fmtSize(st.Size()), Status: "exists"}
	}

	targetURL, hdrs, err := m.resolveStreamURL(ctx, req.Src, req.ID, req.URL)
	if err != nil || targetURL == "" {
		msg := "无法获取直链"
		if err != nil {
			msg = err.Error()
		}
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: msg}
	}

	dlClient := &http.Client{Timeout: 10 * time.Minute}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: err.Error()}
	}
	for i, h := range hdrs {
		if i == 0 && !strings.Contains(h, ":") {
			httpReq.Header.Set("User-Agent", h)
			continue
		}
		if k, v, ok := strings.Cut(h, ":"); ok {
			httpReq.Header.Set(strings.TrimSpace(k), strings.TrimSpace(v))
		}
	}

	resp, err := dlClient.Do(httpReq)
	if err != nil {
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: fmt.Sprintf("HTTP %d", resp.StatusCode)}
	}

	tmpPath := outPath + ".part"
	f, err := os.Create(tmpPath)
	if err != nil {
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: err.Error()}
	}
	n, copyErr := io.Copy(f, resp.Body)
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil || n <= 0 {
		_ = os.Remove(tmpPath)
		errMsg := "写入文件失败"
		if copyErr != nil {
			errMsg = copyErr.Error()
		}
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: errMsg}
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		_ = os.Remove(tmpPath)
		return DownloadResult{OK: false, Path: outPath, Status: "failed", Error: err.Error()}
	}

	lb := 0
	if req.WantLyric {
		lb = saveLyric()
	}
	return DownloadResult{
		OK:         true,
		Path:       outPath,
		Bytes:      n,
		SizeText:   fmtSize(n),
		LyricBytes: lb,
		Status:     "done",
	}
}

func (m *Manager) startMediaProxy(_ string) error {
	m.mu.RLock()
	already := m.mediaSrv != nil
	m.mu.RUnlock()
	if already {
		return nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: m.MediaHandler()}
	m.mu.Lock()
	m.mediaSrv = srv
	m.mediaBaseURL = fmt.Sprintf("http://%s", ln.Addr().String())
	m.mu.Unlock()

	go func() {
		_ = srv.Serve(ln)
	}()
	return nil
}

func (m *Manager) resolveStreamURL(ctx context.Context, src, id, existing string) (string, []string, error) {
	if strings.HasPrefix(existing, "http://") || strings.HasPrefix(existing, "https://") {
		return existing, []string{"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}, nil
	}
	payload, _ := json.Marshal(map[string]string{
		"src": src,
		"id":  id,
		"url": existing,
	})
	status, body, err := m.Forward(ctx, http.MethodPost, "/api/track/url", string(payload))
	if err != nil {
		return "", nil, err
	}
	if status < 200 || status >= 300 {
		return "", nil, fmt.Errorf("track/url HTTP %d: %s", status, body)
	}
	var out struct {
		OK      bool     `json:"ok"`
		URL     string   `json:"url"`
		Headers []string `json:"headers"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		return "", nil, err
	}
	return out.URL, out.Headers, nil
}
