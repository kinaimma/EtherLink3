//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func platformName() string { return runtime.GOOS }

func appDataDir() string {
	d, err := os.UserCacheDir()
	if err != nil {
		d = os.TempDir()
	}
	d = filepath.Join(d, appDataName)
	_ = os.MkdirAll(d, 0o755)
	return d
}

func opener() string {
	if runtime.GOOS == "darwin" {
		return "open"
	}
	return "xdg-open"
}

func openWindow(url string) waiter {
	fmt.Println("SC Ether Link running at", url)
	_ = exec.Command(opener(), url).Start()
	return nil
}

func openPopout(url string)       { openExternal(url) }
func openAppWindow(url, _ string) { openExternal(url) }
func openExternal(url string)     { _ = exec.Command(opener(), url).Start() }
func openFolder(dir string)       { _ = exec.Command(opener(), dir).Start() }
func openFile(path string)        { _ = exec.Command(opener(), path).Start() }

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "SC Ether Link couldn't start:", err)
	os.Exit(1)
}

func hideWindow(cmd *exec.Cmd) {}
