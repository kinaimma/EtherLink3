package main

import (
	"sync/atomic"
	"time"
)

/* The cache build next to the game (KinaImma 12-24: FPS fell to 30-40 while alt-tabbed to Interlink, and sometimes
   stayed down after going back). The build already waited while Star Citizen was in front, but a quick alt-tab started
   it again at full speed, and work already started kept going after going back. Now, while it runs:
   - it waits while the game is in front, and for 30 s after (a quick look at Interlink doesn't start it);
   - its threads run at Windows background priority (CPU, disk and memory), so the game always comes first;
   - with the game open, at most 2 files are made at once. */

var buildBusy atomic.Bool // the cache build is running

var lastGameFront atomic.Int64 // when Star Citizen was last seen in front (Unix ms)

const buildCalm = 30 * time.Second

// gameFrontRecently: the game is in front, or was less than buildCalm ago.
func gameFrontRecently() bool {
	now := time.Now().UnixMilli()
	if foregroundIsGame() {
		lastGameFront.Store(now)
		return true
	}
	return now-lastGameFront.Load() < buildCalm.Milliseconds()
}

// buildPause waits while the game is in front or was a moment ago. Only while the cache build runs.
func buildPause() {
	if !buildBusy.Load() {
		return
	}
	for gameFrontRecently() {
		time.Sleep(2 * time.Second)
	}
}

var gameUpAt atomic.Int64 // gameRunning, asked at most every 5 s (a process snapshot)
var gameUpWas atomic.Bool

func gameUpCached() bool {
	now := time.Now().UnixMilli()
	if now-gameUpAt.Load() > 5000 {
		gameUpWas.Store(gameRunning())
		gameUpAt.Store(now)
	}
	return gameUpWas.Load()
}

// buildWorkers: n, or at most 2 while the cache build runs beside the game.
func buildWorkers(n int) int {
	if buildBusy.Load() && gameUpCached() {
		return min(n, 2)
	}
	return n
}

// buildThread: background priority for the calling goroutine's thread while the cache build runs.
// Use as defer buildThread()().
func buildThread() func() {
	if !buildBusy.Load() {
		return func() {}
	}
	return lowThread()
}
