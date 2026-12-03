//go:build windows

package main

import (
	"errors"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32                       = syscall.NewLazyDLL("user32.dll")
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procSendInput                = user32.NewProc("SendInput")
	procGetForegroundWindow      = user32.NewProc("GetForegroundWindow")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procGetWindowThreadProcessId = user32.NewProc("GetWindowThreadProcessId")
	procOpenProcess              = kernel32.NewProc("OpenProcess")
	procCloseHandle              = kernel32.NewProc("CloseHandle")
	procQueryFullProcessImageW   = kernel32.NewProc("QueryFullProcessImageNameW")
)

const (
	inputKeyboard       = 1
	keyeventfKeyUp      = 0x0002
	keyeventfScanCode   = 0x0008
	scanLeftAlt         = 0x38
	scanX               = 0x2D
	processQueryLimited = 0x1000
)

// keybdInput mirrors KEYBDINPUT; input mirrors INPUT on 64-bit Windows
// (4-byte type + 4 padding + 32-byte union = 40 bytes).
type keybdInput struct {
	wVk         uint16
	wScan       uint16
	dwFlags     uint32
	time        uint32
	dwExtraInfo uintptr
}

type input struct {
	typ uint32
	_   uint32
	ki  keybdInput
	_   [8]byte
}

func inputSupported() bool { return true }

func sendKey(scan uint16, up bool) error {
	flags := uint32(keyeventfScanCode)
	if up {
		flags |= keyeventfKeyUp
	}
	in := input{typ: inputKeyboard, ki: keybdInput{wScan: scan, dwFlags: flags}}
	n, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	if n != 1 {
		if err != nil && err.Error() != "The operation completed successfully." {
			return err
		}
		return errors.New("Windows blocked the keypress (is Star Citizen running as administrator?)")
	}
	return nil
}

// sendAltX presses Left Alt + X using hardware scan codes, which games that
// read raw/DirectInput keyboard input recognise. Short holds make sure the
// game's input polling sees each key.
func sendAltX() error {
	if err := sendKey(scanLeftAlt, false); err != nil {
		return err
	}
	time.Sleep(40 * time.Millisecond)
	errX := sendKey(scanX, false)
	time.Sleep(70 * time.Millisecond)
	_ = sendKey(scanX, true)
	time.Sleep(40 * time.Millisecond)
	_ = sendKey(scanLeftAlt, true)
	return errX
}

func foregroundWindow() (exe, title string) {
	full, title := foregroundFull()
	if full != "" {
		exe = filepath.Base(full)
	}
	return exe, title
}

// foregroundExePath returns the full path of the active window's program.
func foregroundExePath() string {
	full, _ := foregroundFull()
	return full
}

func foregroundFull() (exe, title string) {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return "", ""
	}
	buf := make([]uint16, 512)
	n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	title = syscall.UTF16ToString(buf[:n])
	var pid uint32
	procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return "", title
	}
	h, _, _ := procOpenProcess.Call(processQueryLimited, 0, uintptr(pid))
	if h == 0 {
		return "", title
	}
	defer procCloseHandle.Call(h)
	pbuf := make([]uint16, 1024)
	size := uint32(len(pbuf))
	ok, _, _ := procQueryFullProcessImageW.Call(h, 0, uintptr(unsafe.Pointer(&pbuf[0])), uintptr(unsafe.Pointer(&size)))
	if ok != 0 {
		exe = syscall.UTF16ToString(pbuf[:size])
	}
	return exe, title
}

func isStarCitizen(exe, title string) bool {
	return strings.EqualFold(exe, "StarCitizen.exe") || (exe == "" && strings.EqualFold(strings.TrimSpace(title), "Star Citizen"))
}
