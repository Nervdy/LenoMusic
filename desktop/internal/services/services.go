package services

import (
	"context"
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"desktop/internal/sidecar"
	"desktop/internal/store"

	"github.com/egoist/mygo"
)

// AppVersion can be overridden at build time via:
//
//	-ldflags "-X desktop/internal/services.AppVersion=0.3.1"
var AppVersion = "0.3.0"

// AppService bridges native desktop APIs, SQLite download history, and Sidecar runtime to the web frontend.
type AppService struct {
	Sidecar *sidecar.Manager
	DB      *store.DB
}

type RuntimeStatus struct {
	SidecarURL   string `json:"sidecarUrl"`
	MediaBaseURL string `json:"mediaBaseUrl"`
	PluginOk     bool   `json:"pluginOk"`
	PluginStatus string `json:"pluginStatus"`
	SourcesCount int    `json:"sourcesCount"`
	Started      bool   `json:"started"`
	FastAlive    bool   `json:"fastAlive"`
	SearchAlive  bool   `json:"searchAlive"`
	LastError    string `json:"lastError"`
	OS           string `json:"os"`
	Platform     string `json:"platform"`
	Arch         string `json:"arch"`
	Version      string `json:"version"`
}

// GetRuntimeStatus returns connection details and lane health for the Leno Sidecar and media proxy.
func (a *AppService) GetRuntimeStatus() RuntimeStatus {
	var info sidecar.RuntimeInfo
	if a.Sidecar != nil {
		info = a.Sidecar.Info()
	}
	return RuntimeStatus{
		SidecarURL:   info.SidecarURL,
		MediaBaseURL: info.MediaBaseURL,
		PluginOk:     info.PluginOk,
		PluginStatus: info.PluginStatus,
		SourcesCount: info.SourcesCount,
		Started:      info.Started,
		FastAlive:    info.FastAlive,
		SearchAlive:  info.SearchAlive,
		LastError:    info.LastError,
		OS:           runtime.GOOS,
		Platform:     runtime.GOOS,
		Arch:         runtime.GOARCH,
		Version:      AppVersion,
	}
}

// GetRuntimeInfo is a compatibility alias for GetRuntimeStatus.
func (a *AppService) GetRuntimeInfo() RuntimeStatus {
	return a.GetRuntimeStatus()
}

// RestartSidecar restarts the Leno Sidecar runtime and returns the refreshed status.
func (a *AppService) RestartSidecar() (RuntimeStatus, error) {
	if a.Sidecar == nil {
		return a.GetRuntimeStatus(), errors.New("sidecar manager 未初始化")
	}
	err := a.Sidecar.Restart()
	return a.GetRuntimeStatus(), err
}

// SidecarResponse is returned by AppService.SidecarRequest.
type SidecarResponse struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// SidecarRequest forwards an HTTP call to the local Leno Sidecar over Go net/http,
// bypassing WebView CORS / ATS / Mixed-Content restrictions.
func (a *AppService) SidecarRequest(ctx context.Context, method, path, bodyJSON string) (SidecarResponse, error) {
	if a.Sidecar == nil {
		return SidecarResponse{Status: 503}, errors.New("sidecar manager 未初始化")
	}
	status, body, err := a.Sidecar.Forward(ctx, method, path, bodyJSON)
	if err != nil {
		return SidecarResponse{Status: status, Body: body}, err
	}
	return SidecarResponse{Status: status, Body: body}, nil
}

// PickDirectory opens a native directory chooser dialog.
func (a *AppService) PickDirectory(title string) (string, error) {
	if title == "" {
		title = "选择输出目录"
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Title:             title,
		Directory:         true,
		CreateDirectories: true,
	})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	if a.Sidecar != nil {
		a.Sidecar.RegisterAllowedDir(paths[0])
	}
	return paths[0], nil
}

// DownloadTrackRequest describes a Go-native audio download request.
type DownloadTrackRequest = sidecar.DownloadTrackRequest

// DownloadTrackResult reports the outcome of a Go-native audio download.
type DownloadTrackResult = sidecar.DownloadTrackResult

// DownloadTrack downloads audio natively via Go net/http using Sidecar-resolved URLs & headers,
// and persists non-cache downloads into SQLite download_history.
func (a *AppService) DownloadTrack(ctx context.Context, req DownloadTrackRequest) (DownloadTrackResult, error) {
	if a.Sidecar == nil {
		return DownloadTrackResult{OK: false, Status: "failed", Error: "sidecar manager 未初始化"}, nil
	}
	res := a.Sidecar.DownloadTrack(ctx, req)

	if a.DB != nil && req.Mode != "cache" && !req.LyricOnly {
		msg := res.Status
		if res.Error != "" {
			msg = res.Error
		}
		_, _ = a.DB.AddDownloadHistory(store.DownloadHistoryItem{
			Src:       req.Src,
			TrackID:   req.ID,
			Name:      req.Name,
			Artist:    req.Artist,
			Album:     req.Album,
			Ext:       req.Ext,
			SizeText:  res.SizeText,
			Path:      res.Path,
			OK:        res.OK,
			Message:   msg,
			CreatedAt: time.Now().Unix(),
		})
	}
	return res, nil
}

// LocalAudioFile describes a local audio file returned by ListLocalFiles.
type LocalAudioFile = sidecar.LocalAudioFile

// LocalFilesResult holds Go-scanned local downloaded/cached audio files and SQLite download history.
type LocalFilesResult struct {
	OK         bool                        `json:"ok"`
	OutDir     string                      `json:"outdir"`
	CacheDir   string                      `json:"cachedir"`
	Downloaded []LocalAudioFile            `json:"downloaded"`
	Cached     []LocalAudioFile            `json:"cached"`
	History    []store.DownloadHistoryItem `json:"history"`
}

// ListLocalFiles scans outDir and cacheDir natively in Go and returns them alongside SQLite download history.
func (a *AppService) ListLocalFiles(_ context.Context, outDir, cacheDir string) (LocalFilesResult, error) {
	nameOrder := "name_artist"
	if a.DB != nil {
		nameOrder = a.DB.GetPref("nameorder", "name_artist")
	}
	var downloaded, cached []LocalAudioFile
	var normOut, normCache string
	if a.Sidecar != nil {
		downloaded, cached, normOut, normCache = a.Sidecar.ScanLocalFiles(outDir, cacheDir, nameOrder)
	} else {
		downloaded = make([]LocalAudioFile, 0)
		cached = make([]LocalAudioFile, 0)
		normOut = outDir
		normCache = cacheDir
	}

	history := make([]store.DownloadHistoryItem, 0)
	if a.DB != nil {
		if items, err := a.DB.ListDownloadHistory(200); err == nil && items != nil {
			history = items
		}
	}
	return LocalFilesResult{
		OK:         true,
		OutDir:     normOut,
		CacheDir:   normCache,
		Downloaded: downloaded,
		Cached:     cached,
		History:    history,
	}, nil
}

// ReadLocalLyric reads a sibling .lrc or .lrcx file next to an allowed local audio file.
func (a *AppService) ReadLocalLyric(audioPath string) (string, error) {
	if strings.TrimSpace(audioPath) == "" || a.Sidecar == nil {
		return "", nil
	}
	return a.Sidecar.ReadLocalLyric(audioPath)
}

func isUnsafeShellPath(p string) bool {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" || strings.HasPrefix(trimmed, "-") {
		return true
	}
	low := strings.ToLower(trimmed)
	if strings.Contains(low, "://") {
		return true
	}
	return false
}

// OpenDirectory ensures the directory exists, verifies it is a real directory, and opens it in Finder / Explorer.
func (a *AppService) OpenDirectory(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	if isUnsafeShellPath(dir) {
		return errors.New("非法目录路径")
	}
	clean, err := filepath.Abs(filepath.Clean(dir))
	if err != nil {
		return err
	}
	if st, statErr := os.Stat(clean); statErr == nil {
		if !st.IsDir() {
			return errors.New("目标路径不是目录")
		}
	} else if os.IsNotExist(statErr) {
		if mkErr := os.MkdirAll(clean, 0o755); mkErr != nil {
			return mkErr
		}
	} else {
		return statErr
	}
	cmd := openDirCmd(clean)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// RevealPath opens the file manager and highlights an existing file or folder.
func (a *AppService) RevealPath(path string) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	if isUnsafeShellPath(path) {
		return errors.New("非法文件路径")
	}
	clean, err := filepath.Abs(filepath.Clean(path))
	if err != nil {
		return err
	}
	if _, err := os.Stat(clean); err != nil {
		return err
	}
	cmd := revealPathCmd(clean)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func safeSecondsDuration(sec float64) time.Duration {
	if math.IsNaN(sec) || math.IsInf(sec, 0) || sec <= 0 {
		return 0
	}
	const maxSec = 24 * 60 * 60 // 24 hours sanity ceiling
	if sec > maxSec {
		sec = maxSec
	}
	return time.Duration(sec * float64(time.Second))
}

// UpdateNowPlaying updates the OS media controls / Now Playing widget.
func (a *AppService) UpdateNowPlaying(title, artist, album string, playing bool, durationSec, posSec float64) {
	mygo.NowPlaying.Set(mygo.NowPlayingInfo{
		Title:    title,
		Artist:   artist,
		Album:    album,
		Duration: safeSecondsDuration(durationSec),
	})
	state := mygo.PlaybackPaused
	if playing {
		state = mygo.PlaybackPlaying
	}
	mygo.NowPlaying.SetPlayback(state, safeSecondsDuration(posSec))
}

// MusicStoreService exposes local favorites, custom playlists, recent plays, UI preferences, and download history.
type MusicStoreService struct {
	DB *store.DB
}

func (s *MusicStoreService) ListFavorites() ([]store.TrackItem, error) {
	return s.DB.ListFavorites()
}

func (s *MusicStoreService) ToggleFavorite(track store.TrackItem) (bool, error) {
	return s.DB.ToggleFavorite(track)
}

func (s *MusicStoreService) ListPlaylists() ([]store.Playlist, error) {
	return s.DB.ListPlaylists()
}

func (s *MusicStoreService) CreatePlaylist(name, desc string) (store.Playlist, error) {
	return s.DB.CreatePlaylist(name, desc)
}

func (s *MusicStoreService) RenamePlaylist(id int64, name string) error {
	return s.DB.RenamePlaylist(id, name)
}

func (s *MusicStoreService) DeletePlaylist(id int64) error {
	return s.DB.DeletePlaylist(id)
}

func (s *MusicStoreService) GetPlaylistTracks(playlistID int64) ([]store.TrackItem, error) {
	return s.DB.GetPlaylistTracks(playlistID)
}

func (s *MusicStoreService) AddTrackToPlaylist(playlistID int64, track store.TrackItem) error {
	return s.DB.AddTrackToPlaylist(playlistID, track)
}

func (s *MusicStoreService) RemoveTrackFromPlaylist(playlistID int64, trackKey string) error {
	return s.DB.RemoveTrackFromPlaylist(playlistID, trackKey)
}

func (s *MusicStoreService) ListRecent() ([]store.TrackItem, error) {
	return s.DB.ListRecent()
}

func (s *MusicStoreService) AddRecent(track store.TrackItem) error {
	return s.DB.AddRecent(track)
}

func (s *MusicStoreService) GetPref(key, fallback string) string {
	return s.DB.GetPref(key, fallback)
}

func (s *MusicStoreService) GetPrefs() (map[string]string, error) {
	return s.DB.GetPrefs()
}

func (s *MusicStoreService) SetPref(key, value string) error {
	return s.DB.SetPref(key, value)
}

func (s *MusicStoreService) ListDownloadHistory(limit int) ([]store.DownloadHistoryItem, error) {
	return s.DB.ListDownloadHistory(limit)
}

func (s *MusicStoreService) ClearDownloadHistory() error {
	return s.DB.ClearDownloadHistory()
}
