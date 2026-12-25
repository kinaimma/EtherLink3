//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
)

var sharedLock *os.File

// tryShared: as on Windows, with a file lock both editions ask for (in Ether Link's own data folder)
func tryShared() bool {
	dir := filepath.Join(filepath.Dir(appDataDir()), "SCEtherLink")
	_ = os.MkdirAll(dir, 0o755)
	f, err := os.OpenFile(filepath.Join(dir, "shared-owner.lock"), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return true
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return false
	}
	sharedLock = f
	return true
}
