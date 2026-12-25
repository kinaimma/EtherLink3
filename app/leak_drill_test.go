package main

import (
	"runtime"
	"testing"
	"time"
)

// 12-21 drill: nothing keeps running after it's done. Host, join, kick, leave and stop a fleet 15 times, and turn the
// Stream Deck link on and off; the number of goroutines comes back to where it started.
func TestNoLeftoverGoroutines(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	time.Sleep(300 * time.Millisecond)
	before := runtime.NumGoroutine()
	for i := 0; i < 15; i++ {
		h, ms := hostAndJoin(t, "A", "B")
		waitFor(t, 3*time.Second, "live", func() bool { return ms[0].snapshot()["link"] == "live" })
		hv := h.snapshot()["fleet"].(*fleetView)
		h.kick(hv.Members[1].ID)
		ms[1].stop()
		ms[0].stop()
		h.stop()
	}
	tele := newTelemetry()
	for i := 0; i < 50; i++ {
		d := newDeckLink(t.TempDir(), t.TempDir(), 1, tele, nil, &deckActs{t: tele})
		d.prefs.On = i%2 == 0
		d.apply()
		d.close()
	}
	var after int
	for w := 0; w < 50; w++ { // give closing connections a moment
		time.Sleep(100 * time.Millisecond)
		if after = runtime.NumGoroutine(); after <= before+2 {
			return
		}
	}
	buf := make([]byte, 1<<20)
	n := runtime.Stack(buf, true)
	t.Fatalf("goroutines: %d before, %d after\n%s", before, after, buf[:n])
}
