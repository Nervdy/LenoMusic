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

	// 3. Stream Range 206 via MediaHandler (verify audio/flac MIME + fLaC magic bytes)
	info := mgr.Info()
	streamURL := info.MediaBaseURL + "/media/stream.flac?src=" + song.Src + "&id=" + song.ID + "&ext=" + song.Ext
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, streamURL, nil)
	req.Header.Set("Range", "bytes=0-15")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("stream request failed: %v", err)
	}
	chunk, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	ct := resp.Header.Get("Content-Type")
	if resp.StatusCode != 206 && resp.StatusCode != 200 {
		t.Fatalf("expected 206/200, got %d", resp.StatusCode)
	}
	if ct != "audio/flac" {
		t.Fatalf("expected Content-Type audio/flac, got %q", ct)
	}
	if len(chunk) < 4 || string(chunk[:4]) != "fLaC" {
		t.Fatalf("expected fLaC header, got %q", string(chunk))
	}
	if resp.Header.Get("Content-Disposition") != "" {
		t.Fatalf("unexpected Content-Disposition: %q", resp.Header.Get("Content-Disposition"))
	}

	// 4. Native Go DownloadTrack to temp dir
	tmpOut := filepath.Join(t.TempDir(), "dl")
	dl := mgr.DownloadTrack(ctx, DownloadParams{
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
	})
	if !dl.OK || dl.Bytes < 100000 {
		t.Fatalf("download failed: %+v", dl)
	}
	if _, err := os.Stat(dl.Path); err != nil {
		t.Fatalf("downloaded file missing: %v", err)
	}
	t.Logf("E2E OK: downloaded %s (%s, lyric=%d bytes)", dl.Path, dl.SizeText, dl.LyricBytes)

	// 5. Concurrency test: while searchLane is busy with netease, fastLane must serve /api/track/url immediately!
	searchDone := make(chan struct{})
	go func() {
		defer close(searchDone)
		_, _, _ = mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"周杰伦","sources":["netease"],"limit":5,"probe":true,"probeBudget":5000}`)
	}()
	time.Sleep(150 * time.Millisecond)
	t0 := time.Now()
	u, _, err := mgr.resolveStreamURL(ctx, song.Src, song.ID, "")
	elapsed := time.Since(t0)
	if err != nil || u == "" {
		t.Fatalf("concurrent fastLane resolveStreamURL failed: %v", err)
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

	// Start a slow multi-source search in the background to keep searchLane busy.
	firstDone := make(chan error, 1)
	go func() {
		_, _, err := mgr.Forward(ctx, http.MethodPost, "/api/search", `{"keyword":"周杰伦","sources":["netease","kugou","qq"],"limit":10,"probe":true,"probeBudget":5000}`)
		firstDone <- err
	}()

	// Wait briefly so the first search is definitely in-flight on searchLane.
	time.Sleep(250 * time.Millisecond)

	// Immediately issue a new search for a different keyword while the first is still running.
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
		t.Fatalf("preempting search was too slow (blocked by old search?): %v", elapsed)
	}
	t.Logf("Preempting search succeeded in %v with %d items (first=%q)", elapsed, len(sr.Items), sr.Items[0].Name)

	// First search must have been cancelled quickly rather than running to completion.
	select {
	case firstErr := <-firstDone:
		if firstErr == nil {
			t.Logf("first search finished before preemption took effect")
		} else {
			t.Logf("first search aborted as expected: %v", firstErr)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("first search was not cancelled promptly")
	}
}
