package main

import (
	"log"
	"os"

	"desktop/internal/services"
	"desktop/internal/sidecar"
	"desktop/internal/store"

	"github.com/egoist/mygo"
)

func main() {
	// During `mygo generate` / `mygo build`, MyGo runs the binary with MYGO_GENERATE set
	// solely to reflect bound services and emit src/mygo.ts; skip DB & sidecar side effects.
	if os.Getenv("MYGO_GENERATE") != "" {
		mygo.Bind(
			&services.AppService{},
			&services.MusicStoreService{},
		)
		if err := mygo.App.Run(); err != nil {
			log.Fatal(err)
		}
		return
	}

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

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
	defer mgr.Shutdown()

	mygo.Bind(
		&services.AppService{Sidecar: mgr, DB: db},
		&services.MusicStoreService{DB: db},
	)

	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		for _, w := range mygo.Windows() {
			w.Show()
			w.Focus()
		}
	})

	mygo.App.OnQuit(func() {
		mgr.Shutdown()
		_ = db.Close()
	})

	mygo.App.WhenReady(func() {
		// Launch sidecar asynchronously so the window renders immediately without blocking up to 15s.
		go func() {
			if err := mgr.Start(); err != nil {
				log.Printf("warning: sidecar failed to start: %v", err)
			}
		}()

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
