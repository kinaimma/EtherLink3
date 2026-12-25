package fnav

import (
	"encoding/json"
	"sync"
	"testing"
)

// pres updates mutate the friend maps that State() hands out
func TestPresStateRace(t *testing.T) {
	c := New(Options{Load: func() *Identity { return nil }})
	c.me = map[string]any{"friends": []any{map[string]any{"h": "Bob", "s": "off", "seen": 1.0}}}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 30000; i++ {
			_, _ = json.Marshal(c.State())
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 30000; i++ {
			_ = c.onMsg(map[string]any{"t": "pres", "h": "bob", "s": "game", "seen": float64(i)})
		}
	}()
	wg.Wait()
}
