//go:build windows

package main

import (
	"runtime"
	"syscall"
)

var (
	ltKernel            = syscall.NewLazyDLL("kernel32.dll")
	ltSetThreadPriority = ltKernel.NewProc("SetThreadPriority")
	ltGetCurrentThread  = ltKernel.NewProc("GetCurrentThread")
)

// lowThread puts this goroutine's thread in Windows background mode (low CPU, disk and memory priority) until the
// returned func runs. The goroutine stays on that thread meanwhile.
func lowThread() func() {
	runtime.LockOSThread()
	h, _, _ := ltGetCurrentThread.Call()
	if r, _, _ := ltSetThreadPriority.Call(h, 0x00010000); r == 0 { // THREAD_MODE_BACKGROUND_BEGIN
		runtime.UnlockOSThread() // already in background mode (nested): nothing to undo
		return func() {}
	}
	return func() {
		ltSetThreadPriority.Call(h, 0x00020000) // THREAD_MODE_BACKGROUND_END
		runtime.UnlockOSThread()
	}
}
