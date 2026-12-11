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

In **Fit**, add each movable optic and set its travel bounds. The bench outlines the selected optics in amber and updates their positions when the fit passes. For Gaussian fitting, the minimum waist area overlap defaults to 95%. This is the intersection divided by the union of the target and fitted waist areas. Each entered axial waist position must also match within 1 µm. If the selected adjustments cannot meet the limits, the Fit panel shows an error.

Select a lens to edit its **effective focal length**. Open **More** for signed surface radii, glass material, index, center thickness, and aperture. Glass presets calculate refractive index from the vacuum wavelength. Enable **Elliptical beam** or **Trace X and Y planes** in the source inspector to edit the optic axes independently and plot both together. **Reset view** restores the centered, fitted view without changing the design.

Use **Environment** to add and edit index boundaries and gradients. Shading defaults to 22%. Set a default opacity for the bench or override the color and opacity for each index change. Clear a region's opacity field to inherit the bench setting. An index change sets the medium downstream until the next change. A gradient can use a linear ramp or an expression such as `n0 + 0.04*u^2`, where `z` is the absolute position in millimetres, `u` runs from 0 to 1, and `n0` is the upstream index. Custom profiles are sampled at 257 points and interpolated between them. Use smooth, positive, finite profiles.

Use a **Steering mirror** in Gaussian beam or Ray tracing to represent a fold along the unfolded optical path. For a concave spherical mirror of radius magnitude R at angle θ, the tangential focal length is R cos(θ)/2 and the sagittal focal length is R/(2 cos(θ)). Enable both axes in **Source** to see the split. A **Reflecting mirror** is a ray-only collector placed strictly behind the source. Its positive curvature radius keeps the concave face toward the source, and it collects reflections traveling toward +z. Opening an earlier project moves any misplaced **Reflecting mirror** behind the source and sets it to face forward. Older **Curved mirror** entries keep their original mode-dependent behavior.

Ray tracing shows five rear rays alongside the default forward fan. A reflecting mirror behind the source adds samples across its aperture. Choose **Source → Emission → All directions (360°)** for denser coverage of the full meridional plane. Solid rays belong to the selected image path, and dashed rays fall outside it. Choose an **Image path** when more than one is available. Image-side NA includes direct and returned rays that share the selected final optic and approach side. Source-side NA estimates the sampled acceptance cone separately in each launch hemisphere. Sampling is denser near the entrance optics.

Open **Ray aberrations** for a transverse ray fan, RMS spot radius, and peak transverse error at best focus. Select a lens and choose **Compare flipped** to see both orientations on the same error scale. Use **Flip lens front to back** in the Element inspector to apply the orientation to the prescription.

Use **Display** to toggle annotations and shaded index regions. The Gaussian output and fit results report Rayleigh ranges in the output medium. Select an optic and press **Delete** with focus outside an input to remove it.

## Development

- Run `node --test physics.test.mjs prescription.test.mjs` for the optics regression suite.
- Run `go test .` for the desktop asset server and theme persistence. Rebuild the Windows executable with `sh scripts/build-windows.sh` using Go 1.24 or newer. The published binary was built using Go 1.27.5.
- See [development notes](DEVELOPMENT_NOTES.md) for optical conventions, verification cases, and the CAD backlog.
