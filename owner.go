package main

// Ether Link and Interlink Portable on one PC (KinaImma 12-24: "Whichever was first"): there's one HUD window, one
// Stream Deck and one FrontierNav connection between them. The edition started first runs them; the other shows who
// does, and takes them over once that one closes (it asks again every few seconds).

import (
	"sync"
	"sync/atomic"
	"time"
)

var shared struct {
	asked atomic.Bool // startShared was called (tests and tools that never call it run everything)
	owned atomic.Bool
	once  sync.Once
	mu    sync.Mutex
	on    []func() // run once when this edition takes them over
}

// sharedOwned: this edition runs the HUD, the Stream Deck link and FrontierNav
func sharedOwned() bool { return !shared.asked.Load() || shared.owned.Load() }

// otherEdition: the edition that has them when this one doesn't
func otherEdition() string {
	if interlinkOnly() {
		return "Ether Link"
	}
	return "Interlink Portable"
}

// onShared runs fn when this edition takes them over (at once if it has them already)
func onShared(fn func()) {
	shared.mu.Lock()
	if sharedOwned() {
		shared.mu.Unlock()
		fn()
		return
	}
	shared.on = append(shared.on, fn)
	shared.mu.Unlock()
}

// startShared asks for them now, then every 3 s until this edition has them
func startShared() {
	shared.once.Do(func() {
		shared.asked.Store(true)
		if take() {
			return
		}
		go func() {
			for range time.Tick(3 * time.Second) {
				if take() {
					return
				}
			}
		}()
	})
}

func take() bool {
	if !tryShared() {
		return false
	}
	shared.mu.Lock()
	shared.owned.Store(true)
	fns := shared.on
	shared.on = nil
	shared.mu.Unlock()
	for _, fn := range fns {
		go fn()
	}
	return true
}

// sharedStatus: for the pages (HUD, Stream Deck, FrontierNav): who runs them
func sharedStatus() map[string]any {
	if sharedOwned() {
		return map[string]any{"owner": true}
	}
	return map[string]any{"owner": false, "by": otherEdition()}
}
