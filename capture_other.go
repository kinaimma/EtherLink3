//go:build !windows

package main

import "errors"

func captureSupported() bool { return false }
func captureThreadInit()     {}

func gameWindow() (scrRect, bool, bool) { return scrRect{}, false, false }

func grabScreen(scrRect) (*rgbImg, error) { return nil, errors.New("screen capture is Windows only") }
