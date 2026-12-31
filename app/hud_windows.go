//go:build windows

package main

// The HUD window (12-20), built on what the five overlay test rounds proved on KinaImma's PC (overlay-test-results
// 2026-12-19): one always-on-top window over the game's monitor, WS_EX_NOREDIRECTIONBITMAP, WebView2 with a transparent
// background (~2 % CPU shown, ~0 hidden, no measurable game FPS cost).
//   - Click-through: WS_EX_LAYERED | WS_EX_TRANSPARENT with WS_EX_NOACTIVATE.
//   - Taking the mouse (clickable, HUD setup): drop both, then become the active window, retried every 25 ms for up to
//     5 s (Windows refuses the first try after a keyboard-hook hotkey; the first mouse move over the HUD makes it work).
//     Back to click-through: restore the styles and give the active window back to Star Citizen.
//   - Hotkeys: a low-level keyboard hook on its own thread, only for the keys the player set (RegisterHotKey doesn't fire
//     while the game is in front). It never sends anything and always passes the key on.
//   - Auto-hide: hidden while the game runs and neither it nor the HUD is the active window (250 ms check).
//   - Hide from screen recording: WDA_EXCLUDEFROMCAPTURE.
//   - Nothing is drawn while hidden (put_IsVisible false); the window is only made the first time the HUD is turned on.

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

//go:embed webview2/WebView2Loader.dll
var hudLoaderDLL []byte

// Microsoft.Web.WebView2 1.0.4402.50, build/native/x64/WebView2Loader.dll (go run ./cmd/overlaytest/getloader writes it here and beside the overlay test)
const hudLoaderSHA256 = "aab9cedc175f7c4173a864e4d8b5708ccde7a2bd5fd07ea7365e85944e6aaff3"

var (
	ovOle32 = syscall.NewLazyDLL("ole32.dll")

	ovRegisterClassExW             = user32.NewProc("RegisterClassExW")
	ovCreateWindowExW              = user32.NewProc("CreateWindowExW")
	ovDefWindowProcW               = user32.NewProc("DefWindowProcW")
	ovGetMessageW                  = user32.NewProc("GetMessageW")
	ovTranslateMessage             = user32.NewProc("TranslateMessage")
	ovDispatchMessageW             = user32.NewProc("DispatchMessageW")
	ovPostMessageW                 = user32.NewProc("PostMessageW")
	ovShowWindow                   = user32.NewProc("ShowWindow")
	ovSetWindowPos                 = user32.NewProc("SetWindowPos")
	ovGetWindowLongPtrW            = user32.NewProc("GetWindowLongPtrW")
	ovSetWindowLongPtrW            = user32.NewProc("SetWindowLongPtrW")
	ovSetLayeredWindowAttributes   = user32.NewProc("SetLayeredWindowAttributes")
	ovSetTimer                     = user32.NewProc("SetTimer")
	ovKillTimer                    = user32.NewProc("KillTimer")
	ovGetForegroundWindow          = user32.NewProc("GetForegroundWindow")
	ovSetForegroundWindow          = user32.NewProc("SetForegroundWindow")
	ovGetWindowThreadProcessId     = user32.NewProc("GetWindowThreadProcessId")
	ovEnumDisplayMonitors          = user32.NewProc("EnumDisplayMonitors")
	ovGetMonitorInfoW              = user32.NewProc("GetMonitorInfoW")
	ovLoadCursorW                  = user32.NewProc("LoadCursorW")
	ovGetClientRect                = user32.NewProc("GetClientRect")
	ovSetWindowDisplayAffinity     = user32.NewProc("SetWindowDisplayAffinity")
	ovSetWindowsHookExW            = user32.NewProc("SetWindowsHookExW")
	ovCallNextHookEx               = user32.NewProc("CallNextHookEx")
	ovUnhookWindowsHookEx          = user32.NewProc("UnhookWindowsHookEx")
	ovGetAsyncKeyState             = user32.NewProc("GetAsyncKeyState")
	ovPostThreadMessageW           = user32.NewProc("PostThreadMessageW")
	ovGetModuleHandleW             = kernel32.NewProc("GetModuleHandleW")
	ovGetCurrentThreadId           = kernel32.NewProc("GetCurrentThreadId")
	ovQueryFullProcessImageNameW   = kernel32.NewProc("QueryFullProcessImageNameW")
	ovGetStockObject               = gdi32.NewProc("GetStockObject")
	ovCoInitializeEx               = ovOle32.NewProc("CoInitializeEx")
	ovSetThreadDpiAwarenessContext = user32.NewProc("SetThreadDpiAwarenessContext")
)

const (
	ovWsPopup          = 0x80000000
	ovWsExTopmost      = 0x00000008
	ovWsExTransparent  = 0x00000020
	ovWsExToolWindow   = 0x00000080
	ovWsExLayered      = 0x00080000
	ovWsExNoRedirBmp   = 0x00200000
	ovWsExNoActivate   = 0x08000000
	ovGwlExStyle       = ^uintptr(19) // -20
	ovSwHide           = 0
	ovSwShowNoActivate = 4
	ovSwpNoActivate    = 0x0010
	ovSwpFrameChanged  = 0x0020
	ovSwpNoMove        = 0x0002
	ovSwpNoSize        = 0x0001
	ovHwndTopmost      = ^uintptr(0) // -1
	ovLwaAlpha         = 0x2
	ovWmSize           = 0x0005
	ovWmTimer          = 0x0113
	ovWmMouseActivate  = 0x0021
	ovMaActivate       = 1
	ovWmApp            = 0x8000
	ovWmQuit           = 0x0012
	ovWhKeyboardLL     = 13
	ovWmKeyDown        = 0x0100
	ovWmSysKeyDown     = 0x0104
	ovWdaNone          = 0
	ovWdaExclude       = 0x11
)

type ovPoint struct{ X, Y int32 }
type ovRect struct{ Left, Top, Right, Bottom int32 }
type ovMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      ovPoint
	_       uint32
}
type ovWndClassEx struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}
type ovMonitorInfo struct {
	Size    uint32
	Monitor ovRect
	Work    ovRect
	Flags   uint32
}
type ovGUID struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

func ovMustGUID(s string) ovGUID {
	b, err := hex.DecodeString(strings.ReplaceAll(s, "-", ""))
	if err != nil || len(b) != 16 {
		panic("bad guid " + s)
	}
	var g ovGUID
	g.Data1 = uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
	g.Data2 = uint16(b[4])<<8 | uint16(b[5])
	g.Data3 = uint16(b[6])<<8 | uint16(b[7])
	copy(g.Data4[:], b[8:])
	return g
}

var (
	ovIIDController2 = ovMustGUID("c979903e-d4ca-4228-92eb-47ee3fa96eab")
	ovIIDUnknown     = ovMustGUID("00000000-0000-0000-c000-000000000046")
	ovIIDEnvDone     = ovMustGUID("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d")
	ovIIDCtrlDone    = ovMustGUID("6c4819f3-c9b7-4260-8127-c9f5bde7f68c")
)

// window-thread state (only touched on that thread, except the atomics)
var (
	ovHwnd     uintptr
	ovCtrl     uintptr // ICoreWebView2Controller
	ovURL      string
	ovStarted  atomic.Bool
	ovShown    bool
	ovThrough  = true
	ovMon      = -1
	ovNoCap    bool
	ovGameHwnd uintptr // Star Citizen's window, the last time it was in front
	ovFocusAt  time.Time
	ovMonitors []ovRect
	ovSnapAt   time.Time
	ovHandlers []*ovHandler
	ovWV       *syscall.LazyDLL
	ovPid      = uint32(os.Getpid())
)

func hudAvailable() bool { return true }

// hudStart: the HUD page's address with the app's token. The window itself is made the first time the HUD is turned on.
func hudStart(url string) {
	ovURL = url
	hudChanged = func() {
		hud.Lock()
		on := hud.st.On
		hud.Unlock()
		if h := atomic.LoadUintptr(&ovHwnd); h != 0 {
			ovPostMessageW.Call(h, ovWmApp, 1, 0)
		} else if on && sharedOwned() && ovStarted.CompareAndSwap(false, true) { // (12-24) one HUD per PC: the edition started first
			go ovThread()
		}
		ovHooks()
	}
	ovHooks()
	onShared(func() { hudChanged() }) // taken over from the other edition: its HUD (if on) comes up here
	go func() {                       // monitors and whether the game runs, for the HUD app even before the window exists
		runtime.LockOSThread()
		ovSetThreadDpiAwarenessContext.Call(^uintptr(3)) // real pixels, like the HUD window's thread
		for {
			ovMonitorsNow()
			up := gameRunning()
			hud.Lock()
			hud.st.GameUp = up
			hud.Unlock()
			time.Sleep(3 * time.Second)
		}
	}()
}

var (
	ovEnumList []ovRect
	ovEnumPrim []bool
	ovEnumCB   = syscall.NewCallback(func(hm, hdc, lprc, lp uintptr) uintptr { // made once: Windows callbacks are limited
		mi := ovMonitorInfo{Size: uint32(unsafe.Sizeof(ovMonitorInfo{}))}
		ovGetMonitorInfoW.Call(hm, uintptr(unsafe.Pointer(&mi)))
		if mi.Flags&1 != 0 { // the primary monitor first
			ovEnumList, ovEnumPrim = append([]ovRect{mi.Monitor}, ovEnumList...), append([]bool{true}, ovEnumPrim...)
		} else {
			ovEnumList, ovEnumPrim = append(ovEnumList, mi.Monitor), append(ovEnumPrim, false)
		}
		return 1
	})
)

// ovMonitorsNow: only ever called from hudStart's loop goroutine
func ovMonitorsNow() {
	ovEnumList, ovEnumPrim = nil, nil
	ovEnumDisplayMonitors.Call(0, 0, ovEnumCB, 0)
	ms := make([]hudMon, len(ovEnumList))
	for i, r := range ovEnumList {
		ms[i] = hudMon{X: int(r.Left), Y: int(r.Top), W: int(r.Right - r.Left), H: int(r.Bottom - r.Top), Primary: ovEnumPrim[i]}
	}
	hud.Lock()
	hud.st.Monitors = ms
	hud.Unlock()
}

func ovPtr(u uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&u)) }
func ovVT(obj uintptr, i int) uintptr {
	vtbl := *(*uintptr)(ovPtr(obj))
	return *(*uintptr)(ovPtr(vtbl + uintptr(i)*unsafe.Sizeof(uintptr(0))))
}
func ovCall(obj uintptr, i int, args ...uintptr) uintptr {
	r, _, _ := syscall.SyscallN(ovVT(obj, i), append([]uintptr{obj}, args...)...)
	return r
}

// a WebView2 completion handler: IUnknown + Invoke(this, HRESULT, result)
type ovHandler struct{ vtbl *[4]uintptr }

func ovNewHandler(iid ovGUID, invoke func(hr, result uintptr) uintptr) *ovHandler {
	v := &[4]uintptr{
		syscall.NewCallback(func(this, riid, ppv uintptr) uintptr {
			g := *(*ovGUID)(ovPtr(riid))
			if g == iid || g == ovIIDUnknown {
				*(*uintptr)(ovPtr(ppv)) = this
				return 0
			}
			*(*uintptr)(ovPtr(ppv)) = 0
			return 0x80004002 // E_NOINTERFACE
		}),
		syscall.NewCallback(func(this uintptr) uintptr { return 1 }),
		syscall.NewCallback(func(this uintptr) uintptr { return 1 }),
		syscall.NewCallback(func(this, hr, result uintptr) uintptr { return invoke(hr, result) }),
	}
	h := &ovHandler{vtbl: v}
	ovHandlers = append(ovHandlers, h)
	return h
}

func ovErr(s string) {
	log.Printf("hud: %s", s)
	hud.Lock()
	hud.st.Error = s
	hud.Unlock()
}

// the loader is written next to the app's other data and checked against the embedded copy before it's loaded
func ovLoader() (*syscall.LazyProc, error) {
	sum := sha256.Sum256(hudLoaderDLL)
	if hex.EncodeToString(sum[:]) != hudLoaderSHA256 {
		return nil, fmt.Errorf("the built-in WebView2Loader.dll has the wrong checksum")
	}
	dir := filepath.Join(os.Getenv("LOCALAPPDATA"), "SCEtherLink", "hud")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	p := filepath.Join(dir, "WebView2Loader.dll")
	if b, err := os.ReadFile(p); err != nil || sha256.Sum256(b) != sum {
		if err := os.WriteFile(p, hudLoaderDLL, 0o644); err != nil {
			return nil, err
		}
	}
	if b, err := os.ReadFile(p); err != nil || sha256.Sum256(b) != sum {
		return nil, fmt.Errorf("WebView2Loader.dll on disk doesn't match the built-in copy")
	}
	ovWV = syscall.NewLazyDLL(p)
	proc := ovWV.NewProc("CreateCoreWebView2EnvironmentWithOptions")
	return proc, proc.Find()
}

func ovWebView() {
	create, err := ovLoader()
	if err != nil {
		ovErr("The HUD couldn't start: " + err.Error())
		return
	}
	os.Setenv("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "00000000") // transparent
	data, _ := syscall.UTF16PtrFromString(filepath.Join(os.Getenv("LOCALAPPDATA"), "SCEtherLink", "hud", "WebView2"))
	ctrlDone := ovNewHandler(ovIIDCtrlDone, func(hr, c uintptr) uintptr {
		if hr != 0 || c == 0 {
			ovErr(fmt.Sprintf("The HUD couldn't start (WebView2 controller 0x%08X).", uint32(hr)))
			return 0
		}
		ovCall(c, 1) // AddRef
		ovCtrl = c
		var c2 uintptr
		if ovCall(c, 0, uintptr(unsafe.Pointer(&ovIIDController2)), uintptr(unsafe.Pointer(&c2))) == 0 && c2 != 0 {
			ovCall(c2, 27, 0) // put_DefaultBackgroundColor: all zero = transparent
		}
		ovResize()
		ovCall(c, 4, map[bool]uintptr{true: 1, false: 0}[ovShown]) // put_IsVisible
		var wv uintptr
		ovCall(c, 25, uintptr(unsafe.Pointer(&wv))) // get_CoreWebView2
		if wv == 0 {
			ovErr("The HUD couldn't start (no WebView2).")
			return 0
		}
		var set uintptr
		if ovCall(wv, 3, uintptr(unsafe.Pointer(&set))) == 0 && set != 0 { // get_Settings
			ovCall(set, 10, 0) // put_IsStatusBarEnabled(false)
			ovCall(set, 14, 0) // put_AreDefaultContextMenusEnabled(false)
			ovCall(set, 18, 0) // put_IsZoomControlEnabled(false)
		}
		u, _ := syscall.UTF16PtrFromString(ovURL)
		ovCall(wv, 5, uintptr(unsafe.Pointer(u))) // Navigate
		hud.Lock()
		hud.st.Error = ""
		hud.Unlock()
		return 0
	})
	envDone := ovNewHandler(ovIIDEnvDone, func(hr, env uintptr) uintptr {
		if hr != 0 || env == 0 {
			ovErr(fmt.Sprintf("The HUD needs Microsoft's WebView2 Runtime (0x%08X). It comes with Windows 11 and Edge.", uint32(hr)))
			return 0
		}
		ovCall(env, 1)
		ovCall(env, 3, ovHwnd, uintptr(unsafe.Pointer(ctrlDone))) // CreateCoreWebView2Controller
		return 0
	})
	if r, _, _ := create.Call(0, uintptr(unsafe.Pointer(data)), 0, uintptr(unsafe.Pointer(envDone))); r != 0 {
		ovErr(fmt.Sprintf("The HUD couldn't start WebView2 (0x%08X).", uint32(r)))
	}
}

func ovResize() {
	if ovCtrl == 0 {
		return
	}
	var r ovRect
	ovGetClientRect.Call(ovHwnd, uintptr(unsafe.Pointer(&r)))
	ovCall(ovCtrl, 6, uintptr(unsafe.Pointer(&r))) // put_Bounds
}

func ovThread() {
	runtime.LockOSThread()
	ovSetThreadDpiAwarenessContext.Call(^uintptr(3)) // per-monitor aware (v2), this thread only
	ovCoInitializeEx.Call(0, 0x2)                    // apartment-threaded, for WebView2
	inst, _, _ := ovGetModuleHandleW.Call(0)
	cls, _ := syscall.UTF16PtrFromString("EtherLinkHUD")
	title, _ := syscall.UTF16PtrFromString("Ether Link HUD")
	cur, _, _ := ovLoadCursorW.Call(0, 32512)
	bg, _, _ := ovGetStockObject.Call(5) // hollow: nothing to paint
	wc := ovWndClassEx{WndProc: syscall.NewCallback(ovWndProc), Instance: inst, Cursor: cur, Background: bg, ClassName: cls}
	wc.Size = uint32(unsafe.Sizeof(wc))
	ovRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	// made click-through from the start (layered + transparent): it never takes a click until the player asks
	h, _, _ := ovCreateWindowExW.Call(ovWsExTopmost|ovWsExToolWindow|ovWsExNoActivate|ovWsExNoRedirBmp|ovWsExLayered|ovWsExTransparent, uintptr(unsafe.Pointer(cls)),
		uintptr(unsafe.Pointer(title)), ovWsPopup, 0, 0, 800, 600, 0, 0, inst, 0)
	if h == 0 {
		ovErr("The HUD window couldn't be made.")
		ovStarted.Store(false)
		return
	}
	atomic.StoreUintptr(&ovHwnd, h)
	hud.Lock()
	hud.st.Running = true
	hud.Unlock()
	// the window is made without the click-through styles, so set them now: ovApply only changes the mouse when it
	// differs from ovThrough, and both start as click-through (KinaImma 12-20 21:25: the HUD took every click)
	ovThrough = true
	ovMouse()
	ovApply()
	ovSetTimer.Call(h, 1, 250, 0)
	ovWebView()
	var m ovMsg
	for {
		r, _, _ := ovGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			break
		}
		ovTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		ovDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func ovWndProc(h, m, wp, lp uintptr) uintptr {
	switch uint32(m) {
	case ovWmSize:
		ovResize()
	case ovWmTimer:
		if wp == 2 {
			ovFocusRetry()
		} else {
			ovApply()
		}
	case ovWmMouseActivate: // a click on the HUD both activates it and does what it was for
		if !ovThrough {
			return ovMaActivate
		}
	case ovWmApp:
		ovApply()
	}
	r, _, _ := ovDefWindowProcW.Call(h, m, wp, lp)
	return r
}

func ovProcName(pid uint32) string {
	h, err := syscall.OpenProcess(0x1000, false, pid) // PROCESS_QUERY_LIMITED_INFORMATION
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(h)
	buf := make([]uint16, 520)
	n := uint32(len(buf))
	if r, _, _ := ovQueryFullProcessImageNameW.Call(uintptr(h), 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n))); r == 0 {
		return ""
	}
	return filepath.Base(syscall.UTF16ToString(buf[:n]))
}

// ovApply: on the window thread, every 250 ms and after every change: shown or hidden, the mouse, the monitor, capture.
func ovApply() {
	fg, _, _ := ovGetForegroundWindow.Call()
	var pid uint32
	ovGetWindowThreadProcessId.Call(fg, uintptr(unsafe.Pointer(&pid)))
	front := false
	if pid != 0 && pid != ovPid {
		front = strings.EqualFold(ovProcName(pid), "StarCitizen.exe")
		if front {
			ovGameHwnd = fg
		}
	}
	hud.Lock()
	st := hud.st
	hud.st.GameFront = front
	through := !st.Setup // always click-through, except in HUD setup (opened from Ether Link)
	show := st.On && (!st.AutoHide || !st.GameUp || front || pid == ovPid || st.Setup || !through)
	hud.st.Shown = show
	hud.Unlock()

	if st.Monitor != ovMon || len(ovMonitors) == 0 || time.Since(ovSnapAt) > 5*time.Second {
		var list []ovRect
		for _, m := range st.Monitors {
			list = append(list, ovRect{int32(m.X), int32(m.Y), int32(m.X + m.W), int32(m.Y + m.H)})
		}
		if len(list) > 0 {
			r := list[st.Monitor%len(list)]
			if st.Monitor != ovMon || len(ovMonitors) != len(list) || ovMonitors[st.Monitor%len(list)] != r {
				ovSetWindowPos.Call(ovHwnd, ovHwndTopmost, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), ovSwpNoActivate)
			}
			ovMonitors, ovMon, ovSnapAt = list, st.Monitor, time.Now()
		}
	}
	if st.NoCapture != ovNoCap {
		ovNoCap = st.NoCapture
		ovSetWindowDisplayAffinity.Call(ovHwnd, map[bool]uintptr{true: ovWdaExclude, false: ovWdaNone}[ovNoCap])
	}
	if through != ovThrough {
		ovThrough = through
		ovMouse()
	}
	if show != ovShown {
		ovShown = show
		if show {
			ovShowWindow.Call(ovHwnd, ovSwShowNoActivate)
			ovSetWindowPos.Call(ovHwnd, ovHwndTopmost, 0, 0, 0, 0, ovSwpNoMove|ovSwpNoSize|ovSwpNoActivate)
		} else {
			ovShowWindow.Call(ovHwnd, ovSwHide)
		}
		if ovCtrl != 0 {
			ovCall(ovCtrl, 4, map[bool]uintptr{true: 1, false: 0}[show]) // put_IsVisible: nothing drawn while hidden
		}
	}
}

func ovMouse() {
	ex, _, _ := ovGetWindowLongPtrW.Call(ovHwnd, ovGwlExStyle)
	ex &^= ovWsExTransparent | ovWsExLayered | ovWsExNoActivate
	if ovThrough {
		ex |= ovWsExTransparent | ovWsExLayered | ovWsExNoActivate
	}
	ovSetWindowLongPtrW.Call(ovHwnd, ovGwlExStyle, ex)
	if ex&ovWsExLayered != 0 {
		ovSetLayeredWindowAttributes.Call(ovHwnd, 0, 255, ovLwaAlpha)
	}
	ovSetWindowPos.Call(ovHwnd, ovHwndTopmost, 0, 0, 0, 0, ovSwpNoMove|ovSwpNoSize|ovSwpNoActivate|ovSwpFrameChanged)
	fg, _, _ := ovGetForegroundWindow.Call()
	if !ovThrough {
		if r, _, _ := ovSetForegroundWindow.Call(ovHwnd); r == 0 {
			ovFocusAt = time.Now()
			ovSetTimer.Call(ovHwnd, 2, 25, 0)
		}
	} else if fg == ovHwnd && ovGameHwnd != 0 {
		ovSetForegroundWindow.Call(ovGameHwnd) // give the active window back to the game
	}
}

// every 25 ms while the HUD has the mouse and isn't the active window yet: the first mouse move over it makes it work
func ovFocusRetry() {
	fg, _, _ := ovGetForegroundWindow.Call()
	if ovThrough || fg == ovHwnd || time.Since(ovFocusAt) > 5*time.Second {
		ovKillTimer.Call(ovHwnd, 2)
		return
	}
	ovSetForegroundWindow.Call(ovHwnd)
}

// ---------- hotkeys: a low-level keyboard hook, only while the player has set at least one ----------

type ovKey struct {
	act              string
	vk               uint32
	ctrl, shift, alt bool
}

var (
	ovKeys     atomic.Pointer[[]ovKey]
	ovHook     uintptr
	ovHookTID  uintptr
	ovHookCB   = syscall.NewCallback(ovKeyboard)
	ovHookOn   atomic.Bool
	ovLastKey  = map[string]time.Time{}
	ovKeyQueue = make(chan string, 8)
)

func ovDown(vk uintptr) bool { r, _, _ := ovGetAsyncKeyState.Call(vk); return r&0x8000 != 0 }

// ovKeyboard sees every key on the PC on its own thread, looks only at the keys the player set, and always passes the
// key on. It only queues the action; nothing is sent anywhere.
func ovKeyboard(code, wp, lp uintptr) uintptr {
	if int32(code) == 0 && (wp == ovWmKeyDown || wp == ovWmSysKeyDown) {
		if ks := ovKeys.Load(); ks != nil {
			vk := *(*uint32)(ovPtr(lp)) // KBDLLHOOKSTRUCT.vkCode
			for _, k := range *ks {
				if k.vk == vk && ovDown(0x11) == k.ctrl && ovDown(0x10) == k.shift && ovDown(0x12) == k.alt {
					select {
					case ovKeyQueue <- k.act:
					default:
					}
				}
			}
		}
	}
	r, _, _ := ovCallNextHookEx.Call(0, code, wp, lp)
	return r
}

// ovHooks: the keys to listen for, from the HUD's settings; the hook only exists while there are some
func ovHooks() {
	if !sharedOwned() { // the other edition runs the HUD (owner.go): its hotkeys are its own
		return
	}
	hud.Lock()
	var ks []ovKey
	for act, s := range hud.st.Hotkeys {
		parts := strings.Split(s, "+")
		vk, ok := hudVK(parts[len(parts)-1])
		if !ok {
			continue
		}
		k := ovKey{act: act, vk: vk}
		for _, m := range parts[:len(parts)-1] {
			k.ctrl, k.shift, k.alt = k.ctrl || m == "Ctrl", k.shift || m == "Shift", k.alt || m == "Alt"
		}
		ks = append(ks, k)
	}
	hud.Unlock()
	ovKeys.Store(&ks)
	if len(ks) > 0 && ovHookOn.CompareAndSwap(false, true) {
		go func() {
			runtime.LockOSThread()
			inst, _, _ := ovGetModuleHandleW.Call(0)
			h, _, _ := ovSetWindowsHookExW.Call(ovWhKeyboardLL, ovHookCB, inst, 0)
			if h == 0 {
				ovErr("The HUD's hotkeys couldn't be set up.")
				ovHookOn.Store(false)
				return
			}
			tid, _, _ := ovGetCurrentThreadId.Call()
			atomic.StoreUintptr(&ovHookTID, tid)
			atomic.StoreUintptr(&ovHook, h)
			var m ovMsg
			for {
				if r, _, _ := ovGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0); int32(r) <= 0 {
					break
				}
			}
			ovUnhookWindowsHookEx.Call(h)
			atomic.StoreUintptr(&ovHook, 0)
			ovHookOn.Store(false)
		}()
		go ovKeyActions()
	} else if len(ks) == 0 && ovHookOn.Load() {
		if tid := atomic.LoadUintptr(&ovHookTID); tid != 0 {
			ovPostThreadMessageW.Call(tid, ovWmQuit, 0, 0) // no hotkeys left: the hook goes
		}
	}
}

var ovActionsOn atomic.Bool

func ovKeyActions() {
	if !ovActionsOn.CompareAndSwap(false, true) {
		return
	}
	for act := range ovKeyQueue {
		if time.Since(ovLastKey[act]) < 350*time.Millisecond { // a held key repeats: once per press
			ovLastKey[act] = time.Now()
			continue
		}
		ovLastKey[act] = time.Now()
		if act == "sigcap" {
			go hudSigCap()
			continue
		}
		hud.Lock()
		switch act {
		case "show":
			hud.st.On = !hud.st.On
			if !hud.st.On {
				hud.st.Setup = false
			}
		}
		hud.Unlock()
		hudChanged()
	}
}
