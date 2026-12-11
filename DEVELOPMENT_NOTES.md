# Optics development notes

## 2026-12-10 · Initial scope

Build a shared, interactive optical bench for two calculations. Gaussian mode propagates one complex beam parameter per transverse axis through paraxial ABCD matrices. Ray mode traces a meridional fan from a point source through physical surface intersections and uses that fan to estimate focus and numerical aperture. Fit results should show the achieved values so a user can judge whether the selected variables reached the targets.

Bench lengths and beam radii use millimeters. The source wavelength is the vacuum wavelength, entered in nanometers or converted from frequency. A Gaussian beam radius is measured at 1/e² of peak intensity. The geometric model takes refractive indices as inputs at the specified wavelength. A material dispersion model would be needed for predicting chromatic aberration from a glass name or a change of wavelength alone.

## Open-source references

- DCC-Lab RayTracing uses complex q and reports aperture clipping. Its beam and matrix classes are suitable cross-checks for paraxial propagation. [GaussianBeam source](https://github.com/DCC-Lab/RayTracing/blob/master/raytracing/gaussianbeam.py) · [Published tutorial](https://doi.org/10.1117/1.NPh.8.1.010801)
- RayOptics models a sequence of optical interfaces and medium gaps. Its vector Snell and reflection calculations offer reference cases for surface normals, total internal reflection, and outgoing directions. Its optical prescription imports also provide a route for future lens catalog support. [Tracing source](https://github.com/mjhoptics/ray-optics/blob/master/src/rayoptics/raytr/raytrace.py) · [Project documentation](https://ray-optics.readthedocs.io/)
- Optiland uses conic sag with even-order polynomial terms for rotationally symmetric aspheres and separates optimization variables from merit-function operands. Those conventions are useful for prescription interchange and extending the fit beyond position adjustments. [Asphere source](https://github.com/optiland/optiland/blob/master/optiland/geometries/even_asphere.py) · [Optimization source](https://github.com/optiland/optiland/blob/master/optiland/optimization/problem.py)
- PhyDemo Ray Optics Simulation demonstrates direct editing and immediate updates in a browser-based 2D ray scene. Its gradient-index examples are a reference for a future spatially varying index field. [Project README](https://github.com/ricktu288/ray-optics#ray-optics-simulation) · [Documentation](https://phydemo.app/ray-optics/docs/index.html)
- LightPipes propagates sampled complex fields with diffraction. Its aperture examples are useful if the design later needs diffraction, truncated-beam shape, or focal intensity. [Project README](https://github.com/opticspy/lightpipes#lightpipes)

## Verification cases

Use analytic examples for regression checks and record the tests actually run in the handoff.

- A 50 µm waist at 632.8 nm in vacuum has a Rayleigh range of 12.411475 mm. At one Rayleigh range its radius is 70.710678 µm. Two unequal source radii should retain their separate Rayleigh ranges.
- A 100 mm thin lens exactly at that input waist moves the output waist 1.517077 mm downstream and gives a radius of 49.619281 µm. A plane dielectric interface should preserve the spot radius and change the divergence.
- Across a plane interface from index 1.5 to 1.0, a 30° incident ray refracts to 48.590378°. A 45° incident ray undergoes total internal reflection. In a parallel-sided plate surrounded by the same medium on both sides, the outgoing direction equals the incoming direction.
- In the reduced ray coordinates (y, nθ), a 100 mm axial ramp from index 1.0 to 1.5 has a paraxial translation matrix with B = 81.093022 mm. In geometric tracing check conservation of n·sin θ through the ramp and verify that a constant-index ramp reduces to a straight segment.
- A steering mirror in the unfolded bench has the normal-incidence focal length R/2 for a concave sphere. At 45° its tangential and sagittal focal lengths have a ratio of 1:2 in Gaussian and geometric calculations. The ray-only reflecting mirror sits behind the source, intersects the front-facing concave surface, and collects only forward reflections. A near-axis object at distance 3f from a concave mirror images at distance 1.5f on the reflecting side.
- Derive targets from a known design, perturb an adjustable position, and confirm fitting recovers the targets within tolerance. Exercise a collimated or clipped fan and an infeasible target to check how unavailable focus and residual errors are reported.

## CAD and precision backlog

- Start STEP import with Open CASCADE or FreeCAD. Read file units and assembly transforms, let the user choose optical faces and an axis, and extract vertices, radii, clear diameter, and center thickness where the faces support an analytic prescription. Preserve the source model for comparison. [OCCT STEP guide](https://github.com/Open-Cascade-SAS/OCCT/blob/master/dox/user_guides/step/step.md) · [FreeCAD STEP importer](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Part/App/ImportStep.cpp)
- Require an explicit mapping to a material and any reflective coating. STEP geometry and assembly metadata give mechanical context, while optical constants and coating behavior depend on the material, wavelength, and surface treatment. Validate imports against known dimensions and prescriptions.
- Extend the ray model to 3D pupil sampling and spot diagrams before applying it to tilted, decentered, or freeform assemblies. Add dispersion and Fresnel or coating models for spectral analysis, and sampled-field propagation when diffraction matters.

## 2026-12-10 · Working browser simulator

Run the app from the existing checkout. Python serves the static files; the browser handles simulation and fitting locally. No package installation, credentials, or external services are required.

```sh
cd /workspace/Optics
python3 -m http.server 3000 --bind 0.0.0.0
```

Open the root route through the environment's preview. From another Cloud terminal, a smoke request is `curl -fsS http://127.0.0.1:3000/ -o /dev/null`. Run the numerical regression suite with `node --test physics.test.mjs` (Node.js 24 used for verification).

- `physics.mjs` implements separate Gaussian X/Y parameters and meridional ray tracing with physical refracting and reflecting surfaces, aperture clipping, plane index boundaries, and axial index profiles. Gaussian propagation integrates reduced distance through the profile. Ray tracing conserves transverse momentum within it and checks for turning in each interval in either direction. The Gaussian overview draws optic apertures schematically to keep the beam visible. Ray view draws surface profiles at the plot's scale.
- `bench.mjs` handles zoom, pan, optic dragging, keyboard adjustment, and Gaussian waist and ray focus markers. `app.mjs` binds source, environment, element, and fit controls. `project.mjs` defines the element presets and validates versioned JSON project files. Use **Export project** to keep an edited prescription.
- **Fit** adjusts bounded positions and source values together in a browser worker. It applies a passing result and reports the achieved values. Gaussian fitting checks waist area overlap and axial waist position. Ray fitting reports the relative residual. The search refines multiple starting points and can leave a residual when targets conflict or the bounds are restrictive.
- Image analysis fits the meridional least-RMS focus in a plane perpendicular to the chief ray and reports image-side NA relative to that ray. The default fan includes five rear directions and samples a rear reflector when present. The 360° mode covers the full meridional plane, with additional samples across entrance apertures on either side. Direct and returned rays are grouped by final optic and approach side. Total internal reflection is reported and removed from the image fan. These samples describe two-dimensional geometric imaging.
- The example bench returns a 99.704 µm Gaussian waist at z = 297.288 mm. Its point-source ray trace produces a best focus at z = 335.068 mm and NA ≈ 0.11133. The two modes have different source definitions.
- Verified all 14 automated physics cases. Headless Chromium exercised the live app in both modes, including elliptical source fields, wavelength/frequency conversion, two fits, zoom, drag without accumulated displacement, asphere and boundary edits, add/delete, JSON export/import, and mobile overflow. Module syntax checks and the HTTP root request also passed.
- Next work begins with STEP face selection and material mapping, followed by 3D pupils, tilt/decenter, glass dispersion, and external prescription benchmarks. See the CAD backlog above for references.

## 2026-12-10 · Windows desktop package and themes

- The toolbar has **Normal** (white, default) and **Night** (the dark palette). Both theme the SVG plot and controls. The web app stores the preference in browser storage, while the desktop build stores it in the user's Windows application settings.
- `scripts/build-windows.sh` cross-builds the single-file x64 Windows GUI executable in `dist/`. The executable embeds the browser app, serves it on an ephemeral loopback port, and opens it in a WebView2 window. Go module versions and checksums are pinned in `go.mod` and `go.sum`. See the README for the download and WebView2 requirement.
- Verified all 14 physics tests, the Go test for embedded assets and saved themes, module checksums, and the executable format and SHA-256. Chromium passed both themes, theme persistence, both simulation modes, fitting, drag and zoom, and project round-trip in both the static browser app and the embedded desktop server. The Windows window itself still needs a launch check on Windows.

## 2026-12-10 · Display sizing and DPI

- The Windows build uses the work area of the monitor under the pointer for initial placement. Per-monitor DPI awareness allows WebView2 to render at the monitor's scale. When DPI changes, the native window applies Windows' suggested bounds, constraining a restored window to the destination work area.
- Short windows use a more compact plot, and narrow windows reflow without scaling the entire page. The README documents loopback HTTP setup in Windows PowerShell.
- Go bounds tests, Windows-targeted vet, the x64 build and checksum, and all 14 optics tests passed. Chromium exercised both simulator modes at five viewport sizes using scale factors from 100% to 300%. The native display changes still need a Windows launch and multi-monitor check.

## 2026-12-10 · Focal-length-first editing and independent optic axes

- The inspector leads with image-side effective focal length. The thick-lens calculation uses the local surrounding index and includes center thickness. Changing focal length derives radii using the current curvature ratio by default. **More** can hold either surface fixed while the other is solved. Direct radius edits update the displayed focal length. Changing wavelength or glass keeps physical radii fixed and recomputes focal length.
- Added Sellmeier presets for [N-BK7](https://github.com/polyanskiy/refractiveindex.info-database/blob/main/database/data/specs/schott/optical/N-BK7.yml), [N-SF11](https://github.com/polyanskiy/refractiveindex.info-database/blob/main/database/data/specs/schott/optical/N-SF11.yml), [UV fused silica](https://github.com/polyanskiy/refractiveindex.info-database/blob/main/database/data/main/SiO2/nk/Malitson.yml), and [CaF₂](https://github.com/polyanskiy/refractiveindex.info-database/blob/main/database/data/main/CaF2/nk/Malitson.yml). Presets are evaluated only within their data ranges. Existing numerical glass indices load as custom glass.
- Both transverse axes now have independent apertures and surface powers. The Gaussian engine applies both sets of ABCD transformations. The ray engine traces two aligned meridional sections and reports separate best focus and NA. This remains a 2D-per-section approximation for centered optics. The plot overlays both planes and displays focal lengths and vacuum wavelength. **Reset view** resets zoom and pan.
- All 17 numerical tests passed, including thick-lens inverse prescription, dispersion, and split-axis behavior. Chromium passed focal/radius round-trip, glass changes, wavelength display, both axes, reset, and project export/import against both the static and embedded HTTP servers. Five viewport/DPI checks, Go tests, Windows-targeted vet, and executable checksum also passed. The native Windows window was not launched in this environment.
