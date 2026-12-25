//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

// tryShared: take the one-per-PC things (HUD, Stream Deck, FrontierNav) if no other edition has them: a named mutex
// for this Windows session that both editions ask for. Held until the process ends.
func tryShared() bool {
	name, _ := syscall.UTF16PtrFromString(`Local\SCEtherLink-shared-owner`)
	h, _, err := procCreateMutex.Call(0, 0, uintptr(unsafe.Pointer(name)))
	if h == 0 {
		return true // can't tell: run them rather than nobody
	}
	if err == syscall.ERROR_ALREADY_EXISTS {
		_ = syscall.CloseHandle(syscall.Handle(h)) // an open handle would keep the other's mutex alive after it exits
		return false
	}
	return true
}
