//go:build windows

package main

// Screen capture for the signature reader: a plain GDI copy of a small strip of the screen where the Star
// Citizen window is, taken only while that window is in front. Read-only: the game process is never opened,
// hooked or injected; this is the same as taking a screenshot.

import (
	"errors"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

var (
	gdi32                        = syscall.NewLazyDLL("gdi32.dll")
	procEnumWindows              = user32.NewProc("EnumWindows")
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procIsIconic                 = user32.NewProc("IsIconic")
	procGetClientRect            = user32.NewProc("GetClientRect")
	procClientToScreen           = user32.NewProc("ClientToScreen")
	procGetDC                    = user32.NewProc("GetDC")
	procReleaseDC                = user32.NewProc("ReleaseDC")
	procSetThreadDpiAwarenessCtx = user32.NewProc("SetThreadDpiAwarenessContext")
	procSetProcessDPIAware       = user32.NewProc("SetProcessDPIAware")
	procCreateCompatibleDC       = gdi32.NewProc("CreateCompatibleDC")
	procCreateCompatibleBitmap   = gdi32.NewProc("CreateCompatibleBitmap")
	procSelectObject             = gdi32.NewProc("SelectObject")
	procBitBlt                   = gdi32.NewProc("BitBlt")
	procGetDIBits                = gdi32.NewProc("GetDIBits")
	procDeleteObject             = gdi32.NewProc("DeleteObject")
	procDeleteDC                 = gdi32.NewProc("DeleteDC")
)

type winRect struct{ Left, Top, Right, Bottom int32 }
type winPoint struct{ X, Y int32 }

type bitmapInfoHeader struct {
	Size          uint32
	Width         int32
	Height        int32
	Planes        uint16
	BitCount      uint16
	Compression   uint32
	SizeImage     uint32
	XPelsPerMeter int32
	YPelsPerMeter int32
	ClrUsed       uint32
	ClrImportant  uint32
}

func captureSupported() bool { return true }

// captureThreadInit makes the calling OS thread per-monitor DPI aware, so window rectangles and screen
// pixels are physical pixels at any Windows scaling. The caller keeps the goroutine locked to its thread.
func captureThreadInit() {
	runtime.LockOSThread()
	const perMonitorV2 = ^uintptr(3) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
	if procSetThreadDpiAwarenessCtx.Find() == nil {
		if r, _, _ := procSetThreadDpiAwarenessCtx.Call(perMonitorV2); r != 0 {
			return
		}
	}
	procSetProcessDPIAware.Call()
}

func starCitizenPIDs() map[uint32]bool {
	out := map[uint32]bool{}
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return out
	}
	defer syscall.CloseHandle(snap)
	var e syscall.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = syscall.Process32First(snap, &e); err == nil; err = syscall.Process32Next(snap, &e) {
		if strings.EqualFold(syscall.UTF16ToString(e.ExeFile[:]), "StarCitizen.exe") {
			out[e.ProcessID] = true
		}
	}
	return out
}

// window enumeration state: one callback for the program's life (Windows allows only a limited number of
// callbacks to be created), used by one thread at a time.
var (
	enumMu   sync.Mutex
	enumOnce sync.Once
	enumCB   uintptr
	enumPIDs map[uint32]bool
	enumBest uintptr
	enumArea int
	enumRect scrRect
)

func enumProc(h uintptr, _ uintptr) uintptr {
	if v, _, _ := procIsWindowVisible.Call(h); v == 0 {
		return 1
	}
	if ic, _, _ := procIsIconic.Call(h); ic != 0 {
		return 1
	}
	var pid uint32
	procGetWindowThreadProcessId.Call(h, uintptr(unsafe.Pointer(&pid)))
	if !enumPIDs[pid] {
		return 1
	}
	var cr winRect
	if ok, _, _ := procGetClientRect.Call(h, uintptr(unsafe.Pointer(&cr))); ok == 0 {
		return 1
	}
	w, hh := int(cr.Right), int(cr.Bottom)
	if w > 100 && hh > 100 && w*hh > enumArea {
		var pt winPoint
		procClientToScreen.Call(h, uintptr(unsafe.Pointer(&pt)))
		enumRect = scrRect{int(pt.X), int(pt.Y), w, hh}
		enumBest, enumArea = h, w*hh
	}
	return 1
}

// gameWindow: the largest visible client area of a StarCitizen.exe window (screen coordinates), whether it
// is the foreground window, and whether the game runs at all.
func gameWindow() (r scrRect, front, running bool) {
	pids := starCitizenPIDs()
	if len(pids) == 0 {
		return r, false, false
	}
	enumOnce.Do(func() { enumCB = syscall.NewCallback(enumProc) })
	enumMu.Lock()
	enumPIDs, enumBest, enumArea, enumRect = pids, 0, 0, scrRect{}
	procEnumWindows.Call(enumCB, 0)
	best, r := enumBest, enumRect
	enumMu.Unlock()
	if best == 0 {
		return scrRect{}, false, true
	}
	fg, _, _ := procGetForegroundWindow.Call()
	if fg == best {
		front = true
	} else if fg != 0 {
		var pid uint32
		procGetWindowThreadProcessId.Call(fg, uintptr(unsafe.Pointer(&pid)))
		front = pids[pid]
	}
	return r, front, true
}

// grabScreen copies one rectangle of the screen (physical pixels) into an RGB image.
func grabScreen(r scrRect) (*rgbImg, error) {
	if r.W <= 0 || r.H <= 0 {
		return nil, errors.New("empty area")
	}
	sdc, _, _ := procGetDC.Call(0)
	if sdc == 0 {
		return nil, errors.New("GetDC failed")
	}
	defer procReleaseDC.Call(0, sdc)
	mdc, _, _ := procCreateCompatibleDC.Call(sdc)
	if mdc == 0 {
		return nil, errors.New("CreateCompatibleDC failed")
	}
	defer procDeleteDC.Call(mdc)
	bmp, _, _ := procCreateCompatibleBitmap.Call(sdc, uintptr(r.W), uintptr(r.H))
	if bmp == 0 {
		return nil, errors.New("CreateCompatibleBitmap failed")
	}
	defer procDeleteObject.Call(bmp)
	old, _, _ := procSelectObject.Call(mdc, bmp)
	const srcCopy = 0x00CC0020
	ok, _, _ := procBitBlt.Call(mdc, 0, 0, uintptr(r.W), uintptr(r.H), sdc, uintptr(r.X), uintptr(r.Y), srcCopy)
	procSelectObject.Call(mdc, old)
	if ok == 0 {
		return nil, errors.New("BitBlt failed")
	}
	hdr := bitmapInfoHeader{Size: uint32(unsafe.Sizeof(bitmapInfoHeader{})), Width: int32(r.W), Height: -int32(r.H), Planes: 1, BitCount: 32}
	// BITMAPINFO = header + one RGBQUAD (unused for 32-bit BI_RGB)
	bi := struct {
		h   bitmapInfoHeader
		pal [4]byte
	}{h: hdr}
	buf := make([]byte, r.W*r.H*4)
	n, _, _ := procGetDIBits.Call(mdc, bmp, 0, uintptr(r.H), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&bi)), 0)
	if n == 0 {
		return nil, errors.New("GetDIBits failed")
	}
	out := &rgbImg{W: r.W, H: r.H, Pix: make([]uint8, r.W*r.H*3)}
	for i := 0; i < r.W*r.H; i++ {
		out.Pix[i*3], out.Pix[i*3+1], out.Pix[i*3+2] = buf[i*4+2], buf[i*4+1], buf[i*4]
	}
	return out, nil
}
