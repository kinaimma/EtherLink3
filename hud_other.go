//go:build !windows

package main

import "os"

// The HUD is a Windows window (hud_windows.go); elsewhere /api/hud still answers, with available false
// (SCC_FAKE_HUD=1 says true, for testing the HUD app and HUD setup page without Windows).
func hudAvailable() bool  { return os.Getenv("SCC_FAKE_HUD") != "" }
func hudStart(url string) {}
