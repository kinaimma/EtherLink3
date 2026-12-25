//go:build !windows

package main

import (
	"errors"
	"os"
	"strings"
)

// Development stubs for non-Windows builds. SCC_FAKE_FOREGROUND lets tests
// pretend a window is focused.
func inputSupported() bool { return false }

func sendAltX() error {
	if os.Getenv("SCC_FAKE_FOREGROUND") != "" {
		return nil
	}
	return errors.New("keyboard input is only available on Windows")
}

func foregroundWindow() (string, string) {
	if v := os.Getenv("SCC_FAKE_FOREGROUND"); v != "" {
		return v, "Star Citizen"
	}
	return "", ""
}

func foregroundExePath() string { return "" }

func isStarCitizen(exe, title string) bool {
	return strings.EqualFold(exe, "StarCitizen.exe")
}
