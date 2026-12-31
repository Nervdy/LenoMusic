package store

import (
	"path/filepath"
	"testing"
)

func TestStoreCRUD(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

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

	pl, err := db.CreatePlaylist("周杰伦无损精选", "我的最爱")
	if err != nil || pl.ID <= 0 {
		t.Fatalf("create playlist: %v", err)
	}
	if err := db.AddTrackToPlaylist(pl.ID, track); err != nil {
		t.Fatalf("add track: %v", err)
	}
	tracks, err := db.GetPlaylistTracks(pl.ID)
	if err != nil || len(tracks) != 1 {
		t.Fatalf("get playlist tracks: %+v, err=%v", tracks, err)
	}

	if err := db.SetPref("mode", "workbench"); err != nil {
		t.Fatalf("set pref: %v", err)
	}
	if got := db.GetPref("mode", "player"); got != "workbench" {
		t.Fatalf("expected workbench, got %s", got)
	}
}
