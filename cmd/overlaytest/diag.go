//go:build windows

// diag.go: what the overlay test writes down besides what you click (12-19, for KinaImma's test run). Everything goes to
// overlay-test.log with UTC times to the millisecond, so it lines up with Game.log and Ether Link's telemetry recording.
//
//   - the PC: Windows build, graphics cards, every monitor (size, refresh rate, scaling), desktop composition, the
//     WebView2 runtime version
//   - Star Citizen's window: borderless / windowed / not covering the monitor, and whether Windows reports a full-screen
//     Direct3D app (exclusive fullscreen can't show any overlay)
//   - where the mouse lands: the program under the cursor while the game runs (the game, or the overlay catching it)
//   - a self-check of the see-through: a few screen pixels read with the overlay shown and hidden (around the panels they
//     should match, on a panel they should differ), once on the desktop and once over the game
//   - what the overlay costs: CPU and memory of this test and its WebView2 processes, and how often the page draws
//   - marks (Ctrl+Shift+F9) and the answers and notes from the panel
package main

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

var (
	ntdll   = syscall.NewLazyDLL("ntdll.dll")
	shcore  = syscall.NewLazyDLL("shcore.dll")
	shell32 = syscall.NewLazyDLL("shell32.dll")

	pRtlGetVersion                = ntdll.NewProc("RtlGetVersion")
	pEnumDisplayDevicesW          = user32.NewProc("EnumDisplayDevicesW")
	pEnumDisplaySettingsW         = user32.NewProc("EnumDisplaySettingsW")
	pGetDpiForMonitor             = shcore.NewProc("GetDpiForMonitor")
	pDwmIsCompositionEnabled      = dwmapi.NewProc("DwmIsCompositionEnabled")
	pSHQueryUserNotificationState = shell32.NewProc("SHQueryUserNotificationState")
	pEnumWindows                  = user32.NewProc("EnumWindows")
	pIsWindowVisible              = user32.NewProc("IsWindowVisible")
	pGetWindowRect                = user32.NewProc("GetWindowRect")
	pGetCursorPos                 = user32.NewProc("GetCursorPos")
	pWindowFromPoint              = user32.NewProc("WindowFromPoint")
	pGetAncestor                  = user32.NewProc("GetAncestor")
	pGetClassNameW                = user32.NewProc("GetClassNameW")
	pMonitorFromWindow            = user32.NewProc("MonitorFromWindow")
	pGetDC                        = user32.NewProc("GetDC")
	pReleaseDC                    = user32.NewProc("ReleaseDC")
	pCreateCompatibleDC           = gdi32.NewProc("CreateCompatibleDC")
	pCreateCompatibleBitmap       = gdi32.NewProc("CreateCompatibleBitmap")
	pSelectObject                 = gdi32.NewProc("SelectObject")
	pBitBlt                       = gdi32.NewProc("BitBlt")
	pGetPixel                     = gdi32.NewProc("GetPixel")
	pDeleteDC                     = gdi32.NewProc("DeleteDC")
	pDeleteObject                 = gdi32.NewProc("DeleteObject")
	pGetProcessTimes              = kernel32.NewProc("GetProcessTimes")
	pK32GetProcessMemoryInfo      = kernel32.NewProc("K32GetProcessMemoryInfo")
	pGetSystemInfo                = kernel32.NewProc("GetSystemInfo")
	pCoTaskMemFree                = ole32.NewProc("CoTaskMemFree")
)

const (
	wsCaption   = 0x00C00000
	wsThickFrm  = 0x00040000
	wsPopupBit  = 0x80000000
	gwlStyle    = ^uintptr(15) // -16
	gaRoot      = 2
	srcCopy     = 0x00CC0020
	captureBlt  = 0x40000000
	procVMRead  = 0x0010
	monNearest  = 2
	enumCurrent = ^uintptr(0) // ENUM_CURRENT_SETTINGS (-1)
)

// ---------- the PC ----------

func u16(b []uint16) string { return strings.TrimSpace(syscall.UTF16ToString(b)) }

func logSystem() {
	var v struct {
		Size, Major, Minor, Build, Platform uint32
		CSD                                 [128]uint16
		SPMajor, SPMinor, Suite             uint16
		Product, Reserved                   byte
	}
	v.Size = uint32(unsafe.Sizeof(v))
	pRtlGetVersion.Call(uintptr(unsafe.Pointer(&v)))
	var si struct {
		Arch, _                     uint16
		PageSize                    uint32
		MinAddr, MaxAddr, ActiveCPU uintptr
		NumCPU, Type                uint32
		Gran                        uint32
		Level, Rev                  uint16
	}
	pGetSystemInfo.Call(uintptr(unsafe.Pointer(&si)))
	logf("PC: Windows %d.%d build %d, %d logical CPUs", v.Major, v.Minor, v.Build, si.NumCPU)
	numCPU = int(si.NumCPU)
	// graphics cards (one line per card, not per output)
	seen := map[string]bool{}
	for i := uintptr(0); i < 16; i++ {
		var d struct {
			Cb         uint32
			Name       [32]uint16
			String     [128]uint16
			StateFlags uint32
			ID, Key    [128]uint16
		}
		d.Cb = uint32(unsafe.Sizeof(d))
		if r, _, _ := pEnumDisplayDevicesW.Call(0, i, uintptr(unsafe.Pointer(&d)), 0); r == 0 {
			break
		}
		n := u16(d.String[:])
		if n == "" || seen[n] {
			continue
		}
		seen[n] = true
		logf("PC: graphics %q%s", n, map[bool]string{true: " (drives the main monitor)", false: ""}[d.StateFlags&4 != 0])
	}
	var comp int32
	pDwmIsCompositionEnabled.Call(uintptr(unsafe.Pointer(&comp)))
	logf("PC: desktop composition %v", comp != 0)
	logMonitors()
}

// every monitor: position, size, refresh rate, colour depth and scaling
func logMonitors() {
	n := 0
	cb := syscall.NewCallback(func(hm, hdc, lprc, lp uintptr) uintptr {
		var mi struct {
			Size    uint32
			Monitor rect
			Work    rect
			Flags   uint32
			Device  [32]uint16
		}
		mi.Size = uint32(unsafe.Sizeof(mi))
		pGetMonitorInfoW.Call(hm, uintptr(unsafe.Pointer(&mi)))
		var dm [220]byte
		*(*uint16)(unsafe.Pointer(&dm[68])) = 220 // dmSize
		dev, _ := syscall.UTF16PtrFromString(u16(mi.Device[:]))
		pEnumDisplaySettingsW.Call(uintptr(unsafe.Pointer(dev)), enumCurrent, uintptr(unsafe.Pointer(&dm[0])))
		bpp, hz := *(*uint32)(unsafe.Pointer(&dm[168])), *(*uint32)(unsafe.Pointer(&dm[184]))
		var dx, dy uint32
		pGetDpiForMonitor.Call(hm, 0, uintptr(unsafe.Pointer(&dx)), uintptr(unsafe.Pointer(&dy)))
		n++
		r := mi.Monitor
		logf("PC: monitor %d %s%s: %d,%d %dx%d, %d Hz, %d-bit, scaling %d%%", n, u16(mi.Device[:]), map[bool]string{true: " (main)", false: ""}[mi.Flags&1 != 0],
			r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top, hz, bpp, dx*100/96)
		return 1
	})
	pEnumDisplayMonitors.Call(0, 0, cb, 0)
}

// the WebView2 runtime the test runs on
func logWebViewVersion(dll *syscall.LazyDLL) {
	p := dll.NewProc("GetAvailableCoreWebView2BrowserVersionString")
	if p.Find() != nil {
		return
	}
	var s *uint16
	r, _, _ := p.Call(0, uintptr(unsafe.Pointer(&s)))
	if r != 0 || s == nil {
		logf("WebView2 runtime: not found (0x%08X)", uint32(r))
		return
	}
	n := 0
	for p := unsafe.Pointer(s); *(*uint16)(p) != 0 && n < 64; p = unsafe.Add(p, 2) {
		n++
	}
	logf("WebView2 runtime: %s", syscall.UTF16ToString(unsafe.Slice(s, n)))
	pCoTaskMemFree.Call(uintptr(unsafe.Pointer(s)))
}

// ---------- Star Citizen's window, the mouse, full-screen state ----------

var numCPU = 1

func className(h uintptr) string {
	b := make([]uint16, 128)
	pGetClassNameW.Call(h, uintptr(unsafe.Pointer(&b[0])), 128)
	return u16(b)
}

func pidOf(h uintptr) uint32 {
	var pid uint32
	pGetWindowThreadProcessId.Call(h, uintptr(unsafe.Pointer(&pid)))
	return pid
}

// the processes: Star Citizen's pid, and this test's own tree (its WebView2 processes)
func processes() (sc uint32, tree []uint32) {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0, nil
	}
	defer syscall.CloseHandle(snap)
	parent := map[uint32]uint32{}
	var e syscall.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = syscall.Process32First(snap, &e); err == nil; err = syscall.Process32Next(snap, &e) {
		parent[e.ProcessID] = e.ParentProcessID
		if strings.EqualFold(syscall.UTF16ToString(e.ExeFile[:]), "StarCitizen.exe") {
			sc = e.ProcessID
		}
	}
	for pid := range parent {
		for p, n := pid, 0; p != 0 && n < 8; p, n = parent[p], n+1 {
			if p == ourPid {
				tree = append(tree, pid)
				break
			}
		}
	}
	return sc, tree
}

// the game's biggest visible top-level window
func scWindow(scPid uint32) (uintptr, rect) {
	var best uintptr
	var br rect
	cb := syscall.NewCallback(func(h, lp uintptr) uintptr {
		if pidOf(h) != scPid {
			return 1
		}
		if v, _, _ := pIsWindowVisible.Call(h); v == 0 {
			return 1
		}
		var r rect
		pGetWindowRect.Call(h, uintptr(unsafe.Pointer(&r)))
		if best == 0 || (r.Right-r.Left)*(r.Bottom-r.Top) > (br.Right-br.Left)*(br.Bottom-br.Top) {
			best, br = h, r
		}
		return 1
	})
	pEnumWindows.Call(cb, 0)
	return best, br
}

var notifState = map[uint32]string{1: "nothing full-screen", 2: "a full-screen app is busy", 3: "a full-screen Direct3D app (exclusive fullscreen: no overlay can show over it)",
	4: "presentation mode", 5: "normal desktop", 6: "a Windows Store app", 7: "a full-screen app (Windows 11 quiet time)"}

// ---------- what the overlay costs ----------

type perfStat struct {
	n           int
	cpuSum, max float64
	memMax      float64
}

var (
	perfMu  sync.Mutex
	perfRun perfStat
	pageFPS []int
)

func procTimes(pid uint32) (cpu time.Duration, memMB float64) {
	h, err := syscall.OpenProcess(processQueryLimitedInf|procVMRead, false, pid)
	if err != nil {
		h, err = syscall.OpenProcess(processQueryLimitedInf, false, pid)
		if err != nil {
			return 0, 0
		}
	}
	defer syscall.CloseHandle(h)
	var c, e, k, u syscall.Filetime
	if r, _, _ := pGetProcessTimes.Call(uintptr(h), uintptr(unsafe.Pointer(&c)), uintptr(unsafe.Pointer(&e)), uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&u))); r != 0 {
		ft := func(f syscall.Filetime) int64 { return int64(f.HighDateTime)<<32 | int64(f.LowDateTime) }
		cpu = time.Duration((ft(k) + ft(u)) * 100)
	}
	var pmc struct {
		Cb                                                             uint32
		PageFaults                                                     uint32
		PeakWS, WS, QPPaged, QPaged, QPNP, QNP, Pagefile, PeakPagefile uintptr
	}
	pmc.Cb = uint32(unsafe.Sizeof(pmc))
	if r, _, _ := pK32GetProcessMemoryInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&pmc)), uintptr(pmc.Cb)); r != 0 {
		memMB = float64(pmc.WS) / (1 << 20)
	}
	return cpu, memMB
}

// ---------- the loop ----------

func diagLoop() {
	var (
		lastSC    uint32
		lastWin   string
		lastMouse string
		lastNotif uint32
		lastCPU   = map[uint32]time.Duration{}
		lastTick  = time.Now()
		lastPerf  time.Time
		checkedSC bool
		scFocusAt time.Time
	)
	for range time.Tick(time.Second) {
		sc, tree := processes()
		if sc != lastSC {
			if sc != 0 {
				logf("Star Citizen running (pid %d)", sc)
			} else if lastSC != 0 {
				logf("Star Citizen closed")
			}
			lastSC, lastWin, checkedSC = sc, "", false
		}
		var ns uint32
		pSHQueryUserNotificationState.Call(uintptr(unsafe.Pointer(&ns)))
		if ns != lastNotif {
			logf("Windows full-screen state: %s", notifState[ns])
			lastNotif = ns
		}
		mu.Lock()
		shown, focused := st.Shown, st.SCFocused
		mu.Unlock()
		if sc != 0 {
			if h, r := scWindow(sc); h != 0 {
				atomic.StoreUintptr(&scHwnd, h)
				style, _, _ := pGetWindowLongPtrW.Call(h, gwlStyle)
				mon, _, _ := pMonitorFromWindow.Call(h, monNearest)
				mi := monitorInfo{Size: uint32(unsafe.Sizeof(monitorInfo{}))}
				pGetMonitorInfoW.Call(mon, uintptr(unsafe.Pointer(&mi)))
				mode := "windowed (has a title bar)"
				if style&wsCaption != wsCaption {
					mode = "borderless, not covering the whole monitor"
					if r == mi.Monitor {
						mode = "borderless, covers the whole monitor"
					}
				}
				w := fmt.Sprintf("%d,%d %dx%d, %s, style 0x%08X", r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top, mode, uint32(style))
				if w != lastWin {
					logf("Star Citizen window: %s", w)
					lastWin = w
				}
			}
			// where the mouse lands while the game runs (with the mouse meant for the game)
			var p point
			pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
			hw, _, _ := pWindowFromPoint.Call(uintptr(uint32(p.X)) | uintptr(uint32(p.Y))<<32)
			root, _, _ := pGetAncestor.Call(hw, gaRoot)
			who := ""
			if pid := pidOf(root); pid == ourPid {
				who = "this overlay"
			} else {
				who = processName(pid)
				for _, t := range tree {
					if t == pid {
						who = "this overlay's WebView2 (" + who + ")"
					}
				}
			}
			m := fmt.Sprintf("%s [%s]", who, className(root))
			if who != "" && m != lastMouse {
				logf("mouse over: %s", m)
				lastMouse = m
			}
			// the self-check once over the game, 4 s after it's active with the overlay shown
			if focused && shown {
				if scFocusAt.IsZero() {
					scFocusAt = time.Now()
				} else if !checkedSC && time.Since(scFocusAt) > 4*time.Second {
					checkedSC = true
					go selfCheck("over the game")
				}
			} else {
				scFocusAt = time.Time{}
			}
		}
		// what the overlay costs, every 10 s
		if time.Since(lastPerf) >= 10*time.Second {
			now := time.Now()
			wall := now.Sub(lastTick).Seconds()
			var cpu time.Duration
			var mem float64
			pids := append([]uint32{ourPid}, tree...)
			for _, pid := range pids {
				c, m := procTimes(pid)
				if prev, ok := lastCPU[pid]; ok && c >= prev {
					cpu += c - prev
				}
				lastCPU[pid] = c
				mem += m
			}
			if !lastPerf.IsZero() && wall > 0 {
				pct := cpu.Seconds() / wall / float64(numCPU) * 100
				perfMu.Lock()
				perfRun.n++
				perfRun.cpuSum += pct
				perfRun.max = max(perfRun.max, pct)
				perfRun.memMax = max(perfRun.memMax, mem)
				fps := pageFPS
				pageFPS = nil
				perfMu.Unlock()
				f := 0
				for _, x := range fps {
					f += x
				}
				if len(fps) > 0 {
					f /= len(fps)
				}
				logf("cost: CPU %.1f%% of the PC, memory %.0f MB (%d processes), page drawing %d frames/s, overlay %s", pct, mem, len(pids), f,
					map[bool]string{true: "shown", false: "hidden"}[shown])
			}
			lastTick, lastPerf = now, now
		}
	}
}

func logRunSummary() {
	perfMu.Lock()
	p := perfRun
	perfMu.Unlock()
	if p.n > 0 {
		mu.Lock()
		ways := fmt.Sprint(st.HotkeyWays)
		mu.Unlock()
		logf("run summary: method %s, click-through method %d, CPU average %.1f%% / highest %.1f%%, memory up to %.0f MB, %d marks, hotkeys heard %s",
			st.Method, st.CTMethod, p.cpuSum/float64(p.n), p.max, p.memMax, marks, ways)
	}
}

// ---------- the see-through self-check ----------

// a few screen pixels, read through a 1x1 copy that includes layered windows (CAPTUREBLT)
func samplePixels(pts []point) []uint32 {
	scr, _, _ := pGetDC.Call(0)
	defer pReleaseDC.Call(0, scr)
	mem, _, _ := pCreateCompatibleDC.Call(scr)
	defer pDeleteDC.Call(mem)
	bmp, _, _ := pCreateCompatibleBitmap.Call(scr, 1, 1)
	old, _, _ := pSelectObject.Call(mem, bmp)
	out := make([]uint32, len(pts))
	for i, p := range pts {
		pBitBlt.Call(mem, 0, 0, 1, 1, scr, uintptr(int(p.X)), uintptr(int(p.Y)), srcCopy|captureBlt)
		c, _, _ := pGetPixel.Call(mem, 0, 0)
		out[i] = uint32(c)
	}
	pSelectObject.Call(mem, old)
	pDeleteObject.Call(bmp)
	return out
}

var checkMu sync.Mutex

// selfCheck: pixels around the panels should look the same with the overlay shown and hidden; a pixel on the test's
// control panel should not (that proves the screen copy sees the overlay at all)
func selfCheck(where string) {
	if !checkMu.TryLock() {
		return
	}
	defer checkMu.Unlock()
	mu.Lock()
	shown, i := st.Shown, st.Monitor
	mu.Unlock()
	if !shown || len(monitors) == 0 {
		logf("self-check (%s) skipped: the overlay isn't on screen", where)
		return
	}
	r := monitors[i%len(monitors)]
	var dx, dy uint32
	mon, _, _ := pMonitorFromWindow.Call(hwnd, monNearest)
	pGetDpiForMonitor.Call(mon, 0, uintptr(unsafe.Pointer(&dx)), uintptr(unsafe.Pointer(&dy)))
	s := float64(dx) / 96
	if s <= 0 {
		s = 1
	}
	w, h := r.Right-r.Left, r.Bottom-r.Top
	pts := []point{
		{r.Left + w/2, r.Top + h/2}, {r.Left + w*45/100, r.Top + h*80/100}, {r.Left + w*62/100, r.Top + h*25/100}, // around the panels
		{r.Left + int32(230*s), r.Top + int32(160*s)}, // on the control panel
	}
	a := samplePixels(pts)
	pPostMessageW.Call(hwnd, wmApp, actProbe, 0) // hide for a moment
	time.Sleep(450 * time.Millisecond)
	b := samplePixels(pts)
	time.Sleep(120 * time.Millisecond)
	b2 := samplePixels(pts)                      // still hidden: how much the game itself changes in a moment
	pPostMessageW.Call(hwnd, wmApp, actProbe, 1) // and back
	time.Sleep(450 * time.Millisecond)
	c := samplePixels(pts)
	hex := func(v uint32) string { return fmt.Sprintf("%02X%02X%02X", v&0xFF, v>>8&0xFF, v>>16&0xFF) }
	// the game keeps drawing (and moving) during the check, so "the same" means close, not equal: 12-19b's run
	// came out as NOT see-through with differences of 1–11 per channel, while the panel itself differed by ~90
	diff := func(x, y uint32) int {
		d := 0
		for sh := 0; sh < 24; sh += 8 {
			p, q := int(x>>sh&0xFF), int(y>>sh&0xFF)
			d = max(d, max(p-q, q-p))
		}
		return d
	}
	noise := 0
	for k := range pts {
		noise = max(noise, diff(b[k], b2[k]))
	}
	tol := max(24, noise*2)
	var parts []string
	same := 0
	for k := 0; k < 3; k++ {
		d := min(diff(a[k], b[k]), diff(c[k], b[k]))
		parts = append(parts, fmt.Sprintf("around %d: shown %s / hidden %s (off by %d)", k+1, hex(a[k]), hex(b[k]), d))
		if d <= tol {
			same++
		}
	}
	pd := max(diff(a[3], b[3]), diff(c[3], b[3]))
	panelSeen := pd > tol
	parts = append(parts, fmt.Sprintf("the game alone changed by up to %d, allowed %d", noise, tol))
	verdict := "see-through looks right"
	switch {
	case !panelSeen:
		verdict = "inconclusive: the screen copy doesn't see the overlay itself"
	case same < 3:
		verdict = fmt.Sprintf("NOT see-through at %d of 3 points (the overlay covers what's behind it)", 3-same)
	}
	logf("self-check (%s, method %s/%d): %s; on the panel: shown %s / hidden %s (off by %d) -> %s", where, st.Method, st.CTMethod,
		strings.Join(parts, "; "), hex(a[3]), hex(b[3]), pd, verdict)
	lock(func(x *state) { x.Check = verdict })
}

// ---------- marks ----------

var marks int

func mark() {
	marks++
	n := marks
	lock(func(x *state) { x.Marks = n })
	mu.Lock()
	fg := st.Foreground
	mu.Unlock()
	logf("MARK %d (active window: %s)", n, fg)
}
