package main

import (
	"fmt"
	"sync"
	"testing"

	"sccompanion/internal/fnav"
)

func TestFnavPinsShared(t *testing.T) {
	a := newFnavApp(t.TempDir(), nil, nil)
	a.f.ID = fnav.NewIdentity()
	a.f.ID.Pins = map[string]string{"x": "k"}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 200; i++ {
			a.c.Trust(fmt.Sprint("h", i), "pub")
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 200; i++ {
			_ = a.c.KeyChanged([]any{map[string]any{"h": "x", "pub": "k2"}})
		}
	}()
	wg.Wait()
}
