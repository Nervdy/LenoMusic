package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestStoreCRUDAndPragmas(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "test.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

	// Verify WAL, foreign_keys, and user_version
	var jm string
	if err := db.sql.QueryRow(`PRAGMA journal_mode;`).Scan(&jm); err != nil || !strings.EqualFold(jm, "wal") {
		t.Fatalf("expected journal_mode=wal, got %q err=%v", jm, err)
	}
	var fk int
	if err := db.sql.QueryRow(`PRAGMA foreign_keys;`).Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("expected foreign_keys=1, got %d err=%v", fk, err)
	}
	var uv int
	if err := db.sql.QueryRow(`PRAGMA user_version;`).Scan(&uv); err != nil || uv != schemaVersion {
		t.Fatalf("expected user_version=%d, got %d err=%v", schemaVersion, uv, err)
	}

	track := TrackItem{
		SongID:       "12345",
		Src:          "kuwo",
		SrcName:      "酷我",
		Name:         "晴天",
		Artist:       "周杰伦",
		Album:        "叶惠美",
		Duration:     269,
		DurationText: "4:29",
		Ext:          "flac",
		SizeText:     "52.83 MB",
		Bytes:        55396000,
	}

	liked, err := db.ToggleFavorite(track)
	if err != nil || !liked {
		t.Fatalf("expected liked=true, got %v, err=%v", liked, err)
	}
	favs, err := db.ListFavorites()
	if err != nil || len(favs) != 1 || favs[0].Name != "晴天" {
		t.Fatalf("unexpected favorites: %+v, err=%v", favs, err)
	}
	liked, err = db.ToggleFavorite(track)
	if err != nil || liked {
		t.Fatalf("expected liked=false after toggle-off, got %v err=%v", liked, err)
	}

	// Playlist CRUD + cascade delete + FK enforcement
	pl, err := db.CreatePlaylist("周杰伦无损精选", "我的最爱")
	if err != nil || pl.ID <= 0 {
		t.Fatalf("create playlist: %v", err)
	}
	if err := db.RenamePlaylist(pl.ID, "叶惠美精选"); err != nil {
		t.Fatalf("rename playlist: %v", err)
	}
	if err := db.AddTrackToPlaylist(pl.ID, track); err != nil {
		t.Fatalf("add track: %v", err)
	}
	tracks, err := db.GetPlaylistTracks(pl.ID)
	if err != nil || len(tracks) != 1 {
		t.Fatalf("get playlist tracks: %+v, err=%v", tracks, err)
	}
	if err := db.RemoveTrackFromPlaylist(pl.ID, MakeTrackKey(track)); err != nil {
		t.Fatalf("remove track: %v", err)
	}
	if err := db.AddTrackToPlaylist(pl.ID, track); err != nil {
		t.Fatalf("re-add track: %v", err)
	}
	if err := db.DeletePlaylist(pl.ID); err != nil {
		t.Fatalf("delete playlist: %v", err)
	}
	var orphanCnt int
	if err := db.sql.QueryRow(`SELECT COUNT(1) FROM playlist_tracks WHERE playlist_id = ?`, pl.ID).Scan(&orphanCnt); err != nil || orphanCnt != 0 {
		t.Fatalf("expected 0 orphan playlist_tracks after delete, got %d err=%v", orphanCnt, err)
	}
	if err := db.AddTrackToPlaylist(99999, track); err == nil {
		t.Fatalf("expected FK error adding track to non-existent playlist")
	}

	// Prefs: SetPref, GetPref, GetPrefs
	if err := db.SetPref("mode", "workbench"); err != nil {
		t.Fatalf("set pref: %v", err)
	}
	if err := db.SetPref("volume", "75"); err != nil {
		t.Fatalf("set pref volume: %v", err)
	}
	if got := db.GetPref("mode", "player"); got != "workbench" {
		t.Fatalf("expected workbench, got %s", got)
	}
	prefs, err := db.GetPrefs()
	if err != nil || prefs["mode"] != "workbench" || prefs["volume"] != "75" {
		t.Fatalf("unexpected prefs map: %+v err=%v", prefs, err)
	}

	// Download history CRUD
	id1, err := db.AddDownloadHistory(DownloadHistoryItem{
		Src:      "kuwo",
		TrackID:  "12345",
		Name:     "晴天",
		Artist:   "周杰伦",
		Album:    "叶惠美",
		Ext:      "flac",
		SizeText: "52.83 MB",
		Path:     "/music/晴天 - 周杰伦.flac",
		OK:       true,
		Message:  "done",
	})
	if err != nil || id1 <= 0 {
		t.Fatalf("add download history: id=%d err=%v", id1, err)
	}
	hist, err := db.ListDownloadHistory(50)
	if err != nil || len(hist) != 1 || !hist[0].OK || hist[0].TrackID != "12345" || hist[0].SizeText != "52.83 MB" {
		t.Fatalf("unexpected download history: %+v err=%v", hist, err)
	}
	if err := db.ClearDownloadHistory(); err != nil {
		t.Fatalf("clear download history: %v", err)
	}
	hist, err = db.ListDownloadHistory(50)
	if err != nil || len(hist) != 0 {
		t.Fatalf("expected empty download history after clear, got %+v err=%v", hist, err)
	}
}

func TestStoreConcurrentToggleFavorite(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "race.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

	track := TrackItem{SongID: "99", Src: "kuwo", Name: "稻香", Artist: "周杰伦"}
	const workers = 20 // even number -> final state must be unliked
	var wg sync.WaitGroup
	errCh := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := db.ToggleFavorite(track); err != nil {
				errCh <- err
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent ToggleFavorite failed: %v", err)
	}
	favs, err := db.ListFavorites()
	if err != nil || len(favs) != 0 {
		t.Fatalf("after %d toggles expected 0 favorites, got %d err=%v", workers, len(favs), err)
	}
}

func TestStoreRecentPlaysPruning(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "recent.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

	for i := 1; i <= 230; i++ {
		if err := db.AddRecent(TrackItem{
			SongID: fmt.Sprintf("id-%d", i),
			Src:    "kuwo",
			Name:   fmt.Sprintf("Track %d", i),
			Artist: "Artist",
		}); err != nil {
			t.Fatalf("AddRecent %d: %v", i, err)
		}
	}
	var total int
	if err := db.sql.QueryRow(`SELECT COUNT(1) FROM recent_plays`).Scan(&total); err != nil || total != maxRecentPlays {
		t.Fatalf("expected pruned table size %d, got %d err=%v", maxRecentPlays, total, err)
	}
	recent, err := db.ListRecent()
	if err != nil || len(recent) != maxRecentPlays {
		t.Fatalf("expected %d recent items, got %d err=%v", maxRecentPlays, len(recent), err)
	}
	if recent[0].SongID != "id-230" {
		t.Fatalf("expected newest item id-230 first, got %s", recent[0].SongID)
	}
}

func TestStoreLegacyV0MigrationAddsForeignKeyCascade(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy.db")
	// Seed a legacy v0 schema without FOREIGN KEY on playlist_tracks + one valid & one orphan track
	raw, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = raw.Exec(`
		CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
		CREATE TABLE playlist_tracks (playlist_id INTEGER NOT NULL, track_key TEXT NOT NULL, song_id TEXT NOT NULL DEFAULT '', src TEXT NOT NULL DEFAULT '', src_name TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', artist TEXT NOT NULL DEFAULT '', album TEXT NOT NULL DEFAULT '', duration INTEGER NOT NULL DEFAULT 0, duration_text TEXT NOT NULL DEFAULT '', ext TEXT NOT NULL DEFAULT '', size_text TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '', local_path TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (playlist_id, track_key));
		INSERT INTO playlists (id, name, created_at, updated_at) VALUES (1, 'Keep', 100, 100);
		INSERT INTO playlist_tracks (playlist_id, track_key, name, created_at) VALUES (1, 'kuwo:1', 'Valid', 100);
		INSERT INTO playlist_tracks (playlist_id, track_key, name, created_at) VALUES (999, 'kuwo:2', 'Orphan', 100);
	`)
	_ = raw.Close()
	if err != nil {
		t.Fatal(err)
	}

	db, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open legacy db: %v", err)
	}
	defer db.Close()

	tracks, err := db.GetPlaylistTracks(1)
	if err != nil || len(tracks) != 1 || tracks[0].Name != "Valid" {
		t.Fatalf("valid track lost during migration: %+v err=%v", tracks, err)
	}
	// Verify cascade deletion now works even via direct DELETE on playlists
	if _, err := db.sql.Exec(`DELETE FROM playlists WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	var cnt int
	if err := db.sql.QueryRow(`SELECT COUNT(1) FROM playlist_tracks`).Scan(&cnt); err != nil || cnt != 0 {
		t.Fatalf("expected 0 rows after cascade delete, got %d err=%v", cnt, err)
	}
}
