# Optics Workbench

Interactive Gaussian ABCD propagation and geometric ray tracing for optical bench design.

## Windows desktop app

1. [Download OpticsWorkbench-windows-x64.exe](https://github.com/caijionghao/Optics/raw/refs/heads/main/dist/OpticsWorkbench-windows-x64.exe).
2. Open the downloaded file on Windows 10 or 11 (64-bit). If prompted for Microsoft Edge WebView2 Runtime, install the [Evergreen Runtime from Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) and reopen the app.
3. Choose **Normal** for a white background or **Night** for a dark background. The app remembers your choice.

The executable embeds the simulator and needs no Python or Node.js on Windows. The build is unsigned. Its [SHA-256 checksum](dist/SHA256SUMS) and [third-party notices](dist/THIRD_PARTY_NOTICES.md) are included.

## Browser version

Install Python 3, then clone the repository or extract its ZIP. Open a terminal in the folder containing `index.html`. In Windows PowerShell, run:

```powershell
py -3 -m http.server 3000 --bind 127.0.0.1
```

On macOS or Linux, use `python3` in place of `py -3`. Keep the terminal open and go to [http://localhost:3000](http://localhost:3000) in your browser. Press Ctrl+C in the terminal to stop the server.

An example bench opens automatically. Drag an optic to change its position, switch between Gaussian beam and ray tracing, or use **Fit** to target a waist, focus, or numerical aperture. Use **Export project** to keep a prescription as JSON.

Select a lens to edit its **effective focal length**. Open **More** for signed surface radii, glass material, index, center thickness, and aperture. Glass presets calculate refractive index from the vacuum wavelength. Enable **Elliptical beam** or **Trace X and Y planes** in the source inspector to edit the optic axes independently and plot both together. **Reset view** restores the centered, fitted view without changing the design.

## Development

- Run `node --test physics.test.mjs prescription.test.mjs` for the optics regression suite.
- Run `go test .` for the desktop asset server and theme persistence. Rebuild the Windows executable with `sh scripts/build-windows.sh` using Go 1.24 or newer. The published binary was built using Go 1.27.5.
- See [development notes](DEVELOPMENT_NOTES.md) for optical conventions, verification cases, and the CAD backlog.
