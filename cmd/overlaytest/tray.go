//go:build windows

package main

// A tray icon with the test's controls (12-19c), so methods, the mouse and capture can be changed without the hotkeys
// and without clicking the page (which can't be clicked while the mouse goes to the game).

import (
	"syscall"
	"unsafe"
)

var (
	pShellNotifyIconW         = shell32.NewProc("Shell_NotifyIconW")
	pLoadIconW                = user32.NewProc("LoadIconW")
	pCreatePopupMenu          = user32.NewProc("CreatePopupMenu")
	pAppendMenuW              = user32.NewProc("AppendMenuW")
	pTrackPopupMenu           = user32.NewProc("TrackPopupMenu")
	pDestroyMenu              = user32.NewProc("DestroyMenu")
	pSetForegroundWindow      = user32.NewProc("SetForegroundWindow")
	pSetWindowDisplayAffinity = user32.NewProc("SetWindowDisplayAffinity")
)

const (
	wmTray        = wmApp + 1
	nimAdd        = 0
	nimDelete     = 2
	nifMessage    = 0x1
	nifIcon       = 0x2
	nifTip        = 0x4
	mfString      = 0x0
	mfGrayed      = 0x1
	mfChecked     = 0x8
	mfSeparator   = 0x800
	tpmReturnCmd  = 0x100
	tpmRightBtn   = 0x2
	wmLButtonUp   = 0x0202
	wmRButtonUp   = 0x0205
	wmNull        = 0x0000
	wdaNone       = 0x0
	wdaExcludeCap = 0x11 // WDA_EXCLUDEFROMCAPTURE, Windows 10 2004 and later
)

type notifyIconData struct {
	Size            uint32
	Wnd             uintptr
	ID              uint32
	Flags           uint32
	CallbackMessage uint32
	Icon            uintptr
	Tip             [128]uint16
	State           uint32
	StateMask       uint32
	Info            [256]uint16
	Version         uint32
	InfoTitle       [64]uint16
	InfoFlags       uint32
	GUIDItem        guid
	BalloonIcon     uintptr
}

func trayData() notifyIconData {
	d := notifyIconData{Wnd: hwnd, ID: 1}
	d.Size = uint32(unsafe.Sizeof(d))
	return d
}

func trayAdd() {
	d := trayData()
	d.Flags = nifMessage | nifIcon | nifTip
	d.CallbackMessage = wmTray
	d.Icon, _, _ = pLoadIconW.Call(0, 32512) // IDI_APPLICATION
	tip, _ := syscall.UTF16FromString("Ether Link overlay test")
	copy(d.Tip[:len(d.Tip)-1], tip)
	if r, _, _ := pShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&d))); r == 0 {
		logf("tray icon: couldn't add it")
	} else {
		logf("tray icon: added (right-click it for the test's controls)")
	}
}

func trayRemove() {
	d := trayData()
	pShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&d)))
}

const (
	cmdMouse = iota + 100
	cmdHide
	cmdAutoHide
	cmdMark
	cmdCheck
	cmdCapture
	cmdMonitor
	cmdCT1
	cmdCT2
	cmdMethodA
	cmdMethodB
	cmdMethodC
	cmdMethodD
	cmdQuit
	cmdActivate
)

func trayMenu() {
	mu.Lock()
	s := st
	mu.Unlock()
	m, _, _ := pCreatePopupMenu.Call()
	add := func(id int, text string, checked bool) {
		f := uintptr(mfString)
		if checked {
			f |= mfChecked
		}
		t, _ := syscall.UTF16PtrFromString(text)
		pAppendMenuW.Call(m, f, uintptr(id), uintptr(unsafe.Pointer(t)))
	}
	sep := func() { pAppendMenuW.Call(m, mfSeparator, 0, 0) }
	add(cmdMouse, "Mouse goes to the game", s.ClickThrough)
	add(cmdHide, "Hidden", s.Hidden)
	add(cmdAutoHide, "Auto-hide when the game isn't in front", s.AutoHide)
	add(cmdCapture, "Hide from screen recording (OBS, Discord)", s.NoCapture)
	add(cmdActivate, "With the mouse on the overlay, make it the active window", s.Activate)
	add(cmdMonitor, "Next monitor", false)
	sep()
	add(cmdMark, "Mark this moment in the log", false)
	add(cmdCheck, "Run the self-check", false)
	sep()
	add(cmdCT1, "Click-through 1: layered", s.CTMethod == 1)
	add(cmdCT2, "Click-through 2: transparent only", s.CTMethod == 2)
	sep()
	add(cmdMethodA, "See-through A: no window surface (restarts)", s.Method == "a")
	add(cmdMethodB, "See-through B: DWM blur-behind (restarts)", s.Method == "b")
	add(cmdMethodC, "See-through C: DWM glass frame (restarts)", s.Method == "c")
	add(cmdMethodD, "See-through D: color key (restarts)", s.Method == "d")
	sep()
	add(cmdQuit, "Quit", false)

	var p point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	pSetForegroundWindow.Call(hwnd) // or the menu won't close when clicking elsewhere
	cmd, _, _ := pTrackPopupMenu.Call(m, tpmReturnCmd|tpmRightBtn, uintptr(p.X), uintptr(p.Y), 0, hwnd, 0)
	pPostMessageW.Call(hwnd, wmNull, 0, 0)
	pDestroyMenu.Call(m)
	if cmd != 0 {
		logf("tray: %s", trayNames[int(cmd)])
	}
	switch int(cmd) {
	case cmdMouse:
		act(actClickThrough, 0)
	case cmdHide:
		act(actHide, 0)
	case cmdAutoHide:
		act(actAutoHide, 0)
	case cmdMark:
		act(actMark, 0)
	case cmdCheck:
		act(actCheck, 0)
	case cmdCapture:
		setNoCapture(!s.NoCapture)
	case cmdMonitor:
		act(actMonitor, 0)
	case cmdActivate:
		lock(func(x *state) { x.Activate = !x.Activate })
		applyClickThrough()
	case cmdCT1:
		act(actCTMethod, 1)
	case cmdCT2:
		act(actCTMethod, 2)
	case cmdMethodA, cmdMethodB, cmdMethodC, cmdMethodD:
		if err := restartWith(string(rune('a' + int(cmd) - cmdMethodA))); err != nil {
			logf("restart: %v", err)
		}
	case cmdQuit:
		act(actQuit, 0)
	}
}

var trayNames = map[int]string{cmdMouse: "mouse to game / overlay", cmdHide: "show / hide", cmdAutoHide: "auto-hide on / off",
	cmdMark: "mark", cmdCheck: "self-check", cmdCapture: "hide from screen recording on / off", cmdMonitor: "next monitor",
	cmdCT1: "click-through 1", cmdCT2: "click-through 2", cmdMethodA: "method A", cmdMethodB: "method B", cmdMethodC: "method C",
	cmdMethodD: "method D", cmdQuit: "quit", cmdActivate: "active window on / off"}

// setNoCapture: whether screen recorders (OBS display capture, Discord screen share) see the overlay. Streamers may
// want it off the stream; others may want it in their clips.
func setNoCapture(on bool) {
	a := uintptr(wdaNone)
	if on {
		a = wdaExcludeCap
	}
	r, _, err := pSetWindowDisplayAffinity.Call(hwnd, a)
	if r == 0 {
		logf("hide from screen recording %v: Windows said no (%v)", on, err)
		return
	}
	logf("hide from screen recording: %v", on)
	lock(func(x *state) { x.NoCapture = on })
}
