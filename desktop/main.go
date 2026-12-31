package main

import (
	"log"

	"desktop/internal/services"
	"desktop/internal/sidecar"
	"desktop/internal/store"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
)

func main() {
	dbPath, err := store.DefaultDBPath()
	if err != nil {
		log.Fatalf("resolve db path: %v", err)
	}
	db, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("open sqlite db: %v", err)
	}
	defer db.Close()

	mgr := sidecar.NewManager()
	if err := mgr.Start(); err != nil {
		log.Printf("warning: sidecar failed to start: %v", err)
	}
	defer mgr.Shutdown()

	if err := protocol.Handle("lenomedia", mgr.MediaHandler()); err != nil {
		log.Printf("warning: register lenomedia protocol failed: %v", err)
	}

	mygo.Bind(
		&services.AppService{Sidecar: mgr},
		&services.MusicStoreService{DB: db},
	)

	mygo.App.OnBeforeQuit(func(_ *mygo.QuitEvent) {
		mgr.Shutdown()
	})

	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title:           "LenoMusic",
			Width:           1220,
			Height:          780,
			MinWidth:        960,
			MinHeight:       620,
			BackgroundColor: "#FAFAFA",
			StateKey:        "lenomusic-main",
			URL:             "/",
		})
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
