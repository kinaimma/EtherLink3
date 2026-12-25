//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

var procCreateMutex = syscall.NewLazyDLL("kernel32.dll").NewProc("CreateMutexW")

// firstInstance: true for the first copy of this edition on this Windows session (a named mutex it holds until it
// exits); false when another copy already has it, even one still starting (stress test 12-20: two launches at the
// same moment both ran). Windows frees the mutex when the process ends, however it ends.
func firstInstance() bool {
	name, _ := syscall.UTF16PtrFromString(`Local\SCEtherLink-` + appID)
	h, _, err := procCreateMutex.Call(0, 0, uintptr(unsafe.Pointer(name)))
	if h == 0 {
		return true // can't tell: run rather than refuse to start
	}
	if err == syscall.ERROR_ALREADY_EXISTS {
		// let go of our handle to the other copy's mutex: an open handle keeps the mutex alive after that copy exits,
		// so asking again would never succeed (regression check 12-20)
		_ = syscall.CloseHandle(syscall.Handle(h))
		return false
	}
	return true
}
