//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
)

var instanceLock *os.File

// firstInstance: as on Windows, with a file lock in the app data folder (freed when the process ends)
func firstInstance() bool {
	f, err := os.OpenFile(filepath.Join(appDataDir(), "instance.lock"), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return true
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return false
	}
	instanceLock = f
	return true
}
