//go:build windows

// overlaytest: a standalone test of the Interlink overlay (12-18). An always-on-top window that covers one monitor and
// hosts WebView2 with a transparent background, so only the panels float over Star Citizen.
//
// What it tries, so the real overlay can be built on what works on KinaImma's PC:
//   - four ways to make the window see-through (method A–D, switched from the control panel; each restarts the test)
//   - click-through on and off (two ways: layered + transparent, or transparent only)
//   - hotkeys: Ctrl+Shift+F10 click-through, Ctrl+Shift+F11 show / hide, Ctrl+Shift+F12 quit, Ctrl+Shift+F9 mark,
//     heard three ways (hotkeys.go), and the same controls on a tray icon (tray.go)
//   - auto-hide: hidden while Star Citizen is running but isn't the active window
//
// Nothing here touches the game: it's a separate window, it reads which window is active and whether StarCitizen.exe is
// running, and the hotkeys only listen (they look at Ctrl, Shift and F9–F12, nothing else). Everything it does is written to overlay-test.log next to the exe.
//
// Build: go run ./cmd/overlaytest/getloader (once, fetches Microsoft's WebView2Loader.dll), then
// GOOS=windows GOARCH=amd64 go build -ldflags "-H windowsgui" -o EtherLinkOverlayTest.exe ./cmd/overlaytest
package main

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

//go:embed WebView2Loader.dll
var loaderDLL []byte

//go:embed page.html
var pageHTML []byte

// Microsoft.Web.WebView2 1.0.4402.50, build/native/x64/WebView2Loader.dll
const loaderSHA256 = "aab9cedc175f7c4173a864e4d8b5708ccde7a2bd5fd07ea7365e85944e6aaff3"

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	ole32    = syscall.NewLazyDLL("ole32.dll")

	pRegisterClassExW              = user32.NewProc("RegisterClassExW")
	pCreateWindowExW               = user32.NewProc("CreateWindowExW")
	pDefWindowProcW                = user32.NewProc("DefWindowProcW")
	pGetMessageW                   = user32.NewProc("GetMessageW")
	pTranslateMessage              = user32.NewProc("TranslateMessage")
	pDispatchMessageW              = user32.NewProc("DispatchMessageW")
	pPostQuitMessage               = user32.NewProc("PostQuitMessage")
	pPostMessageW                  = user32.NewProc("PostMessageW")
	pShowWindow                    = user32.NewProc("ShowWindow")
	pSetWindowPos                  = user32.NewProc("SetWindowPos")
	pGetWindowLongPtrW             = user32.NewProc("GetWindowLongPtrW")
	pSetWindowLongPtrW             = user32.NewProc("SetWindowLongPtrW")
	pSetLayeredWindowAttributes    = user32.NewProc("SetLayeredWindowAttributes")
	pRegisterHotKey                = user32.NewProc("RegisterHotKey")
	pSetTimer                      = user32.NewProc("SetTimer")
	pKillTimer                     = user32.NewProc("KillTimer")
	pGetForegroundWindow           = user32.NewProc("GetForegroundWindow")
	pGetWindowThreadProcessId      = user32.NewProc("GetWindowThreadProcessId")
	pEnumDisplayMonitors           = user32.NewProc("EnumDisplayMonitors")
	pGetMonitorInfoW               = user32.NewProc("GetMonitorInfoW")
	pLoadCursorW                   = user32.NewProc("LoadCursorW")
	pGetClientRect                 = user32.NewProc("GetClientRect")
	pSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	pDestroyWindow                 = user32.NewProc("DestroyWindow")
	pGetModuleHandleW              = kernel32.NewProc("GetModuleHandleW")
	pQueryFullProcessImageNameW    = kernel32.NewProc("QueryFullProcessImageNameW")
	pDwmEnableBlurBehindWindow     = dwmapi.NewProc("DwmEnableBlurBehindWindow")
	pDwmExtendFrameIntoClientArea  = dwmapi.NewProc("DwmExtendFrameIntoClientArea")
	pCreateRectRgn                 = gdi32.NewProc("CreateRectRgn")
	pCreateSolidBrush              = gdi32.NewProc("CreateSolidBrush")
	pGetStockObject                = gdi32.NewProc("GetStockObject")
	pCoInitializeEx                = ole32.NewProc("CoInitializeEx")
)

const (
	wsPopup                = 0x80000000
	wsExTopmost            = 0x00000008
	wsExTransparent        = 0x00000020
	wsExToolWindow         = 0x00000080
	wsExLayered            = 0x00080000
	wsExNoRedirectionBmp   = 0x00200000
	wsExNoActivate         = 0x08000000
	gwlExStyle             = ^uintptr(19) // -20
	swHide                 = 0
	swShowNoActivate       = 4
	swpNoActivate          = 0x0010
	swpFrameChanged        = 0x0020
	swpNoMove              = 0x0002
	swpNoSize              = 0x0001
	hwndTopmost            = ^uintptr(0) // -1
	lwaColorKey            = 0x1
	lwaAlpha               = 0x2
	wmDestroy              = 0x0002
	wmSize                 = 0x0005
	wmTimer                = 0x0113
	wmHotkey               = 0x0312
	wmMouseActivate        = 0x0021
	maActivate             = 1
	wmApp                  = 0x8000
	modControl             = 0x2
	modShift               = 0x4
	modNoRepeat            = 0x4000
	vkF9                   = 0x78
	vkF10                  = 0x79
	vkF11                  = 0x7A
	vkF12                  = 0x7B
	colorKey               = 0x00FF00FF // magenta (COLORREF is 0x00BBGGRR)
	processQueryLimitedInf = 0x1000
)

type point struct{ X, Y int32 }
type rect struct{ Left, Top, Right, Bottom int32 }
type msg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
	_       uint32
}
type wndClassEx struct {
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
type monitorInfo struct {
	Size    uint32
	Monitor rect
	Work    rect
	Flags   uint32
}
type guid struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

func mustGUID(s string) guid {
	b, err := hex.DecodeString(strings.ReplaceAll(s, "-", ""))
	if err != nil || len(b) != 16 {
		panic("bad guid " + s)
	}
	var g guid
	g.Data1 = uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
	g.Data2 = uint16(b[4])<<8 | uint16(b[5])
	g.Data3 = uint16(b[6])<<8 | uint16(b[7])
	copy(g.Data4[:], b[8:])
	return g
}

var (
	iidController2 = mustGUID("c979903e-d4ca-4228-92eb-47ee3fa96eab")
	iidUnknown     = mustGUID("00000000-0000-0000-c000-000000000046")
	iidEnvDone     = mustGUID("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d") // ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
	iidCtrlDone    = mustGUID("6c4819f3-c9b7-4260-8127-c9f5bde7f68c") // ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
)

// ---------- state (read by the page through /api/state) ----------

type state struct {
	Method       string         `json:"method"`       // a | b | c | d: how the window is made see-through
	CTMethod     int            `json:"ctMethod"`     // 1: layered + transparent, 2: transparent only
	ClickThrough bool           `json:"clickThrough"` // mouse goes to the game
	AutoHide     bool           `json:"autoHide"`
	Hidden       bool           `json:"hidden"`     // hidden by Ctrl+Shift+F11
	Shown        bool           `json:"shown"`      // on screen right now
	SCRunning    bool           `json:"scRunning"`  // StarCitizen.exe is running
	SCFocused    bool           `json:"scFocused"`  // StarCitizen.exe is the active window
	Foreground   string         `json:"foreground"` // the active window's program
	Monitor      int            `json:"monitor"`
	Monitors     int            `json:"monitors"`
	Hotkeys      []string       `json:"hotkeys"`    // the ones that couldn't be registered
	HotkeyWays   map[string]int `json:"hotkeyWays"` // presses heard, by way of hearing them
	NoCapture    bool           `json:"noCapture"`
	Activate     bool           `json:"activate"` // with the mouse on the overlay, it becomes the active window (19d)  // hidden from screen recording
	WebView      string         `json:"webview"`  // WebView2 setup result
	Log          string         `json:"log"`
	Check        string         `json:"check"` // the last see-through self-check
	Marks        int            `json:"marks"` // marks made with Ctrl+Shift+F9
	probing      bool           // the self-check has it hidden for a moment
}

var (
	mu       sync.Mutex
	st       = state{Method: "a", CTMethod: 1, ClickThrough: true, AutoHide: true, Activate: true}
	hwnd     uintptr
	ctrl     uintptr // ICoreWebView2Controller
	pageURL  string
	ourPid   = uint32(os.Getpid())
	monitors []rect
	logPath  string
)

func lock(f func(s *state)) { mu.Lock(); f(&st); mu.Unlock() }

func logf(format string, a ...any) { log.Printf(format, a...) }

// ---------- COM helpers ----------

// ptr: a COM pointer the system handed us as a uintptr (memory Go doesn't manage)
func ptr(u uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&u)) }

func vt(obj uintptr, i int) uintptr { // the i-th method of a COM object
	vtbl := *(*uintptr)(ptr(obj))
	return *(*uintptr)(ptr(vtbl + uintptr(i)*unsafe.Sizeof(uintptr(0))))
}
func call(obj uintptr, i int, args ...uintptr) uintptr {
	r, _, _ := syscall.SyscallN(vt(obj, i), append([]uintptr{obj}, args...)...)
	return r
}

// a completion handler: IUnknown + Invoke(this, HRESULT, result)
type handler struct{ vtbl *[4]uintptr }

var handlers []*handler // kept alive

var wvDLL *syscall.LazyDLL

func newHandler(iid guid, invoke func(hr, result uintptr) uintptr) *handler {
	v := &[4]uintptr{
		syscall.NewCallback(func(this, riid, ppv uintptr) uintptr { // QueryInterface: only IUnknown and the handler itself
			g := *(*guid)(ptr(riid))
			if g == iid || g == iidUnknown {
				*(*uintptr)(ptr(ppv)) = this
				return 0
			}
			*(*uintptr)(ptr(ppv)) = 0
			return 0x80004002 // E_NOINTERFACE
		}),
		syscall.NewCallback(func(this uintptr) uintptr { return 1 }),
		syscall.NewCallback(func(this uintptr) uintptr { return 1 }),
		syscall.NewCallback(func(this, hr, result uintptr) uintptr { return invoke(hr, result) }),
	}
	h := &handler{vtbl: v}
	handlers = append(handlers, h)
	return h
}

// ---------- WebView2 ----------

func loadLoader() (*syscall.LazyProc, error) {
	sum := sha256.Sum256(loaderDLL)
	if hex.EncodeToString(sum[:]) != loaderSHA256 {
		return nil, fmt.Errorf("embedded WebView2Loader.dll has the wrong checksum")
	}
	dir := filepath.Join(os.Getenv("LOCALAPPDATA"), "EtherLinkOverlayTest")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	p := filepath.Join(dir, "WebView2Loader.dll")
	if b, err := os.ReadFile(p); err != nil || sha256.Sum256(b) != sum { // missing or changed: write our copy
		if err := os.WriteFile(p, loaderDLL, 0o644); err != nil {
			return nil, err
		}
	}
	if b, err := os.ReadFile(p); err != nil || sha256.Sum256(b) != sum {
		return nil, fmt.Errorf("WebView2Loader.dll on disk doesn't match the embedded copy")
	}
	wvDLL = syscall.NewLazyDLL(p)
	return wvDLL.NewProc("CreateCoreWebView2EnvironmentWithOptions"), nil
}

func startWebView() {
	create, err := loadLoader()
	if err != nil {
		setWV("Loader: " + err.Error())
		return
	}
	if err := create.Find(); err != nil {
		setWV("Loader: " + err.Error())
		return
	}
	logWebViewVersion(wvDLL)
	if st.Method == "d" {
		os.Setenv("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FFFF00FF") // AARRGGBB: opaque magenta, the color key
	} else {
		os.Setenv("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "00000000") // AARRGGBB: transparent
	}
	data, _ := syscall.UTF16PtrFromString(filepath.Join(os.Getenv("LOCALAPPDATA"), "EtherLinkOverlayTest", "WebView2"))
	ctrlDone := newHandler(iidCtrlDone, func(hr, c uintptr) uintptr {
		if hr != 0 || c == 0 {
			setWV(fmt.Sprintf("Creating the WebView2 controller failed (0x%08X)", uint32(hr)))
			return 0
		}
		call(c, 1) // AddRef: keep it
		ctrl = c
		var c2 uintptr
		if call(c, 0, uintptr(unsafe.Pointer(&iidController2)), uintptr(unsafe.Pointer(&c2))) == 0 && c2 != 0 {
			bg := uintptr(0) // COREWEBVIEW2_COLOR {A,R,G,B} by value: all zero = transparent
			if st.Method == "d" {
				bg = 0xFF | 0xFF<<8 | 0x00<<16 | 0xFF<<24 // opaque magenta
			}
			hr2 := call(c2, 27, bg) // put_DefaultBackgroundColor
			logf("put_DefaultBackgroundColor: 0x%08X", uint32(hr2))
		} else {
			logf("ICoreWebView2Controller2 not available")
		}
		resize()
		var wv uintptr
		call(c, 25, uintptr(unsafe.Pointer(&wv))) // get_CoreWebView2
		if wv == 0 {
			setWV("No CoreWebView2")
			return 0
		}
		var set uintptr
		if call(wv, 3, uintptr(unsafe.Pointer(&set))) == 0 && set != 0 { // get_Settings
			call(set, 10, 0) // put_IsStatusBarEnabled(false)
			call(set, 14, 0) // put_AreDefaultContextMenusEnabled(false)
			call(set, 18, 0) // put_IsZoomControlEnabled(false)
		}
		u, _ := syscall.UTF16PtrFromString(pageURL)
		hr3 := call(wv, 5, uintptr(unsafe.Pointer(u))) // Navigate
		setWV(fmt.Sprintf("WebView2 ready (Navigate 0x%08X)", uint32(hr3)))
		go func() { time.Sleep(6 * time.Second); selfCheck("at start") }()
		return 0
	})
	envDone := newHandler(iidEnvDone, func(hr, env uintptr) uintptr {
		if hr != 0 || env == 0 {
			setWV(fmt.Sprintf("Creating the WebView2 environment failed (0x%08X). Is the WebView2 Runtime installed?", uint32(hr)))
			return 0
		}
		call(env, 1)                                               // AddRef
		r := call(env, 3, hwnd, uintptr(unsafe.Pointer(ctrlDone))) // CreateCoreWebView2Controller
		logf("CreateCoreWebView2Controller: 0x%08X", uint32(r))
		return 0
	})
	r, _, _ := create.Call(0, uintptr(unsafe.Pointer(data)), 0, uintptr(unsafe.Pointer(envDone)))
	logf("CreateCoreWebView2EnvironmentWithOptions: 0x%08X", uint32(r))
	if r != 0 {
		setWV(fmt.Sprintf("Starting WebView2 failed (0x%08X)", uint32(r)))
	}
}

func setWV(s string) { logf("%s", s); lock(func(x *state) { x.WebView = s }) }

func resize() {
	if ctrl == 0 {
		return
	}
	var r rect
	pGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
	call(ctrl, 6, uintptr(unsafe.Pointer(&r))) // put_Bounds (a RECT is passed by pointer on x64)
}

// ---------- the window ----------

func exStyle() uintptr { r, _, _ := pGetWindowLongPtrW.Call(hwnd, gwlExStyle); return r }

func applyClickThrough() {
	ex := exStyle()
	mu.Lock()
	on, m, meth, activate := st.ClickThrough, st.CTMethod, st.Method, st.Activate
	mu.Unlock()
	// 12-19c: with the mouse on the overlay, clicks worked but dragging, the slider and typing didn't, while the window
	// could never become the active one (WS_EX_NOACTIVATE). So now it can, while the mouse is on the overlay.
	ex |= wsExNoActivate
	if !on && activate {
		ex &^= wsExNoActivate
	}
	ex &^= wsExTransparent
	if meth != "d" {
		ex &^= wsExLayered
	}
	if on {
		ex |= wsExTransparent
		if m == 1 {
			ex |= wsExLayered
		}
	}
	pSetWindowLongPtrW.Call(hwnd, gwlExStyle, ex)
	if ex&wsExLayered != 0 {
		if meth == "d" {
			pSetLayeredWindowAttributes.Call(hwnd, colorKey, 255, lwaColorKey|lwaAlpha)
		} else {
			pSetLayeredWindowAttributes.Call(hwnd, 0, 255, lwaAlpha)
		}
	}
	pSetWindowPos.Call(hwnd, hwndTopmost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate|swpFrameChanged)
	logf("click-through %v (method %d), ex style 0x%08X", on, m, uint32(ex))
	fg, _, _ := pGetForegroundWindow.Call()
	switch {
	case !on && activate:
		// Windows lets a program take the active window when its own window got the last mouse or key input. After a
		// keyboard-hook hotkey the game got it, so the first try is refused (19d, 19e; SwitchToThisWindow too). But once
		// the mouse moves over the overlay, that input is ours (19e: the one success came right after a click on the
		// page). So 19f keeps trying every 25 ms for 5 s, and the first mouse move should do it, before any click.
		r, _, _ := pSetForegroundWindow.Call(hwnd)
		if r != 0 {
			logf("asked to become the active window: done at once")
		} else {
			focusFrom, focusTries = time.Now(), 0
			pSetTimer.Call(hwnd, 2, 25, 0)
			logf("asked to become the active window: not yet, trying again as the mouse moves")
		}
	case on && fg == hwnd:
		if sc := atomic.LoadUintptr(&scHwnd); sc != 0 {
			r, _, _ := pSetForegroundWindow.Call(sc)
			logf("gave the active window back to Star Citizen: %s", map[bool]string{true: "done", false: "Windows said no"}[r != 0])
		}
	}
}

func placeOnMonitor() {
	mu.Lock()
	i := st.Monitor
	mu.Unlock()
	if len(monitors) == 0 {
		return
	}
	r := monitors[i%len(monitors)]
	pSetWindowPos.Call(hwnd, hwndTopmost, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), swpNoActivate)
	logf("monitor %d: %d,%d %dx%d", i%len(monitors)+1, r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top)
}

func findMonitors() {
	monitors = nil
	cb := syscall.NewCallback(func(hm, hdc, lprc, lp uintptr) uintptr {
		mi := monitorInfo{Size: uint32(unsafe.Sizeof(monitorInfo{}))}
		pGetMonitorInfoW.Call(hm, uintptr(unsafe.Pointer(&mi)))
		if mi.Flags&1 != 0 { // the primary monitor first
			monitors = append([]rect{mi.Monitor}, monitors...)
		} else {
			monitors = append(monitors, mi.Monitor)
		}
		return 1
	})
	pEnumDisplayMonitors.Call(0, 0, cb, 0)
	lock(func(x *state) { x.Monitors = len(monitors) })
}

// ---------- auto-hide: which program is active, and is Star Citizen running ----------

func processName(pid uint32) string {
	h, err := syscall.OpenProcess(processQueryLimitedInf, false, pid)
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(h)
	buf := make([]uint16, 520)
	n := uint32(len(buf))
	if r, _, _ := pQueryFullProcessImageNameW.Call(uintptr(h), 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n))); r == 0 {
		return ""
	}
	return filepath.Base(syscall.UTF16ToString(buf[:n]))
}

func scRunning() bool {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(snap)
	var e syscall.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = syscall.Process32First(snap, &e); err == nil; err = syscall.Process32Next(snap, &e) {
		if strings.EqualFold(syscall.UTF16ToString(e.ExeFile[:]), "StarCitizen.exe") {
			return true
		}
	}
	return false
}

var lastSnap time.Time

func autoHideTick() {
	fg, _, _ := pGetForegroundWindow.Call()
	var pid uint32
	pGetWindowThreadProcessId.Call(fg, uintptr(unsafe.Pointer(&pid)))
	name := ""
	if pid == ourPid {
		name = "this test"
	} else if pid != 0 {
		name = processName(pid)
	}
	mu.Lock()
	if time.Since(lastSnap) > 2*time.Second {
		mu.Unlock()
		run := scRunning()
		mu.Lock()
		st.SCRunning, lastSnap = run, time.Now()
	}
	if name != st.Foreground {
		logf("active window: %s", map[bool]string{true: "—", false: name}[name == ""])
	}
	st.Foreground = name
	st.SCFocused = strings.EqualFold(name, "StarCitizen.exe")
	show := !st.Hidden && (!st.AutoHide || !st.SCRunning || st.SCFocused || pid == ourPid)
	changed := show != st.Shown && !st.probing
	if !st.probing {
		st.Shown = show
	}
	mu.Unlock()
	if changed {
		setShown(show)
	}
}

func setShown(show bool) {
	if show {
		pShowWindow.Call(hwnd, swShowNoActivate)
		pSetWindowPos.Call(hwnd, hwndTopmost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate)
	} else {
		pShowWindow.Call(hwnd, swHide)
	}
	if ctrl != 0 {
		b := uintptr(0)
		if show {
			b = 1
		}
		call(ctrl, 4, b) // put_IsVisible: nothing is drawn while hidden
	}
	logf("overlay %s", map[bool]string{true: "shown", false: "hidden"}[show])
}

// actions from the page and the hotkeys arrive on the window's thread
const (
	actClickThrough = iota + 1
	actHide
	actQuit
	actAutoHide
	actMonitor
	actCTMethod
	actProbe // the self-check: 0 hides for a moment, 1 puts it back as it should be
	actMark
	actCheck
)

func wndProc(h, m, wp, lp uintptr) uintptr {
	switch uint32(m) {
	case wmSize:
		resize()
	case wmTimer:
		if wp == 2 {
			focusRetry()
		} else {
			autoHideTick()
		}
	case wmMouseActivate: // a click on the overlay both activates it and does what it was for
		mu.Lock()
		ct := st.ClickThrough
		mu.Unlock()
		if !ct {
			return maActivate
		}
	case wmHotkey:
		hotkeyHeard(wp, fromRegister)
	case wmHotkeyFrom:
		hotkeyHeard(wp, lp)
	case wmTray:
		if e := lp & 0xFFFF; e == wmLButtonUp || e == wmRButtonUp {
			trayMenu()
		}
	case wmApp:
		act(int(wp), lp)
	case wmDestroy:
		pPostQuitMessage.Call(0)
	}
	r, _, _ := pDefWindowProcW.Call(h, m, wp, lp)
	return r
}

func act(a int, arg uintptr) {
	switch a {
	case actClickThrough:
		lock(func(x *state) { x.ClickThrough = !x.ClickThrough })
		applyClickThrough()
	case actCTMethod:
		lock(func(x *state) { x.CTMethod = int(arg) })
		applyClickThrough()
	case actHide:
		lock(func(x *state) { x.Hidden = !x.Hidden })
		autoHideTick()
	case actAutoHide:
		lock(func(x *state) { x.AutoHide = !x.AutoHide })
		autoHideTick()
	case actMonitor:
		lock(func(x *state) {
			if x.Monitors > 0 {
				x.Monitor = (x.Monitor + 1) % x.Monitors
			}
		})
		placeOnMonitor()
	case actProbe:
		if arg == 0 {
			lock(func(x *state) { x.Shown, x.probing = false, true })
			setShown(false)
		} else {
			lock(func(x *state) { x.probing = false })
			autoHideTick()
		}
	case actMark:
		mark()
	case actCheck:
		go selfCheck("asked for")
	case actQuit:
		logf("quit")
		logRunSummary()
		stopHotkeyListeners()
		trayRemove()
		pDestroyWindow.Call(hwnd)
	}
}

// ---------- the page's API (127.0.0.1 only) ----------

func serve() (string, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(pageHTML)
	})
	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		s := st
		mu.Unlock()
		s.Log = logPath
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(s)
	})
	mux.HandleFunc("/api/act", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", 405)
			return
		}
		q := r.URL.Query()
		switch q.Get("do") {
		case "clickthrough":
			pPostMessageW.Call(hwnd, wmApp, actClickThrough, 0)
		case "ctmethod":
			n, _ := strconv.Atoi(q.Get("n"))
			if n == 1 || n == 2 {
				pPostMessageW.Call(hwnd, wmApp, actCTMethod, uintptr(n))
			}
		case "hide":
			pPostMessageW.Call(hwnd, wmApp, actHide, 0)
		case "autohide":
			pPostMessageW.Call(hwnd, wmApp, actAutoHide, 0)
		case "monitor":
			pPostMessageW.Call(hwnd, wmApp, actMonitor, 0)
		case "quit":
			pPostMessageW.Call(hwnd, wmApp, actQuit, 0)
		case "mark":
			pPostMessageW.Call(hwnd, wmApp, actMark, 0)
		case "check":
			pPostMessageW.Call(hwnd, wmApp, actCheck, 0)
		case "note": // an answer or a note from the panel, written to the log as it is
			t := strings.Join(strings.Fields(q.Get("t")), " ")
			if len(t) > 600 {
				t = t[:600]
			}
			if t != "" {
				mu.Lock()
				m, ctm := st.Method, st.CTMethod
				mu.Unlock()
				logf("NOTE [method %s/%d] %s", strings.ToUpper(m), ctm, t)
			}
		case "fps": // how often the page drew in the last second (the page sends it every few seconds)
			if n, err := strconv.Atoi(q.Get("n")); err == nil && n >= 0 && n < 1000 {
				perfMu.Lock()
				pageFPS = append(pageFPS, n)
				perfMu.Unlock()
			}
		case "method": // restart with another see-through method
			m := q.Get("m")
			if m != "a" && m != "b" && m != "c" && m != "d" {
				http.Error(w, "bad method", 400)
				return
			}
			if err := restartWith(m); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		default:
			http.Error(w, "unknown action", 400)
			return
		}
		w.WriteHeader(204)
	})
	go http.Serve(ln, mux)
	return "http://" + ln.Addr().String() + "/", nil
}

var (
	focusFrom  time.Time
	focusTries int
)

// focusRetry: on the window's thread, every 25 ms while the mouse is on the overlay and it isn't the active window yet
func focusRetry() {
	mu.Lock()
	ct := st.ClickThrough
	mu.Unlock()
	fg, _, _ := pGetForegroundWindow.Call()
	focusTries++
	switch {
	case ct:
		pKillTimer.Call(hwnd, 2)
	case fg == hwnd:
		pKillTimer.Call(hwnd, 2)
		logf("became the active window %d ms after the hotkey (by a click or Windows, try %d)", time.Since(focusFrom).Milliseconds(), focusTries)
	case time.Since(focusFrom) > 5*time.Second:
		pKillTimer.Call(hwnd, 2)
		logf("still not the active window after 5 s (%d tries); a click on a panel will do it", focusTries)
	default:
		if r, _, _ := pSetForegroundWindow.Call(hwnd); r != 0 {
			pKillTimer.Call(hwnd, 2)
			var p point
			pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
			logf("became the active window %d ms after the hotkey (try %d, mouse at %d,%d)", time.Since(focusFrom).Milliseconds(), focusTries, p.X, p.Y)
		}
	}
}

// restartWith starts the test again with another see-through method (the window's style can't change after it's made)
func restartWith(m string) error {
	exe, _ := os.Executable()
	mu.Lock()
	args := []string{"--method=" + m, "--monitor=" + strconv.Itoa(st.Monitor), "--ct=" + strconv.Itoa(st.CTMethod)}
	mu.Unlock()
	logf("restarting with method %s", m)
	if err := exec.Command(exe, args...).Start(); err != nil {
		return err
	}
	pPostMessageW.Call(hwnd, wmApp, actQuit, 0)
	return nil
}

// ---------- main ----------

func main() {
	runtime.LockOSThread()
	exe, _ := os.Executable()
	logPath = filepath.Join(filepath.Dir(exe), "overlay-test.log")
	if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
		log.SetOutput(f)
	}
	log.SetFlags(log.Ldate | log.Ltime | log.Lmicroseconds | log.LUTC) // UTC, like Game.log
	for _, a := range os.Args[1:] {
		if v, ok := strings.CutPrefix(a, "--method="); ok && strings.Contains("abcd", v) && len(v) == 1 {
			st.Method = v
		}
		if v, ok := strings.CutPrefix(a, "--monitor="); ok {
			st.Monitor, _ = strconv.Atoi(v)
		}
		if v, ok := strings.CutPrefix(a, "--ct="); ok && (v == "1" || v == "2") {
			st.CTMethod, _ = strconv.Atoi(v)
		}
	}
	logf("---- start: overlay test 2026-12-19f, method %s, click-through method %d, %s (times in this log are UTC)", st.Method, st.CTMethod, runtime.Version())
	if os.Getenv("OVERLAYTEST_RELAUNCHED") != "" {
		time.Sleep(700 * time.Millisecond) // the previous one is closing (hotkeys, WebView2 profile)
	}
	os.Setenv("OVERLAYTEST_RELAUNCHED", "1")

	pSetProcessDpiAwarenessContext.Call(^uintptr(3)) // per-monitor aware (v2)
	pCoInitializeEx.Call(0, 0x2)                     // apartment-threaded, for WebView2
	if os.Getenv("OVERLAYTEST_SYSLOGGED") == "" {    // the PC once per session, not on every method restart
		logSystem()
	} else {
		logMonitors()
	}
	os.Setenv("OVERLAYTEST_SYSLOGGED", "1")

	var err error
	if pageURL, err = serve(); err != nil {
		logf("page server: %v", err)
		return
	}
	inst, _, _ := pGetModuleHandleW.Call(0)
	cls, _ := syscall.UTF16PtrFromString("EtherLinkOverlayTest")
	title, _ := syscall.UTF16PtrFromString("Ether Link overlay test")
	cur, _, _ := pLoadCursorW.Call(0, 32512)
	bg, _, _ := pGetStockObject.Call(5) // A: hollow, there's no surface to paint anyway
	if st.Method == "b" || st.Method == "c" {
		bg, _, _ = pGetStockObject.Call(4) // black has alpha 0, so DWM shows what's behind it
	} else if st.Method == "d" {
		bg, _, _ = pCreateSolidBrush.Call(colorKey)
	}
	wc := wndClassEx{WndProc: syscall.NewCallback(wndProc), Instance: inst, Cursor: cur, Background: bg, ClassName: cls}
	wc.Size = uint32(unsafe.Sizeof(wc))
	pRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	ex := uintptr(wsExTopmost | wsExToolWindow | wsExNoActivate)
	switch st.Method {
	case "a":
		ex |= wsExNoRedirectionBmp
	case "d":
		ex |= wsExLayered
	}
	hwnd, _, _ = pCreateWindowExW.Call(ex, uintptr(unsafe.Pointer(cls)), uintptr(unsafe.Pointer(title)), wsPopup, 0, 0, 800, 600, 0, 0, inst, 0)
	if hwnd == 0 {
		logf("CreateWindowEx failed")
		return
	}
	switch st.Method {
	case "b": // blur-behind with an empty region: the window's alpha channel is used, nothing is blurred
		rgn, _, _ := pCreateRectRgn.Call(0, 0, ^uintptr(0), ^uintptr(0))
		bb := struct {
			Flags      uint32
			Enable     int32
			Rgn        uintptr
			Transition int32
		}{Flags: 0x1 | 0x2, Enable: 1, Rgn: rgn}
		r, _, _ := pDwmEnableBlurBehindWindow.Call(hwnd, uintptr(unsafe.Pointer(&bb)))
		logf("DwmEnableBlurBehindWindow: 0x%08X", uint32(r))
	case "c": // the frame extended over the whole window ("sheet of glass")
		m := [4]int32{-1, -1, -1, -1}
		r, _, _ := pDwmExtendFrameIntoClientArea.Call(hwnd, uintptr(unsafe.Pointer(&m)))
		logf("DwmExtendFrameIntoClientArea: 0x%08X", uint32(r))
	case "d":
		pSetLayeredWindowAttributes.Call(hwnd, colorKey, 255, lwaColorKey|lwaAlpha)
	}
	findMonitors()
	placeOnMonitor()
	applyClickThrough()

	keys := []struct {
		id   uintptr
		vk   uintptr
		name string
	}{{1, vkF10, "Ctrl+Shift+F10"}, {2, vkF11, "Ctrl+Shift+F11"}, {3, vkF12, "Ctrl+Shift+F12"}, {4, vkF9, "Ctrl+Shift+F9"}}
	for _, k := range keys {
		if r, _, _ := pRegisterHotKey.Call(hwnd, k.id, modControl|modShift|modNoRepeat, k.vk); r == 0 {
			logf("hotkey %s is taken by another program", k.name)
			lock(func(x *state) { x.Hotkeys = append(x.Hotkeys, k.name) })
		}
	}
	startHotkeyListeners()
	trayAdd()
	pSetTimer.Call(hwnd, 1, 250, 0)
	autoHideTick()
	go diagLoop()
	startWebView()

	var m msg
	for {
		r, _, _ := pGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			break
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	if ctrl != 0 {
		call(ctrl, 24) // Close
	}
	logf("---- end")
}
