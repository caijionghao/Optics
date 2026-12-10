package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
	"unsafe"

	webview "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

const title = "Optics Workbench"

func main() {
	runtime.LockOSThread()
	enableDisplayScaling()
	if err := run(); err != nil {
		message, _ := windows.UTF16PtrFromString(err.Error())
		caption, _ := windows.UTF16PtrFromString(title)
		dialog := windows.NewLazySystemDLL("user32.dll").NewProc("MessageBoxW")
		dialog.Call(0, uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(caption)), 0x10)
		os.Exit(1)
	}
}

func run() error {
	version, err := webviewloader.GetInstalledVersion()
	if err != nil || version == "" {
		return fmt.Errorf("Microsoft Edge WebView2 Runtime is required. Install WebView2 from https://developer.microsoft.com/microsoft-edge/webview2/ and open Optics Workbench again.")
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return fmt.Errorf("find the application settings folder: %w", err)
	}
	config = filepath.Join(config, "OpticsWorkbench")
	if err := os.MkdirAll(config, 0700); err != nil {
		return fmt.Errorf("create the application settings folder: %w", err)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("start the local application server: %w", err)
	}
	host := listener.Addr().String()
	server := &http.Server{
		Handler:           desktopHandler(host, filepath.Join(config, "theme")),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	go server.Serve(listener)
	defer server.Close()

	bounds := cursorWorkArea().initialWindow()
	window := webview.NewWithOptions(webview.WebViewOptions{
		DataPath:  filepath.Join(config, "WebView2"),
		AutoFocus: true,
		WindowOptions: webview.WindowOptions{
			Title: title, Width: uint(bounds.width()), Height: uint(bounds.height()),
		},
	})
	if window == nil {
		return fmt.Errorf("could not open the WebView2 application window")
	}
	defer window.Destroy()
	hwnd := uintptr(window.Window())
	followMonitorDPI(hwnd)
	positionWindow(hwnd, bounds)
	window.Navigate("http://" + host + "/")
	window.Run()
	return nil
}
