package main

import "testing"

func TestInitialWindowFitsSecondaryMonitor(t *testing.T) {
	work := windowRect{-1366, 40, 0, 768}
	want := windowRect{-1298, 76, -69, 731}
	if got := work.initialWindow(); got != want {
		t.Errorf("initial window = %v, want %v", got, want)
	}
}

func TestDPIResizeFitsAvailableWorkArea(t *testing.T) {
	work := windowRect{0, 0, 1024, 728}
	for _, test := range []struct {
		name      string
		suggested windowRect
		want      windowRect
	}{
		{"oversized", windowRect{-20, -40, 1500, 1000}, work},
		{"outside right and bottom", windowRect{800, 700, 1600, 1300}, windowRect{224, 128, 1024, 728}},
		{"already inside", windowRect{20, 40, 900, 600}, windowRect{20, 40, 900, 600}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := work.fit(test.suggested); got != test.want {
				t.Errorf("fit = %v, want %v", got, test.want)
			}
		})
	}
}
