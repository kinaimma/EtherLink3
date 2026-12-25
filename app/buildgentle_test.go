package main

import (
	"testing"
	"time"
)

func TestBuildGentle(t *testing.T) {
	defer buildBusy.Store(false)
	lastGameFront.Store(time.Now().UnixMilli() - 5000) // the game was in front 5 s ago
	if !gameFrontRecently() {
		t.Fatal("5 s after the game: still calm")
	}
	lastGameFront.Store(time.Now().Add(-buildCalm - time.Second).UnixMilli())
	if gameFrontRecently() {
		t.Fatal("31 s after: the build may go")
	}
	buildBusy.Store(false)
	t.Setenv("SCC_FAKE_GAME_RUNNING", "1")
	gameUpAt.Store(0)
	if buildWorkers(6) != 6 {
		t.Fatal("no build running: all workers")
	}
	buildBusy.Store(true)
	if buildWorkers(6) != 2 || buildWorkers(1) != 1 {
		t.Fatal("build beside the game: at most 2")
	}
	start := time.Now()
	buildPause() // calm long ago: no wait
	defer buildThread()()
	if time.Since(start) > time.Second {
		t.Fatal("buildPause waited")
	}
}
