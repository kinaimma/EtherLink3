//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

func platformName() string { return "windows" }

func appDataDir() string {
	d := filepath.Join(localAppData(), appDataName)
	_ = os.MkdirAll(d, 0o755)
	return d
}

func browserArgs(url, size string) []string {
	return append([]string{
		"--app=" + url,
		"--user-data-dir=" + filepath.Join(appDataDir(), "browser-profile"),
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-mode",
		"--autoplay-policy=no-user-gesture-required",
		// IntensiveWakeUpThrottling: a hidden page's timers would drop to once a minute after five minutes behind the
		// game, which stalled the cache build's picture drawing (core.js nap() also gets round it with a worker)
		"--disable-features=msEdgeSidebarV2,msHubApps,msEdgeShopping,msUndersideButton,IntensiveWakeUpThrottling",
		"--window-size=" + size,
	}, browserExtra...)
}

// openWindow launches the UI in a chromeless Edge/Chrome app window with its
// own profile, so the process exits when the window closes.
func openWindow(url string) waiter {
	for _, b := range browserCandidates() {
		if _, err := os.Stat(b); err != nil {
			continue
		}
		cmd := exec.Command(b, browserArgs(url, "1480,940")...)
		if err := cmd.Start(); err == nil {
			return cmd
		}
	}
	openExternal(url)
	return nil
}

// openPopout opens a small extra app window (used for HCN's own web player).
func openPopout(url string) { openAppWindow(url, "480,780") }

// openAppWindow opens another chromeless window in the app's browser profile.
// The running browser picks it up, so the new process exits right away.
func openAppWindow(url, size string) {
	for _, b := range browserCandidates() {
		if _, err := os.Stat(b); err == nil {
			if exec.Command(b, browserArgs(url, size)...).Start() == nil {
				return
			}
		}
	}
	openExternal(url)
}

func openExternal(url string) {
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

func browserCandidates() []string {
	var out []string
	add := func(base string, rel ...string) {
		if base != "" {
			out = append(out, filepath.Join(append([]string{base}, rel...)...))
		}
	}
	pf86, pf, lad := os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), localAppData()
	for _, base := range []string{pf86, pf, lad} {
		add(base, "Microsoft", "Edge", "Application", "msedge.exe")
	}
	for _, base := range []string{pf, pf86, lad} {
		add(base, "Google", "Chrome", "Application", "chrome.exe")
	}
	for _, base := range []string{pf, pf86, lad} {
		add(base, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
	}
	return out
}

func localAppData() string {
	if v := os.Getenv("LOCALAPPDATA"); v != "" {
		return v
	}
	d, _ := os.UserCacheDir()
	return d
}

func openFolder(dir string) { _ = exec.Command("explorer", dir).Start() }

// openFile opens a file with the app Windows gives its kind (the Stream Deck plugin file: the Stream Deck app installs it)
func openFile(path string) { _ = exec.Command("rundll32", "url.dll,FileProtocolHandler", path).Start() }

func fatal(err error) {
	msg := "SC Ether Link couldn't start:\n\n" + err.Error()
	if exe, e := os.Executable(); e == nil {
		_ = os.WriteFile(filepath.Join(filepath.Dir(exe), "ether-link-error.log"), []byte(msg+"\n"), 0o644)
	}
	box := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString(msg)
	c, _ := syscall.UTF16PtrFromString("SC Ether Link")
	_, _, _ = box.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x10)
	os.Exit(1)
}

// hideWindow keeps a helper process (PowerShell for the folder picker) from flashing a console window.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}
