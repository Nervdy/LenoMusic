package store

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// TrackItem represents a song persisted in favorites, playlists, or recent plays.
type TrackItem struct {
	TrackKey     string `json:"trackKey"`
	SongID       string `json:"id"`
	Src          string `json:"src"`
	SrcName      string `json:"srcName"`
	Name         string `json:"name"`
	Artist       string `json:"artist"`
	Album        string `json:"album"`
	Duration     int    `json:"duration"`
	DurationText string `json:"durationText"`
	Ext          string `json:"ext"`
	SizeText     string `json:"sizetext"`
	Bytes        int64  `json:"bytes"`
	URL          string `json:"url"`
	Cover        string `json:"cover"`
	LocalPath    string `json:"localPath"`
	CreatedAt    int64  `json:"createdAt"`
}

// Playlist represents a user-created playlist.
type Playlist struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	TrackCount  int    `json:"trackCount"`
	CreatedAt   int64  `json:"createdAt"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type DB struct {
	sql *sql.DB
}

func MakeTrackKey(t TrackItem) string {
	if strings.TrimSpace(t.TrackKey) != "" {
		return t.TrackKey
	}
	if t.Src != "" && t.SongID != "" {
		return t.Src + ":" + t.SongID
	}
	if t.LocalPath != "" {
		return "local:" + t.LocalPath
	}
	return strings.ToLower(strings.TrimSpace(t.Name) + "::" + strings.TrimSpace(t.Artist))
}

func DefaultDBPath() (string, error) {
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(cfgDir, "LenoMusicDesktop")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return filepath.Join(dir, "library.db"), nil
}

func Open(dbPath string) (*DB, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		return nil, err
	}
	conn, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	conn.SetMaxOpenConns(1)
	d := &DB{sql: conn}
	if err := d.migrate(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return d, nil
}

func (d *DB) Close() error {
	if d == nil || d.sql == nil {
		return nil
	}
	return d.sql.Close()
}

func (d *DB) migrate() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS favorites (
			track_key TEXT PRIMARY KEY,
			song_id TEXT NOT NULL DEFAULT '',
			src TEXT NOT NULL DEFAULT '',
			src_name TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			artist TEXT NOT NULL DEFAULT '',
			album TEXT NOT NULL DEFAULT '',
			duration INTEGER NOT NULL DEFAULT 0,
			duration_text TEXT NOT NULL DEFAULT '',
			ext TEXT NOT NULL DEFAULT '',
			size_text TEXT NOT NULL DEFAULT '',
			bytes INTEGER NOT NULL DEFAULT 0,
			url TEXT NOT NULL DEFAULT '',
			cover TEXT NOT NULL DEFAULT '',
			local_path TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS playlists (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS playlist_tracks (
			playlist_id INTEGER NOT NULL,
			track_key TEXT NOT NULL,
			song_id TEXT NOT NULL DEFAULT '',
			src TEXT NOT NULL DEFAULT '',
			src_name TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			artist TEXT NOT NULL DEFAULT '',
			album TEXT NOT NULL DEFAULT '',
			duration INTEGER NOT NULL DEFAULT 0,
			duration_text TEXT NOT NULL DEFAULT '',
			ext TEXT NOT NULL DEFAULT '',
			size_text TEXT NOT NULL DEFAULT '',
			bytes INTEGER NOT NULL DEFAULT 0,
			url TEXT NOT NULL DEFAULT '',
			cover TEXT NOT NULL DEFAULT '',
			local_path TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL,
			PRIMARY KEY (playlist_id, track_key)
		);`,
		`CREATE TABLE IF NOT EXISTS recent_plays (
			track_key TEXT PRIMARY KEY,
			song_id TEXT NOT NULL DEFAULT '',
			src TEXT NOT NULL DEFAULT '',
			src_name TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			artist TEXT NOT NULL DEFAULT '',
			album TEXT NOT NULL DEFAULT '',
			duration INTEGER NOT NULL DEFAULT 0,
			duration_text TEXT NOT NULL DEFAULT '',
			ext TEXT NOT NULL DEFAULT '',
			size_text TEXT NOT NULL DEFAULT '',
			bytes INTEGER NOT NULL DEFAULT 0,
			url TEXT NOT NULL DEFAULT '',
			cover TEXT NOT NULL DEFAULT '',
			local_path TEXT NOT NULL DEFAULT '',
			played_at INTEGER NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS ui_prefs (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);`,
	}
	for _, s := range stmts {
		if _, err := d.sql.Exec(s); err != nil {
			return err
		}
	}
	return nil
}

func scanTracks(rows *sql.Rows) ([]TrackItem, error) {
	out := make([]TrackItem, 0)
	for rows.Next() {
		var t TrackItem
		if err := rows.Scan(
			&t.TrackKey, &t.SongID, &t.Src, &t.SrcName, &t.Name, &t.Artist, &t.Album,
			&t.Duration, &t.DurationText, &t.Ext, &t.SizeText, &t.Bytes,
			&t.URL, &t.Cover, &t.LocalPath, &t.CreatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ListFavorites returns all liked tracks, newest first.
func (d *DB) ListFavorites() ([]TrackItem, error) {
	rows, err := d.sql.Query(`SELECT track_key, song_id, src, src_name, name, artist, album,
		duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at
		FROM favorites ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTracks(rows)
}

// ToggleFavorite adds or removes a track from favorites and returns the new liked state.
func (d *DB) ToggleFavorite(t TrackItem) (bool, error) {
	key := MakeTrackKey(t)
	var exists int
	err := d.sql.QueryRow(`SELECT COUNT(1) FROM favorites WHERE track_key = ?`, key).Scan(&exists)
	if err != nil {
		return false, err
	}
	if exists > 0 {
		_, err = d.sql.Exec(`DELETE FROM favorites WHERE track_key = ?`, key)
		return false, err
	}
	now := time.Now().Unix()
	_, err = d.sql.Exec(`INSERT INTO favorites
		(track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now)
	return true, err
}

// ListPlaylists returns all user playlists with track counts.
func (d *DB) ListPlaylists() ([]Playlist, error) {
	rows, err := d.sql.Query(`SELECT p.id, p.name, p.description,
		(SELECT COUNT(1) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS cnt,
		p.created_at, p.updated_at
		FROM playlists p ORDER BY p.updated_at DESC, p.id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Playlist, 0)
	for rows.Next() {
		var p Playlist
		if err := rows.Scan(&p.ID, &p.Name, &p.Description, &p.TrackCount, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (d *DB) CreatePlaylist(name, desc string) (Playlist, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Playlist{}, errors.New("歌单名称不能为空")
	}
	now := time.Now().Unix()
	res, err := d.sql.Exec(`INSERT INTO playlists (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)`,
		name, strings.TrimSpace(desc), now, now)
	if err != nil {
		return Playlist{}, err
	}
	id, _ := res.LastInsertId()
	return Playlist{ID: id, Name: name, Description: strings.TrimSpace(desc), TrackCount: 0, CreatedAt: now, UpdatedAt: now}, nil
}

func (d *DB) RenamePlaylist(id int64, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("歌单名称不能为空")
	}
	_, err := d.sql.Exec(`UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?`, name, time.Now().Unix(), id)
	return err
}

func (d *DB) DeletePlaylist(id int64) error {
	_, _ = d.sql.Exec(`DELETE FROM playlist_tracks WHERE playlist_id = ?`, id)
	_, err := d.sql.Exec(`DELETE FROM playlists WHERE id = ?`, id)
	return err
}

func (d *DB) GetPlaylistTracks(playlistID int64) ([]TrackItem, error) {
	rows, err := d.sql.Query(`SELECT track_key, song_id, src, src_name, name, artist, album,
		duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at
		FROM playlist_tracks WHERE playlist_id = ? ORDER BY created_at DESC`, playlistID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTracks(rows)
}

func (d *DB) AddTrackToPlaylist(playlistID int64, t TrackItem) error {
	key := MakeTrackKey(t)
	now := time.Now().Unix()
	_, err := d.sql.Exec(`INSERT OR REPLACE INTO playlist_tracks
		(playlist_id, track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		playlistID, key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now)
	if err != nil {
		return err
	}
	_, err = d.sql.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, now, playlistID)
	return err
}

func (d *DB) RemoveTrackFromPlaylist(playlistID int64, trackKey string) error {
	_, err := d.sql.Exec(`DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_key = ?`, playlistID, trackKey)
	if err != nil {
		return err
	}
	_, err = d.sql.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, time.Now().Unix(), playlistID)
	return err
}

func (d *DB) AddRecent(t TrackItem) error {
	key := MakeTrackKey(t)
	now := time.Now().Unix()
	_, err := d.sql.Exec(`INSERT OR REPLACE INTO recent_plays
		(track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, played_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now)
	return err
}

func (d *DB) ListRecent() ([]TrackItem, error) {
	rows, err := d.sql.Query(`SELECT track_key, song_id, src, src_name, name, artist, album,
		duration, duration_text, ext, size_text, bytes, url, cover, local_path, played_at
		FROM recent_plays ORDER BY played_at DESC LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTracks(rows)
}

func (d *DB) GetPref(key, fallback string) string {
	var val string
	if err := d.sql.QueryRow(`SELECT value FROM ui_prefs WHERE key = ?`, key).Scan(&val); err != nil {
		return fallback
	}
	return val
}

func (d *DB) SetPref(key, value string) error {
	_, err := d.sql.Exec(`INSERT OR REPLACE INTO ui_prefs (key, value) VALUES (?, ?)`, key, value)
	return err
}
