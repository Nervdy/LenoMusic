package services

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"desktop/internal/sidecar"
	"desktop/internal/store"

	"github.com/egoist/mygo"
)

// AppService bridges native desktop APIs and Sidecar runtime metadata to the web frontend.
type AppService struct {
	Sidecar *sidecar.Manager
}

type RuntimeStatus struct {
	SidecarURL   string `json:"sidecarUrl"`
	SidecarToken string `json:"sidecarToken"`
	MediaBaseURL string `json:"mediaBaseUrl"`
	PluginOk     bool   `json:"pluginOk"`
	PluginStatus string `json:"pluginStatus"`
	SourcesCount int    `json:"sourcesCount"`
	Started      bool   `json:"started"`
	LastError    string `json:"lastError,omitempty"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	Version      string `json:"version"`
}

// GetRuntimeInfo returns connection details for the Leno HTTP Sidecar and media proxy.
func (a *AppService) GetRuntimeInfo() RuntimeStatus {
	info := a.Sidecar.Info()
	return RuntimeStatus{
		SidecarURL:   info.SidecarURL,
		SidecarToken: info.SidecarToken,
		MediaBaseURL: info.MediaBaseURL,
		PluginOk:     info.PluginOk,
		PluginStatus: info.PluginStatus,
		SourcesCount: info.SourcesCount,
		Started:      info.Started,
		LastError:    info.LastError,
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		Version:      "0.3.0",
	}
}

// SidecarResponse is returned by AppService.SidecarRequest.
type SidecarResponse struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// SidecarRequest forwards an HTTP call to the local Leno Sidecar over Go net/http,
// bypassing WKWebView CORS / ATS / Mixed-Content restrictions.
func (a *AppService) SidecarRequest(ctx context.Context, method, path, bodyJSON string) (SidecarResponse, error) {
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
	return paths[0], nil
}

// DownloadTrack downloads audio natively via Go net/http using Sidecar-resolved URLs.
func (a *AppService) DownloadTrack(ctx context.Context, req sidecar.DownloadParams) sidecar.DownloadResult {
	return a.Sidecar.DownloadTrack(ctx, req)
}

// OpenDirectory ensures the directory exists and opens it in Finder / Explorer.
func (a *AppService) OpenDirectory(dir string) error {
	if dir == "" {
		return nil
	}
	_ = os.MkdirAll(dir, 0o755)
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", dir).Start()
	case "windows":
		return exec.Command("explorer", filepath.Clean(dir)).Start()
	default:
		return exec.Command("xdg-open", dir).Start()
	}
}

// RevealPath opens the file manager and highlights the given file or folder.
func (a *AppService) RevealPath(path string) error {
	if path == "" {
		return nil
	}
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", "-R", path).Start()
	case "windows":
		return exec.Command("explorer", "/select,"+filepath.Clean(path)).Start()
	default:
		return exec.Command("xdg-open", filepath.Dir(path)).Start()
	}
}

// UpdateNowPlaying updates the OS media controls / Now Playing widget.
func (a *AppService) UpdateNowPlaying(title, artist, album string, playing bool, durationSec, posSec float64) {
	mygo.NowPlaying.Set(mygo.NowPlayingInfo{
		Title:    title,
		Artist:   artist,
		Album:    album,
		Duration: time.Duration(durationSec * float64(time.Second)),
	})
	state := mygo.PlaybackPaused
	if playing {
		state = mygo.PlaybackPlaying
	}
	mygo.NowPlaying.SetPlayback(state, time.Duration(posSec*float64(time.Second)))
}

// MusicStoreService exposes local favorites, custom playlists, recent plays, and UI preferences.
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

func (s *MusicStoreService) SetPref(key, value string) error {
	return s.DB.SetPref(key, value)
}
