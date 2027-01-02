package store

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const (
	schemaVersion       = 1
	maxRecentPlays      = 200
	maxDownloadHistory  = 2000
	defaultHistoryLimit = 200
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

// DownloadHistoryItem represents a completed or failed audio download record.
type DownloadHistoryItem struct {
	ID        int64  `json:"id"`
	Src       string `json:"src"`
	TrackID   string `json:"trackId"`
	Name      string `json:"name"`
	Artist    string `json:"artist"`
	Album     string `json:"album"`
	Ext       string `json:"ext"`
	SizeText  string `json:"sizeText"`
	Path      string `json:"path"`
	OK        bool   `json:"ok"`
	Message   string `json:"message"`
	CreatedAt int64  `json:"createdAt"`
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
	if err := d.configurePragmas(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := d.migrate(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return d, nil
}

func (d *DB) configurePragmas() error {
	pragmas := []string{
		`PRAGMA journal_mode = WAL;`,
		`PRAGMA busy_timeout = 5000;`,
		`PRAGMA foreign_keys = ON;`,
		`PRAGMA synchronous = NORMAL;`,
	}
	for _, p := range pragmas {
		if _, err := d.sql.Exec(p); err != nil {
			return fmt.Errorf("apply %s: %w", p, err)
		}
	}
	return nil
}

func (d *DB) Close() error {
	if d == nil || d.sql == nil {
		return nil
	}
	return d.sql.Close()
}

func (d *DB) migrate() error {
	var curVer int
	if err := d.sql.QueryRow(`PRAGMA user_version;`).Scan(&curVer); err != nil {
		return err
	}

	if curVer < 1 {
		if err := d.migrateToV1(); err != nil {
			return err
		}
		if _, err := d.sql.Exec(fmt.Sprintf(`PRAGMA user_version = %d;`, schemaVersion)); err != nil {
			return err
		}
	}
	return nil
}

func (d *DB) migrateToV1() error {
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
			PRIMARY KEY (playlist_id, track_key),
			FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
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
		`CREATE TABLE IF NOT EXISTS download_history (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			src TEXT NOT NULL DEFAULT '',
			track_id TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			artist TEXT NOT NULL DEFAULT '',
			album TEXT NOT NULL DEFAULT '',
			ext TEXT NOT NULL DEFAULT '',
			size_text TEXT NOT NULL DEFAULT '',
			path TEXT NOT NULL DEFAULT '',
			ok INTEGER NOT NULL DEFAULT 0,
			message TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL
		);`,
	}
	for _, s := range stmts {
		if _, err := d.sql.Exec(s); err != nil {
			return err
		}
	}

	// Upgrade legacy v0 playlist_tracks tables that lacked FOREIGN KEY ON DELETE CASCADE.
	if err := d.ensurePlaylistTracksFK(); err != nil {
		return err
	}

	indexes := []string{
		`CREATE INDEX IF NOT EXISTS idx_favorites_created_at ON favorites(created_at DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_playlists_updated_at ON playlists(updated_at DESC, id DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_created ON playlist_tracks(playlist_id, created_at DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_recent_plays_played_at ON recent_plays(played_at DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_download_history_created_at ON download_history(created_at DESC, id DESC);`,
	}
	for _, idx := range indexes {
		if _, err := d.sql.Exec(idx); err != nil {
			return err
		}
	}
	return nil
}

func (d *DB) ensurePlaylistTracksFK() error {
	rows, err := d.sql.Query(`PRAGMA foreign_key_list(playlist_tracks);`)
	if err != nil {
		return err
	}
	hasFK := rows.Next()
	_ = rows.Close()
	if hasFK {
		return nil
	}

	if _, err := d.sql.Exec(`PRAGMA foreign_keys = OFF;`); err != nil {
		return err
	}
	defer func() {
		_, _ = d.sql.Exec(`PRAGMA foreign_keys = ON;`)
	}()

	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	rebuild := []string{
		`CREATE TABLE playlist_tracks_new (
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
			PRIMARY KEY (playlist_id, track_key),
			FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
		);`,
		`INSERT INTO playlist_tracks_new
			(playlist_id, track_key, song_id, src, src_name, name, artist, album,
			 duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at)
			SELECT pt.playlist_id, pt.track_key, pt.song_id, pt.src, pt.src_name, pt.name, pt.artist, pt.album,
			       pt.duration, pt.duration_text, pt.ext, pt.size_text, pt.bytes, pt.url, pt.cover, pt.local_path, pt.created_at
			FROM playlist_tracks pt
			INNER JOIN playlists p ON p.id = pt.playlist_id;`,
		`DROP TABLE playlist_tracks;`,
		`ALTER TABLE playlist_tracks_new RENAME TO playlist_tracks;`,
	}
	for _, s := range rebuild {
		if _, err := tx.Exec(s); err != nil {
			return err
		}
	}
	return tx.Commit()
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
		FROM favorites ORDER BY created_at DESC, rowid DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTracks(rows)
}

// ToggleFavorite atomically adds or removes a track from favorites and returns the new liked state.
func (d *DB) ToggleFavorite(t TrackItem) (bool, error) {
	key := MakeTrackKey(t)
	tx, err := d.sql.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRow(`SELECT COUNT(1) FROM favorites WHERE track_key = ?`, key).Scan(&exists); err != nil {
		return false, err
	}
	if exists > 0 {
		if _, err := tx.Exec(`DELETE FROM favorites WHERE track_key = ?`, key); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, err
		}
		return false, nil
	}

	now := time.Now().Unix()
	if _, err := tx.Exec(`INSERT INTO favorites
		(track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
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
	trimmedDesc := strings.TrimSpace(desc)
	res, err := d.sql.Exec(`INSERT INTO playlists (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)`,
		name, trimmedDesc, now, now)
	if err != nil {
		return Playlist{}, err
	}
	id, _ := res.LastInsertId()
	return Playlist{ID: id, Name: name, Description: trimmedDesc, TrackCount: 0, CreatedAt: now, UpdatedAt: now}, nil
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
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM playlist_tracks WHERE playlist_id = ?`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM playlists WHERE id = ?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

func (d *DB) GetPlaylistTracks(playlistID int64) ([]TrackItem, error) {
	rows, err := d.sql.Query(`SELECT track_key, song_id, src, src_name, name, artist, album,
		duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at
		FROM playlist_tracks WHERE playlist_id = ? ORDER BY created_at DESC, rowid DESC`, playlistID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTracks(rows)
}

func (d *DB) AddTrackToPlaylist(playlistID int64, t TrackItem) error {
	key := MakeTrackKey(t)
	now := time.Now().Unix()
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`INSERT OR REPLACE INTO playlist_tracks
		(playlist_id, track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		playlistID, key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, now, playlistID); err != nil {
		return err
	}
	return tx.Commit()
}

func (d *DB) RemoveTrackFromPlaylist(playlistID int64, trackKey string) error {
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_key = ?`, playlistID, trackKey); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, time.Now().Unix(), playlistID); err != nil {
		return err
	}
	return tx.Commit()
}

func (d *DB) AddRecent(t TrackItem) error {
	key := MakeTrackKey(t)
	now := time.Now().Unix()
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`INSERT OR REPLACE INTO recent_plays
		(track_key, song_id, src, src_name, name, artist, album, duration, duration_text, ext, size_text, bytes, url, cover, local_path, played_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		key, t.SongID, t.Src, t.SrcName, t.Name, t.Artist, t.Album,
		t.Duration, t.DurationText, t.Ext, t.SizeText, t.Bytes, t.URL, t.Cover, t.LocalPath, now); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM recent_plays
		WHERE track_key NOT IN (
			SELECT track_key FROM recent_plays ORDER BY played_at DESC, rowid DESC LIMIT ?
		)`, maxRecentPlays); err != nil {
		return err
	}
	return tx.Commit()
}

func (d *DB) ListRecent() ([]TrackItem, error) {
	rows, err := d.sql.Query(`SELECT track_key, song_id, src, src_name, name, artist, album,
		duration, duration_text, ext, size_text, bytes, url, cover, local_path, played_at
		FROM recent_plays ORDER BY played_at DESC, rowid DESC LIMIT ?`, maxRecentPlays)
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

func (d *DB) GetPrefs() (map[string]string, error) {
	rows, err := d.sql.Query(`SELECT key, value FROM ui_prefs`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]string)
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

func (d *DB) SetPref(key, value string) error {
	_, err := d.sql.Exec(`INSERT OR REPLACE INTO ui_prefs (key, value) VALUES (?, ?)`, key, value)
	return err
}

func (d *DB) AddDownloadHistory(item DownloadHistoryItem) (int64, error) {
	now := item.CreatedAt
	if now <= 0 {
		now = time.Now().Unix()
	}
	okInt := 0
	if item.OK {
		okInt = 1
	}
	tx, err := d.sql.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.Exec(`INSERT INTO download_history
		(src, track_id, name, artist, album, ext, size_text, path, ok, message, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		item.Src, item.TrackID, item.Name, item.Artist, item.Album,
		item.Ext, item.SizeText, item.Path, okInt, item.Message, now)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	if _, err := tx.Exec(`DELETE FROM download_history
		WHERE id NOT IN (
			SELECT id FROM download_history ORDER BY created_at DESC, id DESC LIMIT ?
		)`, maxDownloadHistory); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func (d *DB) ListDownloadHistory(limit int) ([]DownloadHistoryItem, error) {
	if limit <= 0 {
		limit = defaultHistoryLimit
	}
	if limit > maxDownloadHistory {
		limit = maxDownloadHistory
	}
	rows, err := d.sql.Query(`SELECT id, src, track_id, name, artist, album, ext, size_text, path, ok, message, created_at
		FROM download_history ORDER BY created_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]DownloadHistoryItem, 0)
	for rows.Next() {
		var it DownloadHistoryItem
		var okInt int
		if err := rows.Scan(
			&it.ID, &it.Src, &it.TrackID, &it.Name, &it.Artist, &it.Album,
			&it.Ext, &it.SizeText, &it.Path, &okInt, &it.Message, &it.CreatedAt,
		); err != nil {
			return nil, err
		}
		it.OK = okInt != 0
		out = append(out, it)
	}
	return out, rows.Err()
}

func (d *DB) ClearDownloadHistory() error {
	_, err := d.sql.Exec(`DELETE FROM download_history`)
	return err
}
