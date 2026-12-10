package main

// windowRect uses the same signed pixel coordinates as a Win32 RECT.
// A monitor to the left of the primary display can have negative coordinates.
type windowRect struct {
	left, top, right, bottom int32
}

func (r windowRect) width() int32  { return r.right - r.left }
func (r windowRect) height() int32 { return r.bottom - r.top }

func (work windowRect) initialWindow() windowRect {
	width, height := work.width()*9/10, work.height()*9/10
	x := work.left + (work.width()-width)/2
	y := work.top + (work.height()-height)/2
	return windowRect{x, y, x + width, y + height}
}

func (work windowRect) fit(bounds windowRect) windowRect {
	width := min(bounds.width(), work.width())
	height := min(bounds.height(), work.height())
	x := max(work.left, min(bounds.left, work.right-width))
	y := max(work.top, min(bounds.top, work.bottom-height))
	return windowRect{x, y, x + width, y + height}
}
