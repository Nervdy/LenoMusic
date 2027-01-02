package sidecar

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	defaultStreamCacheTTL  = 3 * time.Minute
	defaultIdleReclaimTime = 5 * time.Minute
	maxCoverBytes          = 5 * 1024 * 1024
	maxLocalLyricBytes     = 2 * 1024 * 1024
	maxCoverMemEntries     = 128
	minAudioDownloadBytes  = 32 * 1024
	defaultUserAgent       = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"
)

var siblingCoverExts = []string{".jpg", ".jpeg", ".png", ".webp"}

// audioExtPriority orders audio formats lossless-first when deduplicating existing local files.
var audioExtPriority = []string{"flac", "wav", "ape", "alac", "m4a", "mp3", "ogg", "aac", "opus", "wma"}

var allowedAudioExts = map[string]bool{
	".mp3":  true,
	".flac": true,
	".wav":  true,
	".ogg":  true,
	".m4a":  true,
	".aac":  true,
	".opus": true,
	".wma":  true,
	".ape":  true,
	".alac": true,
}

var windowsReservedNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true,
	"COM5": true, "COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true,
	"LPT5": true, "LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

var trustedWebOrigins = map[string]bool{
	"mygo://localhost":      true,
	"http://mygo.localhost": true,
	"https://mygo.localhost": true,
	"http://localhost:5173": true,
	"http://127.0.0.1:5173": true,
}

// Handshake matches the JSON handshake line emitted by sidecar/musicdl_server.leno.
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
	MediaBaseURL string `json:"mediaBaseUrl"`
	PluginOk     bool   `json:"pluginOk"`
	PluginStatus string `json:"pluginStatus"`
	SourcesCount int    `json:"sourcesCount"`
	Started      bool   `json:"started"`
	FastAlive    bool   `json:"fastAlive"`
	SearchAlive  bool   `json:"searchAlive"`
	LastError    string `json:"lastError"`
}

// DownloadTrackRequest describes a Go-native audio download request.
type DownloadTrackRequest struct {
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
	Cover     bool   `json:"cover"`
	CoverURL  string `json:"coverUrl"`
}

// DownloadParams aliases DownloadTrackRequest for internal callers.
type DownloadParams = DownloadTrackRequest

// DownloadTrackResult reports the outcome of a Go-native download.
type DownloadTrackResult struct {
	OK         bool   `json:"ok"`
	Path       string `json:"path"`
	Bytes      int64  `json:"bytes"`
	SizeText   string `json:"sizetext"`
	LyricBytes int    `json:"lyricBytes"`
	CoverPath  string `json:"coverPath,omitempty"`
	Status     string `json:"status"`
	Error      string `json:"error,omitempty"`
}

// DownloadResult aliases DownloadTrackResult for internal callers.
type DownloadResult = DownloadTrackResult

// LocalAudioFile represents a scanned local downloaded or cached audio file.
type LocalAudioFile struct {
	Path     string `json:"path"`
	Filename string `json:"filename"`
	Name     string `json:"name"`
	Artist   string `json:"artist"`
	Ext      string `json:"ext"`
	Bytes    int64  `json:"bytes"`
	SizeText string `json:"sizetext"`
	Mtime    int64  `json:"mtime"`
}

type sfCall[T any] struct {
	wg  sync.WaitGroup
	val T
	err error
}

type sfGroup[T any] struct {
	mu sync.Mutex
	m  map[string]*sfCall[T]
}

func (g *sfGroup[T]) Do(key string, fn func() (T, error)) (T, error) {
	g.mu.Lock()
	if g.m == nil {
		g.m = make(map[string]*sfCall[T])
	}
	if c, ok := g.m[key]; ok {
		g.mu.Unlock()
		c.wg.Wait()
		return c.val, c.err
	}
	c := &sfCall[T]{}
	c.wg.Add(1)
	g.m[key] = c
	g.mu.Unlock()

	defer func() {
		g.mu.Lock()
		delete(g.m, key)
		g.mu.Unlock()
		c.wg.Done()
	}()

	c.val, c.err = fn()
	return c.val, c.err
}

type resolvedStream struct {
	URL          string
	Headers      []string
	CoverURL     string
	CoverChecked bool
	DetectedMIME string
	ExpiresAt    time.Time
}

type coverEntry struct {
	data        []byte
	contentType string
	cachedAt    time.Time
}

// lane represents a single isolated leno_vm process.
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

// Manager owns the Leno headless sidecar lanes and the authenticated Go media proxy.
//
// Lock ordering hierarchy (never invert):
//
//	lane.startMu -> Manager.searchMu / Manager.auxMu -> lane.mu
type Manager struct {
	mu            sync.RWMutex
	token         string
	mediaBaseURL  string
	mediaSrv      *http.Server
	sidecarClient *http.Client
	streamClient  *http.Client

	closed       atomic.Bool
	shutdownOnce sync.Once

	fastLane   *lane
	searchLane *lane
	auxLane    *lane // isolated on-demand lane for /api/library, /api/import, /api/probe

	// Search preemption + dirty-lane tracking + idle reclaim state.
	searchMu        sync.Mutex
	searchGen       uint64
	searchInFlight  int
	searchLaneDirty bool
	searchCancel    context.CancelFunc
	searchIdleGen   uint64
	searchIdleTimer *time.Timer

	// Aux lane idle reclaim state.
	auxMu        sync.Mutex
	auxInFlight  int
	auxIdleGen   uint64
	auxIdleTimer *time.Timer

	idleTimeout    time.Duration
	streamCacheTTL time.Duration

	// Stream URL cache & source headers cache (with singleflight).
	streamCacheMu sync.RWMutex
	streamCache   map[string]resolvedStream
	srcHeaders    map[string][]string
	streamSF      sfGroup[resolvedStream]

	// Cover cache (memory + disk) with singleflight.
	coverMu       sync.Mutex
	coverMem      map[string]coverEntry
	coverCacheDir string
	coverSF       sfGroup[coverEntry]

	// Allowed local directories for /<tok>/file serving.
	allowedDirsMu sync.RWMutex
	allowedDirs   map[string]struct{}

	// Test hooks (unexported, zero impact in production).
	allowLoopbackUpstream bool
	resolvePathsFn        func() (binPath, targetPath, pluginPath, workDir string, err error)
	buildCmdFn            func(binPath string, args []string) *exec.Cmd
}

func NewManager() *Manager {
	m := &Manager{
		sidecarClient: &http.Client{
			Timeout: 45 * time.Second,
			Transport: &http.Transport{
				DisableKeepAlives: true,
			},
		},
		fastLane:       &lane{name: "fast"},
		searchLane:     &lane{name: "search"},
		auxLane:        &lane{name: "aux"},
		idleTimeout:    defaultIdleReclaimTime,
		streamCacheTTL: defaultStreamCacheTTL,
		streamCache:    make(map[string]resolvedStream),
		srcHeaders:     make(map[string][]string),
		coverMem:       make(map[string]coverEntry),
		allowedDirs:    make(map[string]struct{}),
	}
	m.streamClient = m.newStreamHTTPClient()
	m.coverCacheDir = defaultCoverCacheDir()

	defOut := DefaultOutDir()
	m.RegisterAllowedDir(defOut)
	m.RegisterAllowedDir(filepath.Join(defOut, "试听缓存"))
	return m
}

func (m *Manager) newStreamHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	tr := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		DisableKeepAlives:     false,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return m.safeDialContext(ctx, dialer, network, addr)
		},
	}
	return &http.Client{
		Timeout:   0, // Never truncate long audio streams; bound via ResponseHeaderTimeout and request context.
		Transport: tr,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 8 {
				return errors.New("stopped after 8 redirects")
			}
			_, err := validateExternalURL(req.URL.String(), m.allowLoopbackUpstream)
			return err
		},
	}
}

func isConfiguredProxyAddr(addr string) bool {
	targetHost, targetPort, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	for _, envKey := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"} {
		raw := strings.TrimSpace(os.Getenv(envKey))
		if raw == "" {
			continue
		}
		if !strings.Contains(raw, "://") {
			raw = "http://" + raw
		}
		u, uerr := url.Parse(raw)
		if uerr != nil || u.Hostname() == "" {
			continue
		}
		pPort := u.Port()
		if pPort == "" {
			if strings.EqualFold(u.Scheme, "https") {
				pPort = "443"
			} else {
				pPort = "80"
			}
		}
		if strings.EqualFold(u.Hostname(), targetHost) && pPort == targetPort {
			return true
		}
	}
	return false
}

func (m *Manager) safeDialContext(ctx context.Context, dialer *net.Dialer, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if m.allowLoopbackUpstream || isConfiguredProxyAddr(addr) {
		return dialer.DialContext(ctx, network, addr)
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("no IP addresses resolved for %q", host)
	}
	for _, ipAddr := range ips {
		if isPrivateOrReservedIP(ipAddr.IP) {
			return nil, fmt.Errorf("blocked private or loopback address %s for host %s", ipAddr.IP.String(), host)
		}
	}
	var lastErr error
	for _, ipAddr := range ips {
		conn, derr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
		if derr == nil {
			return conn, nil
		}
		lastErr = derr
	}
	return nil, lastErr
}

func isPrivateOrReservedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4
		// 0.0.0.0/8 ("this" network)
		if ip[0] == 0 {
			return true
		}
		// 100.64.0.0/10 (Carrier-grade NAT)
		if ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127 {
			return true
		}
		// Note: intentionally DO NOT block 198.18.0.0/15, which is the standard Fake-IP
		// TUN pool used by Clash / Mihomo / Surge / Sing-box on macOS & Windows.
	}
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified() ||
		ip.IsInterfaceLocalMulticast()
}

func validateExternalURL(raw string, allowLoopback bool) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid url: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("unsupported url scheme %q", u.Scheme)
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return nil, errors.New("empty host")
	}
	if !allowLoopback {
		if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
			return nil, fmt.Errorf("blocked local host %q", host)
		}
		if ip := net.ParseIP(host); ip != nil && isPrivateOrReservedIP(ip) {
			return nil, fmt.Errorf("blocked private ip %q", host)
		}
	}
	return u, nil
}

// DefaultOutDir returns the fallback music output directory, resilient to UserHomeDir failures.
func DefaultOutDir() string {
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, "Music", "LenoMusic")
	}
	return filepath.Join(os.TempDir(), "LenoMusic")
}

func defaultCoverCacheDir() string {
	if base, err := os.UserCacheDir(); err == nil && strings.TrimSpace(base) != "" {
		return filepath.Join(base, "LenoMusicDesktop", "covers")
	}
	return filepath.Join(os.TempDir(), "LenoMusicDesktop", "covers")
}

// RegisterAllowedDir registers a directory whose audio files are permitted to be served by /<tok>/file.
func (m *Manager) RegisterAllowedDir(dir string) {
	clean := strings.TrimSpace(dir)
	if clean == "" {
		return
	}
	abs, err := filepath.Abs(filepath.Clean(clean))
	if err != nil {
		return
	}
	m.allowedDirsMu.Lock()
	defer m.allowedDirsMu.Unlock()
	m.allowedDirs[abs] = struct{}{}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil && resolved != "" {
		m.allowedDirs[resolved] = struct{}{}
	}
}

func (m *Manager) isPathAllowedAudioFile(rawPath string) (string, bool) {
	if strings.TrimSpace(rawPath) == "" {
		return "", false
	}
	clean := filepath.Clean(rawPath)
	realPath, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", false
	}
	st, err := os.Stat(realPath)
	if err != nil || st.IsDir() {
		return "", false
	}
	ext := strings.ToLower(filepath.Ext(realPath))
	if !allowedAudioExts[ext] {
		return "", false
	}

	m.allowedDirsMu.RLock()
	roots := make([]string, 0, len(m.allowedDirs))
	for r := range m.allowedDirs {
		roots = append(roots, r)
	}
	m.allowedDirsMu.RUnlock()

	for _, root := range roots {
		canonicalRoot := root
		if evalRoot, err := filepath.EvalSymlinks(root); err == nil && evalRoot != "" {
			canonicalRoot = evalRoot
		}
		if pathWithinDir(canonicalRoot, realPath) {
			return realPath, true
		}
	}
	return "", false
}

func pathWithinDir(rootDir, targetPath string) bool {
	absRoot, err1 := filepath.Abs(filepath.Clean(rootDir))
	absTarget, err2 := filepath.Abs(filepath.Clean(targetPath))
	if err1 != nil || err2 != nil {
		return false
	}
	if runtime.GOOS == "windows" {
		if !strings.EqualFold(filepath.VolumeName(absRoot), filepath.VolumeName(absTarget)) {
			return false
		}
	}
	rel, err := filepath.Rel(absRoot, absTarget)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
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
	if m.resolvePathsFn != nil {
		return m.resolvePathsFn()
	}
	exe, _ := os.Executable()
	if resolved, rerr := filepath.EvalSymlinks(exe); rerr == nil && resolved != "" {
		exe = resolved
	}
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

func (m *Manager) startLane(l *lane, bypassCooldown bool) error {
	l.startMu.Lock()
	defer l.startMu.Unlock()

	if m.closed.Load() {
		return errors.New("sidecar manager 已关闭")
	}

	l.mu.Lock()
	if l.cmd != nil && !l.exited && l.baseURL != "" {
		l.mu.Unlock()
		return nil
	}
	if !bypassCooldown && !l.lastStartTime.IsZero() && time.Since(l.lastStartTime) < 3*time.Second {
		l.mu.Unlock()
		return errors.New("sidecar 重启冷却中，请稍后重试")
	}
	oldCmd := l.cmd
	oldDone := l.waitDone
	l.cmd = nil
	l.waitDone = nil
	l.baseURL = ""
	l.lastStartTime = time.Now()
	l.mu.Unlock()

	if oldCmd != nil && oldCmd.Process != nil {
		killProcess(oldCmd)
		if oldDone != nil {
			select {
			case <-oldDone:
			case <-time.After(1 * time.Second):
			}
		} else {
			_ = oldCmd.Wait()
		}
	}

	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()

	binPath, targetPath, pluginPath, workDir, err := m.resolvePaths()
	if err != nil {
		l.setErr(err)
		return err
	}

	defaultOutDir := DefaultOutDir()
	args := []string{targetPath, "--port", "0", "--token", tok, "--outdir", defaultOutDir}
	if pluginPath != "" {
		args = append(args, "--plugin", pluginPath)
	}

	var cmd *exec.Cmd
	if m.buildCmdFn != nil {
		cmd = m.buildCmdFn(binPath, args)
	} else {
		cmd = exec.Command(binPath, args...)
	}
	cmd.Dir = workDir
	configureCmd(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		l.setErr(err)
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		l.setErr(err)
		return err
	}

	if err := cmd.Start(); err != nil {
		l.setErr(err)
		return fmt.Errorf("启动 sidecar(%s) 失败: %w", l.name, err)
	}
	attachChildProcess(cmd)

	var stderrMu sync.Mutex
	var stderrBuf strings.Builder
	stderrDone := make(chan struct{})
	go func() {
		defer close(stderrDone)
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
		reader := bufio.NewReaderSize(stdout, 64*1024)
		var lastParseErr error
		const maxPrologueLines = 64
		for lines := 0; lines < maxPrologueLines; lines++ {
			line, rerr := reader.ReadString('\n')
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}") {
				var h Handshake
				if uerr := json.Unmarshal([]byte(trimmed), &h); uerr == nil {
					doneCh <- h
					// Drain stdout indefinitely without any line-length cap to avoid blocking the child.
					_, _ = io.Copy(io.Discard, reader)
					return
				} else {
					lastParseErr = uerr
				}
			}
			if rerr != nil {
				break
			}
		}
		select {
		case <-stderrDone:
		case <-time.After(1 * time.Second):
		}
		stderrMu.Lock()
		se := strings.TrimSpace(stderrBuf.String())
		stderrMu.Unlock()
		if se != "" {
			errCh <- fmt.Errorf("sidecar(%s) 未输出握手信息: %s", l.name, se)
			return
		}
		if lastParseErr != nil {
			errCh <- fmt.Errorf("解析 sidecar(%s) 握手失败: %w", l.name, lastParseErr)
			return
		}
		errCh <- fmt.Errorf("sidecar(%s) 未输出握手信息", l.name)
	}()

	cleanupFailed := func() {
		killProcess(cmd)
		_ = cmd.Wait()
	}

	select {
	case h := <-doneCh:
		if !h.Ready || h.Port <= 0 {
			cleanupFailed()
			e := fmt.Errorf("sidecar(%s) 启动失败: %s", l.name, h.Error)
			l.setErr(e)
			return e
		}
		if m.closed.Load() {
			cleanupFailed()
			return errors.New("sidecar manager 已关闭")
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
		cleanupFailed()
		l.setErr(e)
		return e
	case <-time.After(15 * time.Second):
		cleanupFailed()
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
	l.startMu.Lock()
	defer l.startMu.Unlock()
	l.shutdownLocked(client, tok)
}

func (l *lane) shutdownLocked(client *http.Client, tok string) {
	l.mu.Lock()
	urlStr := l.baseURL
	cmd := l.cmd
	done := l.waitDone
	l.cmd = nil
	l.waitDone = nil
	l.baseURL = ""
	l.exited = true
	l.mu.Unlock()

	if urlStr != "" && client != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, urlStr+"/api/shutdown", strings.NewReader("{}"))
		if reqErr == nil {
			req.Close = true
			req.Header.Set("Authorization", "Bearer "+tok)
			req.Header.Set("Content-Type", "application/json")
			if resp, err := client.Do(req); err == nil && resp != nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		}
		cancel()
	}
	if cmd != nil && cmd.Process != nil {
		if done != nil {
			select {
			case <-done:
			case <-time.After(1500 * time.Millisecond):
				killProcess(cmd)
				select {
				case <-done:
				case <-time.After(1 * time.Second):
				}
			}
		} else {
			killProcess(cmd)
			_ = cmd.Wait()
		}
	}
}

// Start launches the authenticated local media proxy and the fast Sidecar lane.
// searchLane and auxLane are lazy-started on demand and reclaimed after 5 minutes of idle time.
func (m *Manager) Start() error {
	if m.closed.Load() {
		return errors.New("sidecar manager 已关闭")
	}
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
	return m.startLane(m.fastLane, true)
}

// Restart stops active lanes and restarts the fast lane immediately (bypassing cooldown).
func (m *Manager) Restart() error {
	if m.closed.Load() {
		return errors.New("sidecar manager 已关闭")
	}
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

	m.stopIdleTimers()
	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); m.fastLane.shutdown(m.sidecarClient, tok) }()
	go func() { defer wg.Done(); m.searchLane.shutdown(m.sidecarClient, tok) }()
	go func() { defer wg.Done(); m.auxLane.shutdown(m.sidecarClient, tok) }()
	wg.Wait()

	return m.startLane(m.fastLane, true)
}

func (m *Manager) Info() RuntimeInfo {
	m.mu.RLock()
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
	sErr := m.searchLane.lastErr
	m.searchLane.mu.RUnlock()

	lastErr := fErr
	if lastErr == "" && !fAlive {
		lastErr = sErr
	}
	return RuntimeInfo{
		SidecarURL:   fURL,
		MediaBaseURL: media,
		PluginOk:     fHand.PluginOk,
		PluginStatus: fHand.PluginStatus,
		SourcesCount: fHand.Sources,
		Started:      fAlive,
		FastAlive:    fAlive,
		SearchAlive:  sAlive,
		LastError:    lastErr,
	}
}

func (m *Manager) stopIdleTimers() {
	m.searchMu.Lock()
	m.searchIdleGen++
	if m.searchIdleTimer != nil {
		m.searchIdleTimer.Stop()
		m.searchIdleTimer = nil
	}
	m.searchMu.Unlock()

	m.auxMu.Lock()
	m.auxIdleGen++
	if m.auxIdleTimer != nil {
		m.auxIdleTimer.Stop()
		m.auxIdleTimer = nil
	}
	m.auxMu.Unlock()
}

// Shutdown gracefully stops all sidecar lanes and the local media proxy. Idempotent.
func (m *Manager) Shutdown() {
	m.shutdownOnce.Do(func() {
		m.closed.Store(true)

		m.searchMu.Lock()
		m.searchGen++
		cancel := m.searchCancel
		m.searchCancel = nil
		m.searchIdleGen++
		if m.searchIdleTimer != nil {
			m.searchIdleTimer.Stop()
			m.searchIdleTimer = nil
		}
		m.searchMu.Unlock()
		if cancel != nil {
			cancel()
		}

		m.auxMu.Lock()
		m.auxIdleGen++
		if m.auxIdleTimer != nil {
			m.auxIdleTimer.Stop()
			m.auxIdleTimer = nil
		}
		m.auxMu.Unlock()

		m.mu.RLock()
		tok := m.token
		srv := m.mediaSrv
		m.mu.RUnlock()

		var wg sync.WaitGroup
		wg.Add(3)
		go func() {
			defer wg.Done()
			m.fastLane.shutdown(m.sidecarClient, tok)
		}()
		go func() {
			defer wg.Done()
			m.searchLane.shutdown(m.sidecarClient, tok)
		}()
		go func() {
			defer wg.Done()
			m.auxLane.shutdown(m.sidecarClient, tok)
		}()
		wg.Wait()

		if srv != nil {
			ctx, cancelSrv := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			_ = srv.Shutdown(ctx)
			cancelSrv()
		}
		if m.sidecarClient != nil {
			m.sidecarClient.CloseIdleConnections()
		}
		if m.streamClient != nil {
			m.streamClient.CloseIdleConnections()
		}
	})
}

func (m *Manager) scheduleSearchIdleReclaimLocked() {
	if m.idleTimeout <= 0 || m.closed.Load() {
		return
	}
	m.searchIdleGen++
	gen := m.searchIdleGen
	if m.searchIdleTimer != nil {
		m.searchIdleTimer.Stop()
	}
	m.searchIdleTimer = time.AfterFunc(m.idleTimeout, func() {
		m.reclaimSearchIfIdle(gen)
	})
}

func (m *Manager) reclaimSearchIfIdle(expectedGen uint64) {
	m.searchLane.startMu.Lock()
	defer m.searchLane.startMu.Unlock()

	m.searchMu.Lock()
	idle := m.searchInFlight == 0 && m.searchIdleGen == expectedGen && !m.closed.Load()
	if idle {
		m.searchLaneDirty = false
	}
	m.searchMu.Unlock()
	if !idle {
		return
	}
	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()
	m.searchLane.shutdownLocked(m.sidecarClient, tok)
}

func (m *Manager) scheduleAuxIdleReclaimLocked() {
	if m.idleTimeout <= 0 || m.closed.Load() {
		return
	}
	m.auxIdleGen++
	gen := m.auxIdleGen
	if m.auxIdleTimer != nil {
		m.auxIdleTimer.Stop()
	}
	m.auxIdleTimer = time.AfterFunc(m.idleTimeout, func() {
		m.reclaimAuxIfIdle(gen)
	})
}

func (m *Manager) reclaimAuxIfIdle(expectedGen uint64) {
	m.auxLane.startMu.Lock()
	defer m.auxLane.startMu.Unlock()

	m.auxMu.Lock()
	idle := m.auxInFlight == 0 && m.auxIdleGen == expectedGen && !m.closed.Load()
	m.auxMu.Unlock()
	if !idle {
		return
	}
	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()
	m.auxLane.shutdownLocked(m.sidecarClient, tok)
}

func (m *Manager) pickLane(path string) *lane {
	switch {
	case strings.HasPrefix(path, "/api/search"):
		return m.searchLane
	case strings.HasPrefix(path, "/api/probe"),
		strings.HasPrefix(path, "/api/import"),
		strings.HasPrefix(path, "/api/library"):
		return m.auxLane
	default:
		return m.fastLane
	}
}

// killLaneIfGen kills searchLane only if searchGen still matches expectedGen,
// preventing a superseded search from killing a newer search's freshly started lane.
func (m *Manager) killLaneIfGen(l *lane, expectedGen uint64) {
	l.startMu.Lock()
	defer l.startMu.Unlock()

	m.searchMu.Lock()
	stillCurrent := m.searchGen == expectedGen
	if stillCurrent {
		m.searchLaneDirty = false
	}
	m.searchMu.Unlock()
	if !stillCurrent {
		return
	}

	l.mu.Lock()
	oldCmd := l.cmd
	oldDone := l.waitDone
	l.cmd = nil
	l.waitDone = nil
	l.baseURL = ""
	l.exited = true
	l.lastStartTime = time.Time{}
	l.mu.Unlock()

	if oldCmd != nil && oldCmd.Process != nil {
		killProcess(oldCmd)
		if oldDone != nil {
			select {
			case <-oldDone:
			case <-time.After(1 * time.Second):
			}
		} else {
			_ = oldCmd.Wait()
		}
	}
}

// CancelSearch aborts any in-flight /api/search request and kills a blocked or dirty searchLane.
// Because searchLane is lazy-started, it is not eagerly respawned until the next search.
func (m *Manager) CancelSearch() {
	m.searchMu.Lock()
	m.searchGen++
	gen := m.searchGen
	cancel := m.searchCancel
	m.searchCancel = nil
	busy := m.searchInFlight > 0 || m.searchLaneDirty
	m.searchIdleGen++
	if m.searchIdleTimer != nil {
		m.searchIdleTimer.Stop()
		m.searchIdleTimer = nil
	}
	m.searchMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if busy {
		m.killLaneIfGen(m.searchLane, gen)
	}
}

// forwardSearch handles /api/search with single-flight preemption: if a previous
// search is still blocking searchLane (or previously aborted via caller context cancel,
// leaving searchLaneDirty == true), it cancels the stale Go request and recycles
// searchLane immediately (bypassing the 3s cooldown) so the new search runs cleanly.
func (m *Manager) forwardSearch(ctx context.Context, method, path, bodyJSON string) (int, string, error) {
	if m.closed.Load() {
		return 503, "", errors.New("sidecar manager 已关闭")
	}
	reqCtx, cancel := context.WithCancel(ctx)

	m.searchMu.Lock()
	m.searchGen++
	myGen := m.searchGen
	prevCancel := m.searchCancel
	m.searchCancel = cancel
	needRecycle := m.searchInFlight > 0 || m.searchLaneDirty
	m.searchInFlight++
	m.searchIdleGen++
	if m.searchIdleTimer != nil {
		m.searchIdleTimer.Stop()
		m.searchIdleTimer = nil
	}
	m.searchMu.Unlock()

	defer func() {
		cancel()
		m.searchMu.Lock()
		m.searchInFlight--
		if m.searchGen == myGen {
			m.searchCancel = nil
		}
		if m.searchInFlight == 0 {
			m.scheduleSearchIdleReclaimLocked()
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
		if err := m.startLane(l, true); err != nil {
			return 503, "", err
		}
	}
	if reqCtx.Err() != nil {
		return 499, `{"ok":false,"cancelled":true}`, reqCtx.Err()
	}

	// Mark searchLane dirty before dispatching into the single-threaded leno_vm process:
	// if caller ctx cancels/times out, the Go HTTP call returns early while leno_vm is
	// still blocked running the old search.
	m.searchMu.Lock()
	if m.searchGen == myGen {
		m.searchLaneDirty = true
	}
	m.searchMu.Unlock()

	status, body, err := m.forwardToLane(reqCtx, l, method, path, bodyJSON)
	if err == nil && reqCtx.Err() == nil {
		m.searchMu.Lock()
		if m.searchGen == myGen {
			m.searchLaneDirty = false
		}
		m.searchMu.Unlock()
		if status >= 200 && status < 300 {
			m.harvestProbedTracksFromJSON(body)
		}
		return status, body, nil
	}

	// If caller cancelled/timed out while still the latest search generation, kill the
	// stuck leno_vm immediately so it stops burning CPU and the next search starts clean.
	if reqCtx.Err() != nil {
		m.killLaneIfGen(m.searchLane, myGen)
		return 499, `{"ok":false,"cancelled":true}`, reqCtx.Err()
	}

	if !m.closed.Load() {
		l.mu.RLock()
		dead := l.exited || l.baseURL == ""
		l.mu.RUnlock()
		if dead {
			if restartErr := m.startLane(l, true); restartErr == nil {
				status2, body2, err2 := m.forwardToLane(reqCtx, l, method, path, bodyJSON)
				if err2 == nil && reqCtx.Err() == nil {
					m.searchMu.Lock()
					if m.searchGen == myGen {
						m.searchLaneDirty = false
					}
					m.searchMu.Unlock()
					if status2 >= 200 && status2 < 300 {
						m.harvestProbedTracksFromJSON(body2)
					}
				}
				return status2, body2, err2
			}
		}
	}
	return status, body, err
}

func validateSidecarPath(path string) error {
	if !strings.HasPrefix(path, "/api/") {
		return fmt.Errorf("非法的 sidecar API 路径: %q", path)
	}
	if strings.ContainsAny(path, "\r\n\\") {
		return fmt.Errorf("sidecar 路径包含非法字符: %q", path)
	}
	return nil
}

// Forward routes each API path to its dedicated lane (search vs aux vs fast-interactive).
func (m *Manager) Forward(ctx context.Context, method, path, bodyJSON string) (int, string, error) {
	if err := validateSidecarPath(path); err != nil {
		return http.StatusBadRequest, "", err
	}
	if path == "/api/search/cancel" {
		m.CancelSearch()
		return http.StatusOK, `{"ok":true,"cancelled":true}`, nil
	}
	if path == "/api/search" {
		return m.forwardSearch(ctx, method, path, bodyJSON)
	}
	if m.closed.Load() {
		return 503, "", errors.New("sidecar manager 已关闭")
	}

	l := m.pickLane(path)
	isAux := l == m.auxLane
	if isAux {
		m.auxMu.Lock()
		m.auxInFlight++
		m.auxIdleGen++
		if m.auxIdleTimer != nil {
			m.auxIdleTimer.Stop()
			m.auxIdleTimer = nil
		}
		m.auxMu.Unlock()
		defer func() {
			m.auxMu.Lock()
			m.auxInFlight--
			if m.auxInFlight == 0 {
				m.scheduleAuxIdleReclaimLocked()
			}
			m.auxMu.Unlock()
		}()
	}

	l.mu.RLock()
	alive := l.baseURL != "" && !l.exited
	l.mu.RUnlock()
	if !alive {
		if err := m.startLane(l, isAux); err != nil {
			return 503, "", err
		}
	}

	status, body, err := m.forwardToLane(ctx, l, method, path, bodyJSON)
	if err != nil && ctx.Err() == nil && !m.closed.Load() {
		l.mu.RLock()
		dead := l.exited || l.baseURL == ""
		l.mu.RUnlock()
		if dead {
			if restartErr := m.startLane(l, false); restartErr == nil {
				status, body, err = m.forwardToLane(ctx, l, method, path, bodyJSON)
			}
		}
	}

	if err == nil && status >= 200 && status < 300 {
		if strings.HasPrefix(path, "/api/settings") {
			m.registerDirsFromSettingsJSON(body)
		} else if strings.HasPrefix(path, "/api/probe") {
			m.harvestProbedTracksFromJSON(body)
		}
	}
	return status, body, err
}

func defaultSourceHeaders(src string) []string {
	switch strings.ToLower(strings.TrimSpace(src)) {
	case "netease":
		return []string{defaultUserAgent, "Referer: https://music.163.com/"}
	case "qq":
		return []string{defaultUserAgent, "Referer: https://y.qq.com/"}
	default:
		return []string{defaultUserAgent}
	}
}

// harvestProbedTracksFromJSON extracts trusted sidecar-probed direct URLs from /api/search
// and /api/probe responses into m.streamCache. This preserves lossless URLs (e.g. Kugou VIP
// and Netease FLAC from Stage-B probe) without ever trusting arbitrary client-supplied ?url=.
func (m *Manager) harvestProbedTracksFromJSON(body string) {
	var parsed struct {
		Items []struct {
			Src   string `json:"src"`
			ID    string `json:"id"`
			URL   string `json:"url"`
			Cover string `json:"cover"`
		} `json:"items"`
	}
	if json.Unmarshal([]byte(body), &parsed) != nil || len(parsed.Items) == 0 {
		return
	}
	ttl := m.streamCacheTTL
	if ttl <= 0 {
		ttl = defaultStreamCacheTTL
	}
	exp := time.Now().Add(ttl)

	m.streamCacheMu.Lock()
	defer m.streamCacheMu.Unlock()
	for _, it := range parsed.Items {
		src := strings.TrimSpace(it.Src)
		id := strings.TrimSpace(it.ID)
		rawURL := strings.TrimSpace(it.URL)
		cov := strings.TrimSpace(it.Cover)
		if src == "" || id == "" || rawURL == "" {
			continue
		}
		if _, err := validateExternalURL(rawURL, m.allowLoopbackUpstream); err != nil {
			continue
		}
		hdrs := m.srcHeaders[src]
		if len(hdrs) == 0 {
			hdrs = defaultSourceHeaders(src)
		}
		key := src + ":" + id
		entry := resolvedStream{
			URL:          rawURL,
			Headers:      hdrs,
			CoverURL:     cov,
			CoverChecked: cov != "",
			ExpiresAt:    exp,
		}
		if prev, exists := m.streamCache[key]; exists {
			if entry.CoverURL == "" {
				entry.CoverURL = prev.CoverURL
				entry.CoverChecked = prev.CoverChecked
			}
			if prev.URL == rawURL && prev.DetectedMIME != "" {
				entry.DetectedMIME = prev.DetectedMIME
			}
		}
		m.streamCache[key] = entry
	}
}

func (m *Manager) registerDirsFromSettingsJSON(body string) {
	var parsed struct {
		Settings struct {
			OutDir   string `json:"outdir"`
			CacheDir string `json:"cachedir"`
		} `json:"settings"`
	}
	if json.Unmarshal([]byte(body), &parsed) == nil {
		if parsed.Settings.OutDir != "" {
			m.RegisterAllowedDir(parsed.Settings.OutDir)
		}
		if parsed.Settings.CacheDir != "" {
			m.RegisterAllowedDir(parsed.Settings.CacheDir)
		}
	}
}

func (m *Manager) forwardToLane(ctx context.Context, l *lane, method, path, bodyJSON string) (int, string, error) {
	if err := validateSidecarPath(path); err != nil {
		return http.StatusBadRequest, "", err
	}
	l.mu.RLock()
	base := l.baseURL
	l.mu.RUnlock()
	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()
	if base == "" {
		return 503, "", fmt.Errorf("sidecar(%s) 尚未启动", l.name)
	}
	targetURL := base + path
	u, err := url.Parse(targetURL)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" {
		return http.StatusBadRequest, "", fmt.Errorf("非法的 sidecar 目标地址: %q", targetURL)
	}
	if method == "" {
		method = http.MethodGet
	}
	var bodyReader io.Reader
	if bodyJSON != "" && method != http.MethodGet && method != http.MethodHead {
		bodyReader = strings.NewReader(bodyJSON)
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		return 0, "", err
	}
	req.Close = true
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := m.sidecarClient.Do(req)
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
	case strings.HasSuffix(low, ".m4a") || strings.HasSuffix(low, ".aac") || strings.HasSuffix(low, ".alac") ||
		low == "m4a" || low == "aac" || low == "alac":
		return "audio/mp4"
	case strings.HasSuffix(low, ".ogg") || low == "ogg":
		return "audio/ogg"
	case strings.HasSuffix(low, ".opus") || low == "opus":
		return "audio/opus"
	case strings.HasSuffix(low, ".wav") || low == "wav":
		return "audio/wav"
	case strings.HasSuffix(low, ".wma") || low == "wma":
		return "audio/x-ms-wma"
	case strings.HasSuffix(low, ".ape") || low == "ape":
		return "audio/ape"
	default:
		return "audio/mpeg"
	}
}

func audioContentTypeFromURL(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	ext := strings.ToLower(filepath.Ext(u.Path))
	if !allowedAudioExts[ext] {
		return ""
	}
	return audioContentType(ext)
}

func audioContentTypeFromMagic(head []byte) string {
	if len(head) >= 4 {
		switch {
		case string(head[:4]) == "fLaC":
			return "audio/flac"
		case string(head[:4]) == "OggS":
			return "audio/ogg"
		case string(head[:4]) == "MAC ":
			return "audio/ape"
		case string(head[:3]) == "ID3":
			return "audio/mpeg"
		case head[0] == 0xff && (head[1]&0xe0) == 0xe0 && (head[1]&0x06) != 0:
			// Raw MPEG audio frame sync without ID3 tag.
			return "audio/mpeg"
		}
	}
	if len(head) >= 12 {
		if string(head[:4]) == "RIFF" && string(head[8:12]) == "WAVE" {
			return "audio/wav"
		}
		if string(head[4:8]) == "ftyp" {
			return "audio/mp4"
		}
	}
	return ""
}

func normalizeAudioMIME(ct, extHint, targetURL string) string {
	// Strip optional MIME parameters such as "; charset=UTF-8" returned by some CDNs (e.g. Netease).
	base := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	if base == "audio/x-flac" || base == "application/flac" {
		return "audio/flac"
	}
	if urlMIME := audioContentTypeFromURL(targetURL); urlMIME != "" {
		// Override lying CDN MIME headers (e.g. Netease serving .flac with audio/mpeg).
		return urlMIME
	}
	if base == "" || strings.Contains(base, "octet-stream") || strings.Contains(base, "text/") {
		if extHint != "" {
			return audioContentType(extHint)
		}
		return audioContentType(targetURL)
	}
	return base
}

func isTrustedOrigin(origin string) bool {
	return trustedWebOrigins[strings.TrimSpace(origin)]
}

func applyCORS(w http.ResponseWriter, r *http.Request) (allowed bool) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	w.Header().Add("Vary", "Origin")
	if !isTrustedOrigin(origin) {
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Range, Content-Type")
	w.Header().Set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type")
	return true
}

func applyHeaders(req *http.Request, hdrs []string) {
	hasUA := false
	isBodyless := req.Method == http.MethodGet || req.Method == http.MethodHead
	for i, h := range hdrs {
		if i == 0 && !strings.Contains(h, ":") && strings.TrimSpace(h) != "" {
			req.Header.Set("User-Agent", strings.TrimSpace(h))
			hasUA = true
			continue
		}
		if k, v, ok := strings.Cut(h, ":"); ok {
			key := strings.TrimSpace(k)
			val := strings.TrimSpace(v)
			if key != "" && val != "" {
				// Skip POST-oriented Content-Type headers (e.g. application/x-www-form-urlencoded)
				// when fetching audio/cover bytes via GET/HEAD.
				if isBodyless && strings.EqualFold(key, "Content-Type") {
					continue
				}
				if strings.EqualFold(key, "User-Agent") {
					hasUA = true
				}
				req.Header.Set(key, val)
			}
		}
	}
	if !hasUA {
		req.Header.Set("User-Agent", defaultUserAgent)
	}
}

func (m *Manager) stripMediaToken(path string) (string, bool) {
	m.mu.RLock()
	tok := m.token
	m.mu.RUnlock()
	if tok == "" {
		return "", false
	}
	trimmed := strings.TrimPrefix(path, "/")
	seg, rest, found := strings.Cut(trimmed, "/")
	if !found || subtle.ConstantTimeCompare([]byte(seg), []byte(tok)) != 1 {
		return "", false
	}
	return "/" + rest, true
}

// MediaHandler serves authenticated /<tok>/file, /<tok>/stream, and /<tok>/cover endpoints.
func (m *Manager) MediaHandler() http.Handler {
	handleFile := func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query().Get("path")
		realPath, ok := m.isPathAllowedAudioFile(p)
		if !ok {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", audioContentType(realPath))
		http.ServeFile(w, r, realPath)
	}

	handleStream := func(w http.ResponseWriter, r *http.Request) {
		src := strings.TrimSpace(r.URL.Query().Get("src"))
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		extHint := strings.TrimSpace(r.URL.Query().Get("ext"))
		refresh := r.URL.Query().Get("refresh") == "1" || strings.EqualFold(r.URL.Query().Get("refresh"), "true")

		// Explicitly ignore/refuse arbitrary ?url= open SSRF proxy requests.
		if src == "" || id == "" {
			http.Error(w, "src and id are required", http.StatusBadRequest)
			return
		}

		doProxy := func(forceRefresh bool) (*http.Response, resolvedStream, error) {
			resolved, err := m.resolveStreamURLCached(r.Context(), src, id, false, forceRefresh)
			if err != nil || resolved.URL == "" {
				if err == nil {
					err = errors.New("empty stream url")
				}
				return nil, resolvedStream{}, err
			}
			if _, err := validateExternalURL(resolved.URL, m.allowLoopbackUpstream); err != nil {
				return nil, resolvedStream{}, err
			}
			upMethod := http.MethodGet
			if r.Method == http.MethodHead {
				upMethod = http.MethodHead
			}
			upReq, err := http.NewRequestWithContext(r.Context(), upMethod, resolved.URL, nil)
			if err != nil {
				return nil, resolvedStream{}, err
			}
			if rng := r.Header.Get("Range"); rng != "" {
				upReq.Header.Set("Range", rng)
			}
			applyHeaders(upReq, resolved.Headers)
			resp, err := m.streamClient.Do(upReq)
			if err != nil {
				return nil, resolved, err
			}
			return resp, resolved, nil
		}

		resp, resolved, err := doProxy(refresh)
		if err != nil {
			http.Error(w, "failed to resolve or fetch stream", http.StatusBadGateway)
			return
		}
		if (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusGone) && !refresh {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			if retryResp, retryResolved, retryErr := doProxy(true); retryErr == nil {
				resp = retryResp
				resolved = retryResolved
			} else {
				http.Error(w, "stream upstream rejected request", http.StatusBadGateway)
				return
			}
		}
		defer resp.Body.Close()

		targetURL := resolved.URL
		var peekBuf []byte
		startsAtZero := resp.StatusCode == http.StatusOK ||
			strings.HasPrefix(strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Range"))), "bytes 0-")
		if r.Method != http.MethodHead && startsAtZero && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusPartialContent) {
			buf := make([]byte, 12)
			n, _ := io.ReadFull(resp.Body, buf)
			peekBuf = buf[:n]
		}

		ct := ""
		if magicCT := audioContentTypeFromMagic(peekBuf); magicCT != "" {
			ct = magicCT
			m.rememberDetectedMIME(src, id, targetURL, magicCT)
		} else if resolved.DetectedMIME != "" {
			ct = resolved.DetectedMIME
		} else {
			ct = normalizeAudioMIME(resp.Header.Get("Content-Type"), extHint, targetURL)
		}

		w.Header().Set("Content-Type", ct)
		for _, key := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
			if v := resp.Header.Get(key); v != "" {
				w.Header().Set(key, v)
			}
		}
		if (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusPartialContent) && w.Header().Get("Accept-Ranges") == "" {
			w.Header().Set("Accept-Ranges", "bytes")
		}
		w.WriteHeader(resp.StatusCode)
		if r.Method != http.MethodHead {
			if len(peekBuf) > 0 {
				if _, werr := w.Write(peekBuf); werr != nil {
					return
				}
			}
			_, _ = io.Copy(w, resp.Body)
		}
	}

	handleCover := func(w http.ResponseWriter, r *http.Request) {
		rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
		src := strings.TrimSpace(r.URL.Query().Get("src"))
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		rawURL := strings.TrimSpace(r.URL.Query().Get("url"))

		if rawPath != "" {
			ce, forbidden, found := m.readLocalSiblingCover(rawPath)
			if forbidden {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			if found {
				w.Header().Set("Content-Type", ce.contentType)
				w.Header().Set("Cache-Control", "private, max-age=300")
				w.Header().Set("Content-Length", fmt.Sprintf("%d", len(ce.data)))
				w.WriteHeader(http.StatusOK)
				if r.Method != http.MethodHead {
					_, _ = w.Write(ce.data)
				}
				return
			}
			// No local sibling cover found; fall back online only when a real online identity is provided.
			if (src == "" || strings.EqualFold(src, "local") || id == "") && rawURL == "" {
				http.NotFound(w, r)
				return
			}
		}

		entry, err := m.FetchCover(r.Context(), src, id, rawURL)
		if err != nil || len(entry.data) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", entry.contentType)
		w.Header().Set("Cache-Control", "public, max-age=86400")
		w.Header().Set("Content-Length", fmt.Sprintf("%d", len(entry.data)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(entry.data)
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		corsAllowed := applyCORS(w, r)
		if r.Method == http.MethodOptions {
			if !corsAllowed {
				http.Error(w, "forbidden origin", http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		subPath, ok := m.stripMediaToken(r.URL.Path)
		if !ok {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}

		switch {
		case subPath == "/file", strings.HasPrefix(subPath, "/file."),
			subPath == "/media/file", strings.HasPrefix(subPath, "/media/file."):
			handleFile(w, r)
		case subPath == "/stream", strings.HasPrefix(subPath, "/stream."),
			subPath == "/media/stream", strings.HasPrefix(subPath, "/media/stream."):
			handleStream(w, r)
		case subPath == "/cover", strings.HasPrefix(subPath, "/cover."),
			subPath == "/media/cover", strings.HasPrefix(subPath, "/media/cover."):
			handleCover(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

func isValidImageMIME(ct string) bool {
	low := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	switch low {
	case "image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/bmp", "image/avif":
		return true
	default:
		return false
	}
}

func detectValidImage(data []byte, headerCT string) (string, bool) {
	if len(data) < 12 {
		return "", false
	}
	sniff := http.DetectContentType(data)
	if isValidImageMIME(sniff) {
		return sniff, true
	}
	// AVIF / ISO-BMFF magic check ("ftypavif" / "ftypavis")
	if len(data) >= 12 && string(data[4:8]) == "ftyp" &&
		(string(data[8:12]) == "avif" || string(data[8:12]) == "avis") {
		return "image/avif", true
	}
	// WebP magic check (already handled by DetectContentType, double check)
	if len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
		return "image/webp", true
	}
	_ = headerCT
	return "", false
}

func findSiblingCover(dir, stem string) string {
	for _, ext := range siblingCoverExts {
		cand := filepath.Join(dir, stem+ext)
		realCov, err := filepath.EvalSymlinks(cand)
		if err != nil || !pathWithinDir(dir, realCov) {
			continue
		}
		if st, serr := os.Stat(realCov); serr == nil && !st.IsDir() && st.Size() > 128 && st.Size() <= maxCoverBytes {
			return realCov
		}
	}
	return ""
}

func (m *Manager) readLocalSiblingCover(audioPath string) (entry coverEntry, forbidden bool, found bool) {
	realAudio, ok := m.isPathAllowedAudioFile(audioPath)
	if !ok {
		return coverEntry{}, true, false
	}
	dir := filepath.Dir(realAudio)
	stem := strings.TrimSuffix(filepath.Base(realAudio), filepath.Ext(realAudio))
	for _, ext := range siblingCoverExts {
		cand := filepath.Join(dir, stem+ext)
		realCov, err := filepath.EvalSymlinks(cand)
		if err != nil || !pathWithinDir(dir, realCov) {
			continue
		}
		st, err := os.Stat(realCov)
		if err != nil || st.IsDir() || st.Size() <= 0 || st.Size() > maxCoverBytes {
			continue
		}
		data, err := os.ReadFile(realCov)
		if err != nil || len(data) == 0 || len(data) > maxCoverBytes {
			continue
		}
		if ct, valid := detectValidImage(data, ""); valid {
			return coverEntry{data: data, contentType: ct}, false, true
		}
	}
	return coverEntry{}, false, false
}

// ReadLocalLyric safely reads a sibling .lrc (or .lrcx) file next to an allowed local audio file.
// Returns ("", nil) when the audio file is allowed and has no sibling lyric file.
func (m *Manager) ReadLocalLyric(audioPath string) (string, error) {
	realAudio, ok := m.isPathAllowedAudioFile(audioPath)
	if !ok {
		return "", errors.New("forbidden audio path")
	}
	dir := filepath.Dir(realAudio)
	stem := strings.TrimSuffix(filepath.Base(realAudio), filepath.Ext(realAudio))
	for _, ext := range []string{".lrc", ".lrcx"} {
		cand := filepath.Join(dir, stem+ext)
		realLrc, err := filepath.EvalSymlinks(cand)
		if err != nil || !pathWithinDir(dir, realLrc) {
			continue
		}
		st, err := os.Stat(realLrc)
		if err != nil || st.IsDir() || st.Size() <= 0 || st.Size() > maxLocalLyricBytes {
			continue
		}
		raw, err := os.ReadFile(realLrc)
		if err != nil {
			return "", err
		}
		return strings.TrimPrefix(string(raw), "\ufeff"), nil
	}
	return "", nil
}

func coverCacheKey(src, id, rawURL string) string {
	if src != "" && id != "" {
		return "track:" + src + ":" + id
	}
	if rawURL != "" {
		return "url:" + rawURL
	}
	return ""
}

func hashKeyHex(k string) string {
	sum := sha256.Sum256([]byte(k))
	return hex.EncodeToString(sum[:])
}

// FetchCover fetches and caches album artwork bytes (memory + disk) with singleflight and SSRF validation.
func (m *Manager) FetchCover(ctx context.Context, src, id, rawURL string) (coverEntry, error) {
	key := coverCacheKey(src, id, rawURL)
	if key == "" {
		return coverEntry{}, errors.New("missing cover identifier")
	}

	// 1. Memory cache
	m.coverMu.Lock()
	if ce, ok := m.coverMem[key]; ok && len(ce.data) > 0 {
		m.coverMu.Unlock()
		return ce, nil
	}
	m.coverMu.Unlock()

	// 2. Disk cache
	diskPath := ""
	if m.coverCacheDir != "" {
		diskPath = filepath.Join(m.coverCacheDir, hashKeyHex(key)+".img")
		if raw, err := os.ReadFile(diskPath); err == nil && len(raw) > 0 && len(raw) <= maxCoverBytes {
			if ct, ok := detectValidImage(raw, ""); ok {
				ce := coverEntry{data: raw, contentType: ct, cachedAt: time.Now()}
				m.putCoverMem(key, ce)
				return ce, nil
			}
		}
	}

	// 3. Singleflight fetch
	return m.coverSF.Do(key, func() (coverEntry, error) {
		fetchCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = ctx

		targetURL := rawURL
		var hdrs []string
		if targetURL == "" && src != "" && id != "" {
			resolved, err := m.resolveStreamURLCached(fetchCtx, src, id, true, false)
			if err != nil {
				return coverEntry{}, err
			}
			targetURL = resolved.CoverURL
			hdrs = resolved.Headers
		} else if src != "" {
			hdrs = m.getCachedSourceHeaders(src)
		}
		if targetURL == "" {
			return coverEntry{}, errors.New("cover url unavailable")
		}
		if _, err := validateExternalURL(targetURL, m.allowLoopbackUpstream); err != nil {
			return coverEntry{}, err
		}

		req, err := http.NewRequestWithContext(fetchCtx, http.MethodGet, targetURL, nil)
		if err != nil {
			return coverEntry{}, err
		}
		applyHeaders(req, hdrs)
		resp, err := m.streamClient.Do(req)
		if err != nil {
			return coverEntry{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return coverEntry{}, fmt.Errorf("cover HTTP %d", resp.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, maxCoverBytes+1))
		if err != nil {
			return coverEntry{}, err
		}
		if len(data) == 0 || len(data) > maxCoverBytes {
			return coverEntry{}, errors.New("cover size invalid or exceeds 5MB")
		}
		ct, ok := detectValidImage(data, resp.Header.Get("Content-Type"))
		if !ok {
			return coverEntry{}, errors.New("cover response is not a valid image")
		}

		ce := coverEntry{data: data, contentType: ct, cachedAt: time.Now()}
		m.putCoverMem(key, ce)
		if diskPath != "" {
			if err := os.MkdirAll(filepath.Dir(diskPath), 0o755); err == nil {
				if tf, terr := os.CreateTemp(filepath.Dir(diskPath), ".cov-*.tmp"); terr == nil {
					tmpName := tf.Name()
					_, werr := tf.Write(data)
					cerr := tf.Close()
					if werr == nil && cerr == nil {
						_ = os.Remove(diskPath)
						_ = os.Rename(tmpName, diskPath)
					} else {
						_ = os.Remove(tmpName)
					}
				}
			}
		}
		return ce, nil
	})
}

func (m *Manager) putCoverMem(key string, ce coverEntry) {
	m.coverMu.Lock()
	defer m.coverMu.Unlock()
	if len(m.coverMem) >= maxCoverMemEntries {
		var oldestKey string
		var oldestTime time.Time
		for k, v := range m.coverMem {
			if oldestKey == "" || v.cachedAt.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.cachedAt
			}
		}
		if oldestKey != "" {
			delete(m.coverMem, oldestKey)
		}
	}
	m.coverMem[key] = ce
}

func (m *Manager) rememberDetectedMIME(src, id, targetURL, mimeType string) {
	if src == "" || id == "" || mimeType == "" {
		return
	}
	key := src + ":" + id
	m.streamCacheMu.Lock()
	if cur, ok := m.streamCache[key]; ok && cur.URL == targetURL {
		cur.DetectedMIME = mimeType
		m.streamCache[key] = cur
	}
	m.streamCacheMu.Unlock()
}

func (m *Manager) getCachedSourceHeaders(src string) []string {
	m.streamCacheMu.RLock()
	defer m.streamCacheMu.RUnlock()
	h := m.srcHeaders[src]
	if len(h) == 0 {
		return defaultSourceHeaders(src)
	}
	cp := make([]string, len(h))
	copy(cp, h)
	return cp
}

func sanitizeFilename(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f:
			// drop ASCII control characters
		case r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' || r == '"' || r == '<' || r == '>' || r == '|':
			b.WriteByte('_')
		default:
			b.WriteRune(r)
		}
	}
	out := strings.TrimSpace(b.String())
	out = strings.TrimRight(out, " .")
	out = strings.TrimSpace(out)
	if out == "" || out == "." || out == ".." {
		return "untitled"
	}
	// Guard Windows reserved device names (e.g. CON, NUL, COM1, LPT1.txt).
	stem := out
	if dot := strings.IndexByte(stem, '.'); dot >= 0 {
		stem = stem[:dot]
	}
	if windowsReservedNames[strings.ToUpper(strings.TrimSpace(stem))] {
		out = "_" + out
	}
	// Bound byte length safely at a UTF-8 rune boundary to stay well under filesystem limits.
	const maxBytes = 160
	if len(out) > maxBytes {
		cut := maxBytes
		for cut > 0 && !utf8.RuneStart(out[cut]) {
			cut--
		}
		out = strings.TrimRight(out[:cut], " .")
		if out == "" {
			return "untitled"
		}
	}
	return out
}

func sanitizeAudioExt(rawExt string) (string, error) {
	trimmed := strings.TrimSpace(rawExt)
	if trimmed == "" {
		return "flac", nil
	}
	if strings.ContainsAny(trimmed, `/\`) || strings.Contains(trimmed, "..") {
		return "", fmt.Errorf("非法文件扩展名: %q", rawExt)
	}
	clean := strings.ToLower(strings.TrimPrefix(trimmed, "."))
	if !allowedAudioExts["."+clean] {
		return "", fmt.Errorf("不支持的音频扩展名: %q", rawExt)
	}
	return clean, nil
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

func isErrorContentType(ct string) bool {
	low := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	return strings.HasPrefix(low, "text/html") ||
		strings.HasPrefix(low, "application/json") ||
		strings.HasPrefix(low, "text/plain") ||
		strings.HasPrefix(low, "application/xml") ||
		strings.HasPrefix(low, "text/xml")
}

func looksLikeErrorPayload(prefix []byte) bool {
	trimmed := bytes.TrimSpace(prefix)
	if len(trimmed) == 0 {
		return true
	}
	if trimmed[0] == '{' || trimmed[0] == '<' {
		low := strings.ToLower(string(trimmed))
		if strings.HasPrefix(low, "<!doctype") || strings.HasPrefix(low, "<html") ||
			strings.HasPrefix(low, "<?xml") || strings.HasPrefix(low, `{"`) {
			return true
		}
	}
	sniff := http.DetectContentType(prefix)
	return isErrorContentType(sniff)
}

func findExistingAudioByStem(dir string, stems []string) string {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" || len(stems) == 0 {
		return ""
	}
	for _, ext := range audioExtPriority {
		var bestPath string
		var bestSize int64
		for _, stem := range stems {
			if stem == "" {
				continue
			}
			cand := filepath.Join(cleanDir, stem+"."+ext)
			if !pathWithinDir(cleanDir, cand) {
				continue
			}
			st, err := os.Stat(cand)
			if err != nil || st.IsDir() || st.Size() < minAudioDownloadBytes {
				continue
			}
			if bestPath == "" || st.Size() > bestSize {
				bestPath = cand
				bestSize = st.Size()
			}
		}
		if bestPath != "" {
			return bestPath
		}
	}
	return ""
}

// DownloadTrack downloads audio natively in Go using sidecar-resolved URLs & headers,
// with format-agnostic deduplication, path-traversal protection, unique temp files,
// payload validation, and optional cover/lyric saving.
func (m *Manager) DownloadTrack(ctx context.Context, req DownloadTrackRequest) DownloadTrackResult {
	rawOut := strings.TrimSpace(req.OutDir)
	if rawOut == "" {
		rawOut = DefaultOutDir()
	}
	absOutDir, err := filepath.Abs(filepath.Clean(rawOut))
	if err != nil {
		return DownloadTrackResult{OK: false, Status: "failed", Error: err.Error()}
	}
	rawCache := strings.TrimSpace(req.CacheDir)
	if rawCache == "" {
		rawCache = filepath.Join(absOutDir, "试听缓存")
	}
	absCacheDir, err := filepath.Abs(filepath.Clean(rawCache))
	if err != nil {
		return DownloadTrackResult{OK: false, Status: "failed", Error: err.Error()}
	}

	absTargetDir := absOutDir
	if req.Mode == "cache" {
		absTargetDir = absCacheDir
	}
	m.RegisterAllowedDir(absOutDir)
	m.RegisterAllowedDir(absCacheDir)

	ext, err := sanitizeAudioExt(req.Ext)
	if err != nil {
		return DownloadTrackResult{OK: false, Status: "failed", Error: err.Error()}
	}

	stemNameArtist := sanitizeFilename(req.Name + " - " + req.Artist)
	stemArtistName := sanitizeFilename(req.Artist + " - " + req.Name)
	base := stemNameArtist
	candidateStems := []string{stemNameArtist}
	if req.NameOrder == "artist_name" {
		base = stemArtistName
		candidateStems = []string{stemArtistName}
		if stemNameArtist != stemArtistName {
			candidateStems = append(candidateStems, stemNameArtist)
		}
	} else if stemArtistName != stemNameArtist {
		candidateStems = append(candidateStems, stemArtistName)
	}
	if strings.TrimSpace(req.Artist) == "" && strings.TrimSpace(req.Name) != "" {
		onlyName := sanitizeFilename(req.Name)
		if onlyName != stemNameArtist && onlyName != stemArtistName {
			candidateStems = append(candidateStems, onlyName)
		}
	}

	outPath := filepath.Join(absTargetDir, base+"."+ext)
	lrcPath := filepath.Join(absTargetDir, base+".lrc")
	coverPath := filepath.Join(absTargetDir, base+".jpg")

	if !pathWithinDir(absTargetDir, outPath) || !pathWithinDir(absTargetDir, lrcPath) || !pathWithinDir(absTargetDir, coverPath) {
		return DownloadTrackResult{OK: false, Status: "failed", Error: "非法输出路径"}
	}

	saveLyricTo := func(targetLrcPath string) int {
		payload, _ := json.Marshal(map[string]any{
			"id": req.ID, "src": req.Src, "name": req.Name, "artist": req.Artist, "album": req.Album,
		})
		st, body, ferr := m.Forward(ctx, http.MethodPost, "/api/track/lyric", string(payload))
		if ferr != nil || st != 200 {
			return 0
		}
		var lr struct {
			OK  bool   `json:"ok"`
			Lrc string `json:"lrc"`
		}
		if json.Unmarshal([]byte(body), &lr) == nil && lr.OK && lr.Lrc != "" {
			if os.WriteFile(targetLrcPath, []byte(lr.Lrc), 0o644) == nil {
				return len(lr.Lrc)
			}
		}
		return 0
	}

	saveCoverTo := func(dir, stem string) string {
		if !req.Cover {
			return ""
		}
		if existing := findSiblingCover(dir, stem); existing != "" {
			return existing
		}
		dstCover := filepath.Join(dir, stem+".jpg")
		if !pathWithinDir(dir, dstCover) {
			return ""
		}
		ce, cerr := m.FetchCover(ctx, req.Src, req.ID, req.CoverURL)
		if cerr != nil || len(ce.data) == 0 {
			return ""
		}
		if os.WriteFile(dstCover, ce.data, 0o644) == nil {
			return dstCover
		}
		return ""
	}

	if req.LyricOnly {
		if err := os.MkdirAll(absTargetDir, 0o755); err != nil {
			return DownloadTrackResult{OK: false, Status: "failed", Error: err.Error()}
		}
		targetLrc := lrcPath
		if existing := findExistingAudioByStem(absTargetDir, candidateStems); existing != "" {
			existingDir := filepath.Dir(existing)
			existingStem := strings.TrimSuffix(filepath.Base(existing), filepath.Ext(existing))
			candLrc := filepath.Join(existingDir, existingStem+".lrc")
			if pathWithinDir(existingDir, candLrc) {
				targetLrc = candLrc
			}
		}
		lb := saveLyricTo(targetLrc)
		status := "no_lyric"
		if lb > 0 {
			status = "done"
		}
		return DownloadTrackResult{OK: lb > 0, Path: targetLrc, LyricBytes: lb, Status: status}
	}

	// Format-agnostic deduplication:
	// - mode=="cache": check both downloaded (absOutDir) and cache (absCacheDir) dirs.
	// - mode=="download": check target downloaded dir (absOutDir).
	var existingPath string
	if req.Mode == "cache" {
		existingPath = findExistingAudioByStem(absOutDir, candidateStems)
		if existingPath == "" {
			existingPath = findExistingAudioByStem(absCacheDir, candidateStems)
		}
	} else {
		existingPath = findExistingAudioByStem(absOutDir, candidateStems)
	}
	if existingPath != "" {
		if st, serr := os.Stat(existingPath); serr == nil && !st.IsDir() && st.Size() >= minAudioDownloadBytes {
			existingDir := filepath.Dir(existingPath)
			existingStem := strings.TrimSuffix(filepath.Base(existingPath), filepath.Ext(existingPath))
			existingLrcPath := filepath.Join(existingDir, existingStem+".lrc")
			lb := 0
			if req.WantLyric && pathWithinDir(existingDir, existingLrcPath) {
				if lrcSt, lerr := os.Stat(existingLrcPath); lerr != nil || lrcSt.IsDir() || lrcSt.Size() == 0 {
					lb = saveLyricTo(existingLrcPath)
				}
			}
			savedCover := saveCoverTo(existingDir, existingStem)
			return DownloadTrackResult{
				OK:         true,
				Path:       existingPath,
				Bytes:      st.Size(),
				SizeText:   fmtSize(st.Size()),
				LyricBytes: lb,
				CoverPath:  savedCover,
				Status:     "exists",
			}
		}
	}

	if err := os.MkdirAll(absTargetDir, 0o755); err != nil {
		return DownloadTrackResult{OK: false, Status: "failed", Error: err.Error()}
	}

	resolveTarget := func(forceRefresh bool) (string, []string, error) {
		if req.Src != "" && req.ID != "" {
			rs, rerr := m.resolveStreamURLCached(ctx, req.Src, req.ID, false, forceRefresh)
			if rerr == nil && rs.URL != "" {
				return rs.URL, rs.Headers, nil
			}
			// Fallback to provided URL only if sidecar resolution failed and URL is valid external.
			if strings.HasPrefix(req.URL, "http://") || strings.HasPrefix(req.URL, "https://") {
				return req.URL, m.getCachedSourceHeaders(req.Src), nil
			}
			return "", nil, rerr
		}
		if strings.HasPrefix(req.URL, "http://") || strings.HasPrefix(req.URL, "https://") {
			return req.URL, m.getCachedSourceHeaders(req.Src), nil
		}
		return "", nil, errors.New("无法获取直链")
	}

	downloadAttempt := func(forceRefresh bool) (int64, int, error) {
		targetURL, hdrs, rerr := resolveTarget(forceRefresh)
		if rerr != nil || targetURL == "" {
			if rerr == nil {
				rerr = errors.New("无法获取直链")
			}
			return 0, 0, rerr
		}
		if _, verr := validateExternalURL(targetURL, m.allowLoopbackUpstream); verr != nil {
			return 0, 0, verr
		}

		dlCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()

		httpReq, rerr := http.NewRequestWithContext(dlCtx, http.MethodGet, targetURL, nil)
		if rerr != nil {
			return 0, 0, rerr
		}
		applyHeaders(httpReq, hdrs)

		resp, derr := m.streamClient.Do(httpReq)
		if derr != nil {
			return 0, 0, derr
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return 0, resp.StatusCode, fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		if isErrorContentType(resp.Header.Get("Content-Type")) {
			return 0, resp.StatusCode, fmt.Errorf("上游返回非音频内容 (%s)", resp.Header.Get("Content-Type"))
		}

		// Peek first 512 bytes to reject HTML/JSON anti-hotlink error pages.
		headBuf := make([]byte, 512)
		headN, headErr := io.ReadFull(resp.Body, headBuf)
		if headErr != nil && !errors.Is(headErr, io.EOF) && !errors.Is(headErr, io.ErrUnexpectedEOF) {
			return 0, resp.StatusCode, headErr
		}
		headBuf = headBuf[:headN]
		if looksLikeErrorPayload(headBuf) {
			return 0, resp.StatusCode, errors.New("上游返回错误页而非音频数据")
		}

		tf, cerr := os.CreateTemp(absTargetDir, ".leno-*.part")
		if cerr != nil {
			return 0, resp.StatusCode, cerr
		}
		tmpPath := tf.Name()
		cleanupTmp := func() {
			_ = tf.Close()
			_ = os.Remove(tmpPath)
		}

		w1, werr := tf.Write(headBuf)
		if werr != nil {
			cleanupTmp()
			return 0, resp.StatusCode, werr
		}
		w2, copyErr := io.Copy(tf, resp.Body)
		closeErr := tf.Close()
		total := int64(w1) + w2
		if copyErr != nil {
			_ = os.Remove(tmpPath)
			return 0, resp.StatusCode, copyErr
		}
		if closeErr != nil {
			_ = os.Remove(tmpPath)
			return 0, resp.StatusCode, closeErr
		}
		if total < minAudioDownloadBytes {
			_ = os.Remove(tmpPath)
			return total, resp.StatusCode, fmt.Errorf("音频文件过小 (%d B)，疑似无效或错误响应", total)
		}

		// Windows os.Rename fails if a small stale destination file already exists.
		if st, serr := os.Stat(outPath); serr == nil && !st.IsDir() {
			_ = os.Remove(outPath)
		}
		if rerr := os.Rename(tmpPath, outPath); rerr != nil {
			_ = os.Remove(tmpPath)
			return 0, resp.StatusCode, rerr
		}
		return total, resp.StatusCode, nil
	}

	n, statusCode, dlErr := downloadAttempt(false)
	if dlErr != nil && req.Src != "" && req.ID != "" &&
		(statusCode == http.StatusForbidden || statusCode == http.StatusGone ||
			strings.Contains(dlErr.Error(), "非音频") || strings.Contains(dlErr.Error(), "错误页") || strings.Contains(dlErr.Error(), "过小")) {
		n, _, dlErr = downloadAttempt(true)
	}
	if dlErr != nil {
		return DownloadTrackResult{OK: false, Path: outPath, Status: "failed", Error: dlErr.Error()}
	}

	lb := 0
	if req.WantLyric {
		lb = saveLyricTo(lrcPath)
	}
	savedCover := saveCoverTo(absTargetDir, base)
	return DownloadTrackResult{
		OK:         true,
		Path:       outPath,
		Bytes:      n,
		SizeText:   fmtSize(n),
		LyricBytes: lb,
		CoverPath:  savedCover,
		Status:     "done",
	}
}

func (m *Manager) startMediaProxy(tok string) error {
	m.mu.RLock()
	already := m.mediaSrv != nil
	m.mu.RUnlock()
	if already {
		return nil
	}
	if tok == "" {
		return errors.New("media proxy requires non-empty session token")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: m.MediaHandler()}
	m.mu.Lock()
	m.mediaSrv = srv
	m.mediaBaseURL = fmt.Sprintf("http://%s/%s", ln.Addr().String(), tok)
	m.mu.Unlock()

	go func() {
		_ = srv.Serve(ln)
	}()
	return nil
}

func (m *Manager) resolveStreamURLCached(ctx context.Context, src, id string, needCover, forceRefresh bool) (resolvedStream, error) {
	if src == "" {
		src = "kuwo"
	}
	cacheKey := src + ":" + id

	if !forceRefresh {
		m.streamCacheMu.RLock()
		cached, ok := m.streamCache[cacheKey]
		m.streamCacheMu.RUnlock()
		if ok && time.Now().Before(cached.ExpiresAt) {
			if !needCover && cached.URL != "" {
				return cached, nil
			}
			if needCover && (cached.CoverURL != "" || cached.CoverChecked) {
				return cached, nil
			}
		}
	} else {
		m.streamCacheMu.Lock()
		delete(m.streamCache, cacheKey)
		m.streamCacheMu.Unlock()
	}

	// Share one singleflight key per track (unless forcing refresh) so concurrent /stream
	// and /cover requests for the same track never stampede single-threaded fastLane.
	sfKey := cacheKey
	if forceRefresh {
		sfKey += ":refresh"
	} else if needCover {
		m.streamCacheMu.RLock()
		cached, ok := m.streamCache[cacheKey]
		m.streamCacheMu.RUnlock()
		if ok && cached.URL != "" && !cached.CoverChecked {
			sfKey += ":cover"
		}
	}

	return m.streamSF.Do(sfKey, func() (resolvedStream, error) {
		// Re-check cache after winning singleflight in case another call just populated it.
		if !forceRefresh {
			m.streamCacheMu.RLock()
			cached, ok := m.streamCache[cacheKey]
			m.streamCacheMu.RUnlock()
			if ok && time.Now().Before(cached.ExpiresAt) {
				if !needCover && cached.URL != "" {
					return cached, nil
				}
				if needCover && (cached.CoverURL != "" || cached.CoverChecked) {
					return cached, nil
				}
			}
		}

		reqCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_ = ctx

		payload, _ := json.Marshal(map[string]any{
			"src":       src,
			"id":        id,
			"needCover": needCover,
		})
		status, body, err := m.Forward(reqCtx, http.MethodPost, "/api/track/url", string(payload))
		if err != nil {
			return resolvedStream{}, err
		}
		if status < 200 || status >= 300 {
			return resolvedStream{}, fmt.Errorf("track/url HTTP %d: %s", status, body)
		}
		var out struct {
			OK       bool     `json:"ok"`
			URL      string   `json:"url"`
			Cover    string   `json:"cover"`
			CoverURL string   `json:"coverUrl"`
			Headers  []string `json:"headers"`
		}
		if err := json.Unmarshal([]byte(body), &out); err != nil {
			return resolvedStream{}, err
		}
		cov := strings.TrimSpace(out.CoverURL)
		if cov == "" {
			cov = strings.TrimSpace(out.Cover)
		}
		ttl := m.streamCacheTTL
		if ttl <= 0 {
			ttl = defaultStreamCacheTTL
		}
		res := resolvedStream{
			URL:          strings.TrimSpace(out.URL),
			Headers:      out.Headers,
			CoverURL:     cov,
			CoverChecked: needCover || cov != "",
			ExpiresAt:    time.Now().Add(ttl),
		}
		m.streamCacheMu.Lock()
		if len(out.Headers) > 0 {
			m.srcHeaders[src] = out.Headers
		}
		if prev, exists := m.streamCache[cacheKey]; exists {
			if res.URL == "" {
				res.URL = prev.URL
			}
			if res.CoverURL == "" {
				res.CoverURL = prev.CoverURL
			}
			if !res.CoverChecked {
				res.CoverChecked = prev.CoverChecked
			}
		}
		if res.URL != "" || res.CoverURL != "" || res.CoverChecked {
			m.streamCache[cacheKey] = res
		}
		m.streamCacheMu.Unlock()
		return res, nil
	})
}

func splitAudioStem(stem, nameOrder string) (title, artist string) {
	if strings.TrimSpace(stem) == "" {
		return "未知曲目", ""
	}
	idx := strings.LastIndex(stem, " - ")
	if idx < 0 {
		trimmed := strings.TrimSpace(stem)
		if strings.HasSuffix(trimmed, " -") {
			trimmed = strings.TrimSpace(strings.TrimSuffix(trimmed, " -"))
		}
		if trimmed == "" {
			return "未知曲目", ""
		}
		return trimmed, ""
	}
	left := strings.TrimSpace(stem[:idx])
	right := strings.TrimSpace(stem[idx+3:])
	if nameOrder == "artist_name" {
		if right == "" {
			if left == "" {
				return "未知曲目", ""
			}
			return left, ""
		}
		return right, left
	}
	if left == "" {
		if right == "" {
			return "未知曲目", ""
		}
		return right, ""
	}
	return left, right
}

func isSameDirPath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca, err1 := filepath.Abs(filepath.Clean(a))
	cb, err2 := filepath.Abs(filepath.Clean(b))
	if err1 == nil && err2 == nil {
		if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
			if strings.EqualFold(ca, cb) {
				return true
			}
		} else if ca == cb {
			return true
		}
	}
	sa, e1 := os.Stat(a)
	sb, e2 := os.Stat(b)
	return e1 == nil && e2 == nil && os.SameFile(sa, sb)
}

func scanAudioDirectory(rootDir, excludeDir, nameOrder string) []LocalAudioFile {
	out := make([]LocalAudioFile, 0)
	if strings.TrimSpace(rootDir) == "" {
		return out
	}
	st, err := os.Stat(rootDir)
	if err != nil || !st.IsDir() {
		return out
	}
	_ = filepath.WalkDir(rootDir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		name := d.Name()
		if path != rootDir {
			if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "@") || name == "_lrc_tmp" {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.IsDir() && excludeDir != "" && isSameDirPath(path, excludeDir) {
				return filepath.SkipDir
			}
		}
		if d.IsDir() {
			return nil
		}
		extDot := strings.ToLower(filepath.Ext(name))
		if !allowedAudioExts[extDot] {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil || info.IsDir() {
			return nil
		}
		stem := strings.TrimSuffix(name, filepath.Ext(name))
		title, artist := splitAudioStem(stem, nameOrder)
		out = append(out, LocalAudioFile{
			Path:     path,
			Filename: name,
			Name:     title,
			Artist:   artist,
			Ext:      strings.TrimPrefix(extDot, "."),
			Bytes:    info.Size(),
			SizeText: fmtSize(info.Size()),
			Mtime:    info.ModTime().Unix(),
		})
		return nil
	})
	sort.Slice(out, func(i, j int) bool {
		if out[i].Mtime != out[j].Mtime {
			return out[i].Mtime > out[j].Mtime
		}
		return out[i].Filename < out[j].Filename
	})
	return out
}

// ScanLocalFiles scans downloaded and cached audio directories in pure Go and registers both
// directories with the MediaHandler allowlist.
func (m *Manager) ScanLocalFiles(outDir, cacheDir, nameOrder string) (downloaded, cached []LocalAudioFile, normOut, normCache string) {
	normOut = strings.TrimSpace(outDir)
	if normOut == "" {
		normOut = DefaultOutDir()
	}
	normOut = filepath.Clean(normOut)

	normCache = strings.TrimSpace(cacheDir)
	if normCache == "" {
		normCache = filepath.Join(normOut, "试听缓存")
	}
	normCache = filepath.Clean(normCache)

	m.RegisterAllowedDir(normOut)
	m.RegisterAllowedDir(normCache)

	downloaded = scanAudioDirectory(normOut, normCache, nameOrder)
	cached = scanAudioDirectory(normCache, "", nameOrder)
	return downloaded, cached, normOut, normCache
}
