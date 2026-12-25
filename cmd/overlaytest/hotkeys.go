//go:build windows

package main

// Three ways of hearing the hotkeys, side by side (test 12-19c). In the 12-19b run RegisterHotKey registered all four
// and none of them arrived while Star Citizen was the active window. Likely cause: a game that reads the keyboard
// through raw input can ask Windows to skip other programs' RegisterHotKey hotkeys while it's in front (RIDEV_NOHOTKEYS).
// So this run listens three ways and logs which one heard each press; the first one to hear it acts.
//
//   - RegisterHotKey (what 12-19b used)
//   - a low-level keyboard hook (WH_KEYBOARD_LL), the way voice and streaming apps hear push-to-talk keys
//   - key polling (GetAsyncKeyState every 25 ms)
//
// None of them touch the game or send it anything. The hook and the polling only look at Ctrl, Shift and F9–F12;
// no other key is looked at or written down.

import (
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

var (
	pSetWindowsHookExW   = user32.NewProc("SetWindowsHookExW")
	pCallNextHookEx      = user32.NewProc("CallNextHookEx")
	pUnhookWindowsHookEx = user32.NewProc("UnhookWindowsHookEx")
	pGetAsyncKeyState    = user32.NewProc("GetAsyncKeyState")
)

const (
	whKeyboardLL = 13
	wmKeyDown    = 0x0100
	wmSysKeyDown = 0x0104
	vkShift      = 0x10
	vkControl    = 0x11
	wmHotkeyFrom = wmApp + 2 // wParam: hotkey id 1–4, lParam: where it was heard
)

const (
	fromRegister = iota + 1
	fromHook
	fromPolling
)

var (
	hotkeyNames = map[uintptr]string{1: "Ctrl+Shift+F10", 2: "Ctrl+Shift+F11", 3: "Ctrl+Shift+F12", 4: "Ctrl+Shift+F9"}
	hotkeyVK    = map[uintptr]uintptr{1: vkF10, 2: vkF11, 3: vkF12, 4: vkF9}
	fromNames   = map[uintptr]string{fromRegister: "RegisterHotKey", fromHook: "keyboard hook", fromPolling: "key polling"}
	hotkeyActed = map[uintptr]time.Time{}
	kbHook      uintptr
	scHwnd      uintptr // Star Citizen's window, from the diagnostics loop
	hookCB      = syscall.NewCallback(keyboardHook)
)

func keyDown(vk uintptr) bool {
	r, _, _ := pGetAsyncKeyState.Call(vk)
	return r&0x8000 != 0
}

func hotkeyID(vk uintptr) uintptr {
	for id, v := range hotkeyVK {
		if v == vk {
			return id
		}
	}
	return 0
}

// keyboardHook sees every key on the PC, on its own thread (below) that does nothing else, so no key ever waits on the
// overlay's window. It only posts a message when one of our four combos goes down, and always passes the key on.
func keyboardHook(code, wp, lp uintptr) uintptr {
	if int32(code) == 0 && (wp == wmKeyDown || wp == wmSysKeyDown) {
		vk := uintptr(*(*uint32)(ptr(lp))) // KBDLLHOOKSTRUCT.vkCode
		if id := hotkeyID(vk); id != 0 && keyDown(vkControl) && keyDown(vkShift) {
			pPostMessageW.Call(hwnd, wmHotkeyFrom, id, fromHook)
		}
	}
	r, _, _ := pCallNextHookEx.Call(0, code, wp, lp)
	return r
}

func startHotkeyListeners() {
	go func() { // the keyboard hook's thread
		runtime.LockOSThread()
		inst, _, _ := pGetModuleHandleW.Call(0)
		h, _, err := pSetWindowsHookExW.Call(whKeyboardLL, hookCB, inst, 0)
		if h == 0 {
			logf("keyboard hook: not installed (%v)", err)
			return
		}
		atomic.StoreUintptr(&kbHook, h)
		logf("keyboard hook: installed")
		var m msg
		for {
			if r, _, _ := pGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0); int32(r) <= 0 {
				return
			}
		}
	}()
	go func() { // key polling
		down := map[uintptr]bool{}
		for {
			time.Sleep(25 * time.Millisecond)
			mods := keyDown(vkControl) && keyDown(vkShift)
			for id, vk := range hotkeyVK {
				d := mods && keyDown(vk)
				if d && !down[id] {
					pPostMessageW.Call(hwnd, wmHotkeyFrom, id, fromPolling)
				}
				down[id] = d
			}
		}
	}()
}

func stopHotkeyListeners() {
	if h := atomic.SwapUintptr(&kbHook, 0); h != 0 {
		pUnhookWindowsHookEx.Call(h)
	}
}

// hotkeyHeard: on the window's thread. Every way that heard the press gets a line; the first one acts.
func hotkeyHeard(id, from uintptr) {
	mu.Lock()
	fg := st.Foreground
	mu.Unlock()
	if fg == "" {
		fg = "—"
	}
	first := time.Since(hotkeyActed[id]) > 700*time.Millisecond
	note := "(already done)"
	if first {
		note = "-> done"
		hotkeyActed[id] = time.Now()
	}
	logf("hotkey %s heard by %s (active window: %s) %s", hotkeyNames[id], fromNames[from], fg, note)
	lock(func(x *state) {
		if x.HotkeyWays == nil {
			x.HotkeyWays = map[string]int{}
		}
		x.HotkeyWays[fromNames[from]]++
	})
	if !first {
		return
	}
	switch id {
	case 1:
		act(actClickThrough, 0)
	case 2:
		act(actHide, 0)
	case 3:
		act(actQuit, 0)
	case 4:
		act(actMark, 0)
	}
}
