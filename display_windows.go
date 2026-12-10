package main

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	windowDPIChanged = 0x02E0 // WM_DPICHANGED
	windowNCDestroy  = 0x0082 // WM_NCDESTROY
	displaySubclass  = 1
)

var (
	displayAPI           = windows.NewLazySystemDLL("user32.dll")
	commonControls       = windows.NewLazySystemDLL("comctl32.dll")
	getCursorPosition    = displayAPI.NewProc("GetCursorPos")
	monitorFromRect      = displayAPI.NewProc("MonitorFromRect")
	getMonitorInfo       = displayAPI.NewProc("GetMonitorInfoW")
	setWindowPosition    = displayAPI.NewProc("SetWindowPos")
	isZoomed             = displayAPI.NewProc("IsZoomed")
	setWindowSubclass    = commonControls.NewProc("SetWindowSubclass")
	removeWindowSubclass = commonControls.NewProc("RemoveWindowSubclass")
	defaultSubclassProc  = commonControls.NewProc("DefSubclassProc")
	dpiCallback          uintptr
)

func followMonitorDPI(hwnd uintptr) {
	dpiCallback = windows.NewCallback(displayWindowProc)
	setWindowSubclass.Call(hwnd, dpiCallback, displaySubclass, 0)
}

func enableDisplayScaling() {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 is the pseudo-handle -4.
	perMonitorV2 := ^uintptr(3)
	process := displayAPI.NewProc("SetProcessDpiAwarenessContext")
	if process.Find() == nil {
		if applied, _, _ := process.Call(perMonitorV2); applied != 0 {
			return
		}
	}
	thread := displayAPI.NewProc("SetThreadDpiAwarenessContext")
	if thread.Find() == nil {
		if previous, _, _ := thread.Call(perMonitorV2); previous != 0 {
			return
		}
	}
	displayAPI.NewProc("SetProcessDPIAware").Call()
}

func cursorWorkArea() windowRect {
	var cursor struct{ x, y int32 }
	if ok, _, _ := getCursorPosition.Call(uintptr(unsafe.Pointer(&cursor))); ok == 0 {
		return windowRect{}
	}
	return monitorWorkArea(windowRect{cursor.x, cursor.y, cursor.x + 1, cursor.y + 1})
}

func monitorWorkArea(bounds windowRect) windowRect {
	const nearest = 2 // MONITOR_DEFAULTTONEAREST
	monitor, _, _ := monitorFromRect.Call(uintptr(unsafe.Pointer(&bounds)), nearest)
	var info struct {
		size    uint32
		monitor windowRect
		work    windowRect
		flags   uint32
	}
	info.size = uint32(unsafe.Sizeof(info))
	if ok, _, _ := getMonitorInfo.Call(monitor, uintptr(unsafe.Pointer(&info))); ok == 0 {
		return windowRect{}
	}
	return info.work
}

func positionWindow(hwnd uintptr, rect windowRect) {
	if rect.width() <= 0 || rect.height() <= 0 {
		return
	}
	const flags = 0x0014 // SWP_NOZORDER | SWP_NOACTIVATE
	setWindowPosition.Call(hwnd, 0, uintptr(rect.left), uintptr(rect.top),
		uintptr(rect.width()), uintptr(rect.height()), flags)
}

func displayWindowProc(hwnd, message, wParam uintptr, rect *windowRect, id, _ uintptr) uintptr {
	switch message {
	case windowDPIChanged:
		if rect == nil {
			break
		}
		bounds := *rect
		work := monitorWorkArea(bounds)
		maximized, _, _ := isZoomed.Call(hwnd)
		if maximized == 0 && work.width() > 0 && work.height() > 0 {
			bounds = work.fit(bounds)
		}
		// Moving or resizing the HWND also sends WM_SIZE to the WebView2 host.
		positionWindow(hwnd, bounds)
		return 0
	case windowNCDestroy:
		removeWindowSubclass.Call(hwnd, dpiCallback, id)
	}
	result, _, _ := defaultSubclassProc.Call(hwnd, message, wParam, uintptr(unsafe.Pointer(rect)))
	return result
}
