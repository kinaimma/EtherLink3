//go:build !windows

package main

import "os"

// gameRunning: development stub. SCC_FAKE_GAME_RUNNING=1 pretends the game is up.
func gameRunning() bool { return os.Getenv("SCC_FAKE_GAME_RUNNING") != "" }
