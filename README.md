# Optics Workbench

Gaussian beam propagation, geometric ray tracing, and two-axis resonator design on an interactive optical bench.

[Run from source with Git and a local server](#run-from-source) · [Download the Windows app](#windows-desktop-app)

## Windows desktop app

1. [Download OpticsWorkbench-windows-x64.exe](https://github.com/caijionghao/Optics/raw/refs/heads/main/dist/OpticsWorkbench-windows-x64.exe).
2. Open the downloaded file on Windows 10 or 11 (64-bit). If prompted for Microsoft Edge WebView2 Runtime, install the [Evergreen Runtime from Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) and reopen the app.
3. Choose **Normal** for a white background or **Night** for a dark background. The app remembers your choice.

The executable embeds the simulator and needs no Python or Node.js on Windows. The build is unsigned. Its [SHA-256 checksum](dist/SHA256SUMS) and [third-party notices](dist/THIRD_PARTY_NOTICES.md) are included.

## Run from source

Install [Git](https://git-scm.com/downloads) and [Python 3](https://www.python.org/downloads/). Git downloads the source and Python serves the app locally. You can run it without building the Windows executable.

### 1. Download the source

Open PowerShell (Windows) or Terminal (macOS or Linux). Go to the folder where you want to keep the project, then run these commands once.

```sh
git clone https://github.com/caijionghao/Optics.git
cd Optics
```

If you already cloned the repository, open a terminal in `Optics` and run `git fetch origin` to refresh the branch list.

**Optional for cavity design.** A fresh clone starts on `main`. To use the linked 1D bench and 2D editor with separate geometry and stability checks, switch to the [cavity design branch](https://github.com/caijionghao/Optics/tree/cavity-design-assistant).

```sh
git switch cavity-design-assistant
```

### 2. Start the local server

Run the command for your system from the `Optics` folder containing `index.html`. If you downloaded a ZIP, use the extracted folder containing `index.html`.

**Windows PowerShell**

```powershell
py -3 -m http.server 3000 --bind 127.0.0.1
```

If Windows cannot find `py`, use `python` in place of `py -3` with Python 3 installed.

**macOS or Linux**

```sh
python3 -m http.server 3000 --bind 127.0.0.1
```

### 3. Open Optics Workbench

Keep the terminal open and visit [http://127.0.0.1:3000/](http://127.0.0.1:3000/) in your browser. Use this address so the browser can load the JavaScript modules. Choose **Cavity design** to open the resonator tools.

- **Stop** the server with `Ctrl+C` in the terminal.
- **Restart** by opening a terminal in `Optics` and repeating step 2.
- **Update** the current branch with `git pull --ff-only` from `Optics`. Use `git switch main` to return to the default branch.
- **Port already in use?** Replace `3000` with `8000` in both the server command and the browser address.

## Browser version

An example bench opens automatically. Drag an optic to change its position, use **Fit** in Gaussian mode to target a waist, or use **Optimization** in ray mode to improve collection. Use **Export project** to keep a prescription as JSON.

In **Fit**, add each movable optic and set its travel bounds. The bench outlines the selected optics in amber and updates their positions when the fit passes. For Gaussian fitting, the minimum waist area overlap defaults to 95%. This is the intersection divided by the union of the target and fitted waist areas. Each entered axial waist position must also match within 1 µm. If the selected adjustments cannot meet the limits, the Fit panel shows an error.

Select a lens to edit its **effective focal length**. Open **More** for signed surface radii, glass material, index, center thickness, and aperture. Glass presets calculate refractive index from the vacuum wavelength. In Gaussian mode, enable **Elliptical beam** in the source inspector to edit the optic axes independently and plot both together. **Reset view** resets the active camera.

Use **Environment** to add and edit index boundaries and gradients. Shading defaults to 22%. Set a default opacity for the bench or override the color and opacity for each index change. Clear a region's opacity field to inherit the bench setting. An index change sets the medium downstream until the next change. A gradient can use a linear ramp or an expression such as `n0 + 0.04*u^2`, where `z` is the absolute position in millimetres, `u` runs from 0 to 1, and `n0` is the upstream index. Custom profiles are sampled at 257 points and interpolated between them. Use smooth, positive, finite profiles.

Use a **Steering mirror** in Gaussian beam or Ray tracing to represent a fold along the unfolded optical path. For a concave spherical mirror of radius magnitude R at angle θ, the tangential focal length is R cos(θ)/2 and the sagittal focal length is R/(2 cos(θ)). Enable both axes in Gaussian mode to see the split. Ray tracing uses the tangential power as a rotationally symmetric equivalent. A **Reflecting mirror** is a ray-only collector placed strictly behind the source. Its positive curvature radius keeps the concave face toward the source, and it collects reflections traveling toward +z. Opening an earlier project moves any misplaced **Reflecting mirror** behind the source and sets it to face forward. Legacy curved mirrors use axial reflection in 3D ray tracing.

In **Ray tracing → Detector**, set the axial position and clear diameter of the circular detector. Click the detector on the 2D bench to open its settings or drag it to change its position. Place the detector in a gap after the source. Positions beyond the current plot extend the bench, and an empty position follows the plot end. Collection efficiency is the percentage of isotropic emission that reaches the active detector disk. Forward and rear contributions use the same full-sphere denominator and add to the total. The model uses rotationally symmetric surfaces from the X prescription and ideal transmission and reflection. Adjust radial and angular sampling with **Source → Ray resolution**.

The **2D bench** shows a meridional section. Open **3D view** to orbit, zoom, or pan through the optical assembly and sampled rays. Drag to orbit, Shift-drag or right-drag to pan, and scroll to zoom. Two fingers pan and pinch on a touch screen. Solid rays reach the detector and dashed rays fall outside its collection path. **NA and collection** includes optional focus and NA diagnostics for the 2D section.

In **Ray tracing → Optimization**, choose which optics may move and set their travel bounds. Shaded bands on the 2D bench show the entered bounds. The optimizer samples feasible positions and refines the best layout it finds with the source and detector fixed. It reports the starting and best in-range efficiency, even when the best efficiency is low or when the starting position was outside the requested bounds.

In **Ray tracing → Add optic → Aperture stop**, set the axial position and clear diameter of a centered circular opening. Rays blocked at the stop end there and appear dashed in amber. Compare collection efficiency before and after the stop to gauge geometric rejection. The model covers geometric propagation and clipping. Scatter, diffraction and coating losses are outside its scope.

Open **Ray aberrations** for a transverse ray fan, RMS spot radius, and peak transverse error at best focus. Select a lens and choose **Compare flipped** to see both orientations on the same error scale. Use **Flip lens front to back** in the Element inspector to apply the orientation to the prescription.

Use **Display** to toggle annotations and shaded index regions. The Gaussian output and fit results report Rayleigh ranges in the output medium. Select an optic and press **Delete** with focus outside an input to remove it.

## Cavity design

Choose **Cavity design** to open a standing-wave resonator with a Brewster crystal. Set the one-way length between the start and end mirrors, or select **Ring** and specify the full perimeter and at least three fold mirrors. Positions and crystal lengths are physical distances along the unfolded central ray. The model assumes coplanar alignment and isotropic, plane-parallel crystals. Ring geometry supplies the return path by prescription. Absolute mirror orientations, polarization, coating losses, and longitudinal frequency selection are outside this paraxial model.

Set **Target vacuum wavelength** in **Cavity settings**. The two-axis Gaussian ABCD calculation uses this wavelength for beam size and for the refractive index of dispersive materials. The bench shows the outward leg of a standing wave or the full unfolded ring. Drag an optic to move it, use arrow keys while its marker has focus, or click it in the **Optical elements** list to edit its position and prescription.

In a standing wave, the **Start mirror** stays at 0 mm and moving the **End mirror** changes the one-way length. Each reflects once per round trip. You can change their shapes in the inspector. To add an interior mirror, choose **Add optic**, then select a **Cavity mirror** shape. It stays strictly between the endpoints and acts on both passes. On the unfolded path a plane cavity mirror behaves like a zero-thickness plane window, and a spherical cavity mirror behaves like a thin lens with focal length R/2 at normal incidence.

A Brewster crystal has faces oriented to minimize p-polarized reflection at the design incidence. For an isotropic air-to-crystal interface, the external Brewster angle is arctan(n(λ)), measured from the face normal. If the internal ray follows the rod axis, the cut measured from that axis to the face normal is 90° minus the external Brewster angle. Choose horizontal or vertical incidence. Leave the cut blank to update the ideal geometry with wavelength, or enter a fixed cut for a fabricated crystal. In fixed-cut mode, Snell's law gives the incidence required to keep the ray along the rod. The list shows that incidence separately from the ideal Brewster angle. Use a dispersive preset or enter the index at the target wavelength. The BBO preset uses the ordinary index in the scalar paraxial model. [BBO Sellmeier data](https://doi.org/10.1364/OME.8.001410)

The **Tilted window** is a transmitting, plane-parallel plate. Set the thickness normal to the faces, the incidence angle from the normal, and the plane of incidence. Horizontal tilt acts on T by default. The simulator uses Snell's law to calculate the internal path and the separate ABCD propagation in each axis.

The two axes are tangential (T) and sagittal (S). A tilted spherical mirror focuses them differently, and a cylindrical mirror focuses the selected axis. The propagation chart follows the bench coordinates for the outward leg of a standing wave or one circuit of a ring. The mode and stability calculation uses the full round trip. Circles mark the waists along the displayed path. The chart shades each crystal and window, and the table lists its index at the target wavelength and both beam radii at its midpoint. Enter a bench position to read the beam radii and wavefront curvature radii at any point in air or inside a material.

Scan an optic's position in **Stability map**. Both half traces must lie strictly between −1 and +1 for a unique confined mode. Moving a standing-wave end mirror at the far end also changes the one-way length. An unstable axis shows propagation of the specified launch waist. An incomplete layout displays a diagnostic and forward preview.

Use **Cavity waist fit** to select movable optics and enter their travel bounds. Specify the target bench position and radius on one or both axes. Both axes must support stable modes, and each requested waist must meet its position and radius tolerances before the fit updates the prescription. Use **Export project** and **Open project** to save and restore cavity designs.

Round-trip order, the T/S convention, and the crystal path-length convention follow the reZonator2 documentation. [Round trips](https://rezonator.orion-project.org/help/trip_type.html) · [Tilted mirrors](https://rezonator.orion-project.org/help/matrix/ElemCurveMirror.html) · [Brewster crystals](https://rezonator.orion-project.org/help/matrix/ElemBrewsterCrystal.html)

## Contributors

- Jionghao Cai directs and maintains the project. [GitHub profile](https://github.com/caijionghao)
- OpenAI Codex contributed simulator code and tests. [Codex GitHub app](https://github.com/apps/chatgpt-codex-connector)

## Development

- Run `node --test *.test.mjs` for the optics regression suite.
- Run `go test .` for the desktop asset server and theme persistence. Rebuild the Windows executable with `sh scripts/build-windows.sh` using Go 1.24 or newer. The published binary was built using Go 1.27.5.
- See [development notes](DEVELOPMENT_NOTES.md) for optical conventions, verification cases, and the CAD backlog.
