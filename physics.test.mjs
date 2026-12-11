import assert from "node:assert/strict";
import test from "node:test";
import { FIT_POSITION_TOLERANCE_MM, fitSystem, simulateGaussian, surfaceSag, traceCollection3D, traceRays } from "./physics.mjs";
import { flipLens } from "./prescription.mjs";

function close(actual, expected, tolerance = 1e-8) {
  assert.ok(Number.isFinite(actual), `Expected a number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

function model(overrides = {}) {
  const { source, ...rest } = overrides;
  return {
    elements: [],
    mediumN: 1,
    endZ: 500,
    ...rest,
    source: {
      z: 0, y: 0, wavelengthNm: 632.8, waistX: 0.05, waistPositionX: 0,
      rayCount: 3, halfAngleDeg: 8, ...source,
    },
  };
}

function endSlope(points) {
  const last = points.at(-1);
  const previous = points.at(-2);
  return (last.y - previous.y) / (last.z - previous.z);
}

test("elliptical diffraction keeps independent beam radii and waist positions", () => {
  const wavelength = 632.8e-6;
  const rayleighX = Math.PI * 0.05 ** 2 / wavelength;
  const rayleighY = Math.PI * 0.1 ** 2 / wavelength;
  const { output, samples } = simulateGaussian(model({
    source: { elliptical: true, waistY: 0.1, waistPositionY: 2 },
    endZ: rayleighX,
  }));
  close(samples.at(-1).wx, 0.05 * Math.SQRT2);
  close(samples.at(-1).wy, 0.1 * Math.hypot(1, (rayleighX - 2) / rayleighY));
  close(output.waistX, 0.05);
  close(output.waistY, 0.1);
  close(output.rayleighX, rayleighX);
  close(output.rayleighY, 4 * rayleighX);
  close(output.positionX, 0);
  close(output.positionY, 2);
});

test("a thin lens at the waist produces the analytic Gaussian conjugate", () => {
  const f = 100;
  const rayleigh = Math.PI * 0.05 ** 2 / (632.8e-6);
  const { output } = simulateGaussian(model({ elements: [{ type: "thinLens", z: 0, focalLength: f }] }));
  close(output.waistX, 0.05 * f / Math.hypot(f, rayleigh));
  close(output.positionX, rayleigh ** 2 * f / (f * f + rayleigh ** 2));
});

test("Gaussian propagation across a boundary and an axial ramp uses reduced distance", () => {
  const { output, samples } = simulateGaussian(model({
    elements: [
      { type: "boundary", z: 20, nEnd: 1.25 },
      { type: "gradient", z: 30, nEnd: 1.5, gradientLength: 100 },
    ],
  }));
  const reducedDistance = 20 + 10 / 1.25 + 100 * Math.log(1.5 / 1.25) / 0.25;
  close(output.positionX, 130 - 1.5 * reducedDistance);
  close(output.waistX, 0.05);
  assert.equal(output.n, 1.5);
  close(samples.at(-1).n, 1.5);
  assert.ok(output.virtualX);
});

test("planar refraction obeys Snell's law, with TIR reported explicitly", () => {
  const base = {
    mediumN: 1.5,
    elements: [{ type: "boundary", z: 20, nEnd: 1 }],
  };
  const pass = traceRays(model({ ...base, source: { halfAngleDeg: 30 } }));
  close(endSlope(pass.rays.at(-1).points), Math.tan(Math.asin(0.75)));
  assert.equal(pass.output.transmitted, 3);
  const tir = traceRays(model({ ...base, source: { halfAngleDeg: 45 } }));
  assert.deepEqual(tir.rays.filter((ray) => !ray.launchedBackward).map(({ status }) => status), ["tir", "transmitted", "tir"]);
  assert.equal(tir.output.focusZ, null);
});

test("a plane-parallel window preserves exit angle while shifting the ray", () => {
  const window = { type: "window", z: 50, thickness: 5, n: 1.5, diameter: 40 };
  const result = traceRays(model({ elements: [window] }));
  const ray = result.rays.at(-1);
  const angle = 8 * Math.PI / 180;
  const glassAngle = Math.asin(Math.sin(angle) / window.n);
  close(endSlope(ray.points), Math.tan(angle));
  close(ray.points[2].y, window.z * Math.tan(angle) + window.thickness * Math.tan(glassAngle), 2e-8);
  assert.equal(result.output.transmitted, 3);
  assert.equal(result.output.virtual, true);
});

test("an axial ramp conserves transverse momentum and has the analytic displacement", () => {
  const gradient = { type: "gradient", z: 20, nEnd: 1.5, gradientLength: 100 };
  const result = traceRays(model({ elements: [gradient] }));
  const ray = result.rays.at(-1);
  const angle = 8 * Math.PI / 180;
  const p = Math.sin(angle);
  const expectedOffset = 100 * p * (Math.acosh(1.5 / p) - Math.acosh(1 / p)) / 0.5;
  close(ray.points.at(-2).z, 120);
  close(ray.points.at(-2).y, 20 * Math.tan(angle) + expectedOffset);
  close(Math.sin(Math.atan(endSlope(ray.points))) * result.output.n, p);
});

test("a custom axial profile integrates the index and passes its endpoint into the next region", () => {
  const gradient = { id: "grin", type: "gradient", z: 0, gradientLength: 100,
    indexProfile: "custom", indexExpression: "n0 + (z / 100)^2" };
  const boundary = { id: "end", type: "boundary", z: 160, nEnd: 1.5 };
  const input = model({ elements: [gradient, boundary], source: { halfAngleDeg: 8 } });
  const { output, samples, regions } = simulateGaussian(input);
  close(output.positionX, 160 - 1.5 * (100 * Math.atan(1) + 60 / 2), 0.001);
  close(samples.find(({ z }) => z === 50).n, 1.25);
  assert.deepEqual(regions.map(({ id, start, end, n }) => [id, start, end, n]), [
    ["grin", 0, 100, undefined], ["grin", 100, 160, 2], ["end", 160, 500, 1.5],
  ]);
  const rays = traceRays(input);
  close(Math.sin(Math.atan(endSlope(rays.rays.at(-1).points))) * rays.output.n, Math.sin(8 * Math.PI / 180));
});

test("a custom gradient detects an interior ray turning point despite transmissive endpoints", () => {
  const gradient = { type: "gradient", z: 0, gradientLength: 100,
    indexProfile: "custom", indexExpression: "0.4 + 4*(u - 0.5)^2" };
  const rays = traceRays(model({ elements: [gradient], source: { halfAngleDeg: 30 } }));
  assert.equal(rays.rays.at(-1).status, "tir");
  close(rays.rays.at(-1).points.at(-1).z, 100 * (0.5 - Math.sqrt(0.1 / 4)), 0.002);
  assert.equal(rays.output.transmitted, 1);
  const invalid = { ...gradient, indexExpression: "1 - 5*u*(1-u)" };
  const result = simulateGaussian(model({ elements: [invalid] }));
  assert.match(result.warnings[0], /index must be finite and positive/);
  assert.equal(result.regions.length, 0);
});

test("rays reach the thick-lens conjugate in the paraxial limit", () => {
  const lens = { type: "biConvex", z: 100, thickness: 5, n: 1.5, r1: 50, r2: -50, diameter: 20 };
  const result = traceRays(model({ elements: [lens], source: { halfAngleDeg: 0.005 } }));
  close(result.output.focusZ, 205, 0.001);
  close(result.output.focusY, 0, 1e-8);
  assert.equal(result.output.virtual, false);
  assert.equal(result.output.transmitted, 3);
});

test("aspheric departures change the finite-aperture image", () => {
  const lens = { type: "asphere", z: 100, thickness: 6, n: 1.5, r1: 30, r2: 0, k1: -1, diameter: 30 };
  close(surfaceSag(lens, 1, 10), 100 / 60);
  const asphere = { ...lens, a4: 0.00002 };
  close(surfaceSag(asphere, 1, 10), 100 / 60 + 0.2);
  const reference = traceRays(model({ elements: [lens], source: { rayCount: 21, halfAngleDeg: 7 } }));
  const changed = traceRays(model({ elements: [asphere], source: { rayCount: 21, halfAngleDeg: 7 } }));
  assert.equal(reference.output.transmitted, 21);
  assert.equal(changed.output.transmitted, 21);
  assert.ok(Math.abs(changed.output.focusZ - reference.output.focusZ) > 2);
  assert.ok(changed.output.rms > 0);
  close(simulateGaussian(model({ elements: [asphere] })).output.positionX,
    simulateGaussian(model({ elements: [lens] })).output.positionX);
});

test("a steering mirror matches the forward lens equivalent in Gaussian mode and ray tracing", () => {
  const mirror = { type: "steeringMirror", z: 180, r1: -120, diameter: 20, incidenceDeg: 45 };
  const source = { halfAngleDeg: 0.01, elliptical: true, waistY: 0.05 };
  const fx = 60 * Math.SQRT1_2;
  const fy = 60 / Math.SQRT1_2;
  const downstream = { type: "thinLens", z: 300, focalLength: 100 };
  const gaussian = simulateGaussian(model({ elements: [mirror, downstream], source }));
  const equivalent = { ...mirror, type: "thinLens", focalLength: fx, focalLengthY: fy };
  const expected = simulateGaussian(model({ elements: [equivalent, downstream], source }));
  close(gaussian.output.positionX, expected.output.positionX);
  close(gaussian.output.positionY, expected.output.positionY);
  assert.equal(gaussian.samples.at(-1).z, 500);
  const rays = traceRays(model({ elements: [mirror], source }));
  const ideal = traceRays(model({ elements: [equivalent], source }));
  close(rays.output.focusZ, ideal.output.focusZ);
  close(rays.outputY.focusZ, ideal.outputY.focusZ);
  assert.equal(rays.output.reflected, 0);
  assert.equal(rays.rays.at(-1).points.at(-1).z, 500);
});

test("legacy curved mirrors preserve tilted physical reflection in ray mode", () => {
  const mirror = { id: "mirror", type: "mirror", z: 180, r1: -120, diameter: 20 };
  const source = { halfAngleDeg: 0.01 };
  const axial = traceRays(model({ elements: [mirror], source }));
  close(axial.output.focusZ, 90, 0.002);
  assert.equal(axial.output.reflected, 3);
  assert.ok(axial.rays.filter((ray) => ray.collected).every((ray) => ray.points.at(-1).z < 0));
  assert.ok(axial.output.na > 0);

  const tilted = traceRays(model({ elements: [{ ...mirror, incidenceDeg: 45 }], source }));
  close(tilted.output.focusZ, 180, 0.002);
  close(tilted.output.focusY, -180 * 60 * Math.SQRT1_2 / (180 - 60 * Math.SQRT1_2), 0.002);
  assert.ok(tilted.rays.filter((ray) => ray.collected).every((ray) => ray.points.at(-1).y < -100));
});

test("the rear reflector is concave toward the source and only returns light forward", () => {
  const mirror = { id: "rear", type: "reflectingMirror", z: -180, r1: 120, diameter: 0.1 };
  const input = model({ elements: [mirror] });
  const result = traceRays(input);
  close(result.output.focusZ, -90, 0.002);
  assert.equal(result.output.reflected, 3);
  const reflected = result.rays.filter((ray) => ray.reflected);
  assert.ok(reflected.every((ray) => ray.launchedBackward && ray.points.at(-1).z > input.source.z));
  assert.deepEqual(traceRays(model({ elements: [{ ...mirror, incidenceDeg: 45 }] })), result);
  assert.deepEqual(simulateGaussian(input), simulateGaussian(model()));

  for (const z of [0, 60]) {
    const invalid = traceRays(model({ elements: [{ ...mirror, z }] }));
    assert.equal(invalid.output.reflected, 0);
    assert.match(invalid.warnings[0], /must be behind the source/);
  }
  const convex = traceRays(model({ elements: [{ ...mirror, r1: -120 }] }));
  assert.equal(convex.output.reflected, 0);
  assert.match(convex.warnings[0], /positive curvature radius/);
});

test("steep marginal rays from the rear reflector only count when they travel forward", () => {
  const mirror = { id: "rear", type: "reflectingMirror", z: -50, r1: 30, diameter: 58 };
  const result = traceRays(model({ elements: [mirror], source: { fullCircle: true, rayCount: 81 } }));
  const rear = result.rays.filter((ray) => ray.launchedBackward);
  const reflected = rear.filter((ray) => ray.reflected);
  assert.ok(reflected.length > 10);
  assert.ok(rear.some((ray) => !ray.reflected && !ray.collected && ray.points.at(-1).z < mirror.z));
  assert.ok(reflected.every(({ points }) => points.at(-1).z > points.at(-2).z));
});

test("fitting cannot move a reflector or source past the other", () => {
  const mirror = { id: "rear", type: "reflectingMirror", z: -120, r1: 120, diameter: 10 };
  const input = model({ elements: [mirror] });
  const targets = traceRays(input).output;
  const fit = fitSystem(input, { mode: "ray", targets, variables: [{ id: "rear", field: "z", min: 0, max: 60 }] });
  assert.equal(fit.achieved, false);
  const gaussian = fitSystem(input, { mode: "gaussian", targets: { waistX: 0.05 },
    variables: [{ id: "source", field: "z", min: -170, max: -120 }] });
  assert.equal(gaussian.achieved, false);
});

test("a full-circle point source collects both direct and reflected illumination through a lens", () => {
  const mirror = { id: "mirror", type: "reflectingMirror", z: -60, r1: 120, diameter: 25.4 };
  const lens = { id: "lens", type: "planoConvex", z: 120, thickness: 8, n: 1.52, r1: 45, r2: 0, diameter: 40 };
  const source = { fullCircle: true, rayCount: 61 };
  const result = traceRays(model({ elements: [mirror, lens], source }));
  const direct = traceRays(model({ elements: [lens], source }));
  assert.equal(result.imagePath, "lens:+");
  assert.ok(result.output.reflected > 2);
  assert.ok(result.output.transmitted > result.output.reflected);
  assert.ok(result.output.na > direct.output.na);
  assert.ok(result.rays.some((ray) => !ray.collected && ray.points.at(-1).z < 0));
  assert.ok(result.rays.some((ray) => ray.collected && ray.reflected));
});

test("the default point source dashes five rear rays and counts rear reflections reaching the front lens", () => {
  const lens = { id: "lens", type: "planoConvex", z: 120, thickness: 8, n: 1.52, r1: 45, r2: 0, diameter: 40 };
  const mirror = { id: "rear", type: "reflectingMirror", z: -60, r1: 120, diameter: 25.4 };
  const input = model({ elements: [lens], source: { halfAngleDeg: 9, rayCount: 31 } });
  const direct = traceRays(input);
  const rear = direct.rays.filter((ray) => ray.launchedBackward);
  assert.equal(rear.length, 5);
  assert.ok(rear.every((ray) => !ray.collected && ray.points.at(-1).z < input.source.z));
  assert.equal(direct.output.transmitted, 31);

  const collected = traceRays({ ...input, elements: [mirror, lens] });
  const returned = collected.rays.filter((ray) => ray.launchedBackward && ray.collected);
  assert.equal(collected.imagePath, 'lens:+');
  assert.ok(returned.length > 5);
  assert.ok(returned.every((ray) => ray.reflected && ray.points.at(-1).z > lens.z));
  assert.equal(collected.output.reflected, returned.length);
  assert.ok(collected.output.na > direct.output.na);
  assert.ok(collected.output.sourceNABackward > 0);
});

test("the transverse ray fan measures different aberrations for the two sides of a plano-convex lens", () => {
  const lens = { type: "planoConvex", z: 120, thickness: 8, n: 1.52, r1: 45, r2: 0, diameter: 40 };
  const source = { rayCount: 61, halfAngleDeg: 9 };
  const reference = traceRays(model({ elements: [lens], source }));
  const reverse = traceRays(model({ elements: [flipLens(lens)], source }));
  assert.equal(reference.fan.length, 61);
  assert.ok(Math.abs(reverse.output.rms - reference.output.rms) > 0.1);
  close(Math.hypot(...reference.fan.map(({ transverse }) => transverse)) / Math.sqrt(61), reference.output.rms);
  assert.equal(lens.r1, 45);
  assert.equal(lens.r2, 0);
});

test("focus and NA agree with the known ideal thin-lens ray slopes", () => {
  const angle = 2 * Math.PI / 180;
  const lens = { type: "thinLens", z: 150, focalLength: 100, diameter: 25.4 };
  const result = traceRays(model({ elements: [lens], source: { halfAngleDeg: 2 } }));
  const imageSlope = Math.tan(angle) * (1 - 150 / 100);
  close(result.output.focusZ, 450);
  close(result.output.na, Math.sin(Math.atan(Math.abs(imageSlope))));
  close(result.output.focusConeNA, result.output.na);
  close(result.output.rms, 0);
});

test("equal direct and reflected cones double collected solid angle without widening the focus cone", () => {
  const halfAngle = 5 * Math.PI / 180;
  const source = { halfAngleDeg: 5, rayCount: 31 };
  const lens = { id: "lens", type: "thinLens", z: 120, focalLength: 50, diameter: 40 };
  const mirror = { id: "rear", type: "reflectingMirror", z: -60, r1: 60, diameter: 120 * Math.sin(halfAngle) };
  const direct = traceRays(model({ source, elements: [lens] })).output;
  const combined = traceRays(model({ source, elements: [mirror, lens] })).output;
  close(combined.focusZ, direct.focusZ);
  close(combined.focusConeNA, direct.focusConeNA);
  close(direct.collectedSolidAngle, 2 * Math.PI * (1 - Math.cos(halfAngle)));
  close(combined.collectedSolidAngle, 2 * direct.collectedSolidAngle);
  close(combined.sourceNAForward, combined.sourceNABackward);
});

test("the cone half-angle uses both marginal angles for an asymmetric image bundle", () => {
  const lens = { type: "thinLens", z: 120, focalLength: 50, diameter: 40 };
  const result = traceRays(model({ source: { y: 2, halfAngleDeg: 5, rayCount: 6 }, elements: [lens] }));
  const directions = result.rays.filter(({ collected }) => collected).map(({ points }) => Math.atan(endSlope(points)));
  const halfAngle = (Math.max(...directions) - Math.min(...directions)) / 2;
  close(result.output.focusHalfAngleDeg, halfAngle * 180 / Math.PI);
  close(result.output.focusConeNA, Math.sin(halfAngle));
  assert.ok(result.output.focusConeNA < result.output.na);
  assert.equal(result.output.collectedSolidAngle, undefined);
});

test("a ray-only aperture stop clips at its plane without changing the ideal image location", () => {
  const lens = { id: "lens", type: "thinLens", z: 120, focalLength: 50, diameter: 40 };
  const input = model({ source: { halfAngleDeg: 5, rayCount: 31 }, elements: [lens] });
  const open = traceRays(input).output;
  for (const z of [170, 240]) {
    const stop = { id: 'stop', type: 'apertureStop', z, diameter: 4 };
    const withStop = { ...input, elements: [lens, stop] };
    const stopped = traceRays(withStop);
    const blocked = stopped.rays.filter(({ status }) => status === 'blocked');
    assert.ok(blocked.length > 0);
    assert.equal(stopped.output.blockedByStops, blocked.length);
    for (const { points, collected } of blocked) {
      assert.equal(collected, false);
      close(points.at(-1).z, z);
      assert.ok(Math.abs(points.at(-1).y) > stop.diameter / 2);
    }
    assert.equal(stopped.imagePath, 'lens:+');
    assert.ok(stopped.output.focusConeNA < open.focusConeNA);
    assert.equal(stopped.output.virtual, false);
    close(stopped.output.focusZ, open.focusZ);
    assert.deepEqual(simulateGaussian(withStop), simulateGaussian(input));
  }
});

test("fitting recovers a known target Gaussian waist and preserves the input", () => {
  const lens = { id: "lens", type: "thinLens", z: 120, focalLength: 100 };
  const input = model({ elements: [lens] });
  const targets = simulateGaussian(model({ elements: [{ ...lens, z: 90 }] })).output;
  const result = fitSystem(input, {
    mode: "gaussian", targets,
    variables: [{ id: "lens", field: "z", min: 70, max: 140 }],
  });
  close(result.model.elements[0].z, 90, 0.001);
  close(result.output.positionX, targets.positionX, 0.001);
  close(result.output.waistX, targets.waistX, 0.000001);
  assert.equal(input.elements[0].z, 120);
});

test("Gaussian fitting moves two lenses together and leaves the fixed optic in place", () => {
  const elements = [
    { id: "front", type: "thinLens", z: 70, focalLength: 90 },
    { id: "fixed", type: "window", z: 130, thickness: 4, n: 1.46 },
    { id: "rear", type: "thinLens", z: 200, focalLength: 100 },
  ];
  const input = model({ elements });
  const design = model({ elements: [{ ...elements[0], z: 85 }, elements[1], { ...elements[2], z: 182 }] });
  const { waistX, positionX } = simulateGaussian(design).output;
  const result = fitSystem(input, {
    mode: "gaussian", targets: { waistX, positionX }, minimumAreaOverlap: 1,
    variables: [
      { id: "front", field: "z", min: 60, max: 100 },
      { id: "rear", field: "z", min: 165, max: 215 },
    ],
  });
  assert.equal(result.achieved, true);
  close(result.model.elements[0].z, 85, 0.001);
  close(result.model.elements[2].z, 182, 0.001);
  assert.equal(result.model.elements[1].z, 130);
  assert.deepEqual(input.elements.map(({ z }) => z), [70, 130, 200]);
  close(result.output.positionX, positionX, FIT_POSITION_TOLERANCE_MM);
});

test("Gaussian fitting applies the waist area threshold independently of axial agreement", () => {
  const input = model();
  const variables = [{ id: "source", field: "waistPositionX", min: 0, max: 10 }];
  const targets = { waistX: 0.051, positionX: 3.14159 };
  const options = { mode: "gaussian", targets, variables };
  const fit = fitSystem(input, options);
  close(fit.areaOverlap, (0.05 / 0.051) ** 2);
  close(fit.output.positionX, targets.positionX, FIT_POSITION_TOLERANCE_MM);
  assert.equal(fit.achieved, true);
  assert.equal(fitSystem(input, { ...options, minimumAreaOverlap: 0.99 }).achieved, false);

  const tooFar = fitSystem(input, { ...options, targets: { waistX: 0.05, positionX: 10.01 } });
  assert.equal(tooFar.areaOverlap, 1);
  close(tooFar.positionError, 0.01);
  assert.equal(tooFar.achieved, false);
});

test("ellipse overlap accounts for crossing waist contours and both axial targets", () => {
  const input = model({ source: { elliptical: true, waistY: 0.1, waistPositionY: 2 } });
  const targets = { waistX: 0.1, waistY: 0.05, positionX: 0, positionY: 2 };
  const options = { mode: "gaussian", targets, minimumAreaOverlap: 0.4 };
  const fit = fitSystem(input, options);
  const intersection = Math.atan(0.5);
  close(fit.areaOverlap, intersection / (Math.PI / 2 - intersection));
  assert.equal(fit.achieved, true);
  assert.equal(fitSystem(input, { ...options, targets: { ...targets, positionY: 2.01 } }).achieved, false);
});

test('3D collection matches the solid angle of a circular detector and an equal rear cone', () => {
  const source = { detectorZ: 200, detectorDiameter: 30, rayCount: 31 };
  const input = model({ source });
  const expected = (1 - 200 / Math.hypot(200, 15)) / 2;
  const direct = traceCollection3D(input);
  close(direct.output.collectionEfficiency, expected);
  close(direct.output.rearEfficiency, 0);
  const mirror = { id: 'rear', type: 'reflectingMirror', z: -60, r1: 60, diameter: 120 * Math.sin(Math.atan2(15, 200)) };
  const reflected = traceCollection3D({ ...input, elements: [mirror] });
  close(reflected.output.frontEfficiency, expected);
  close(reflected.output.rearEfficiency, expected);
  close(reflected.output.collectionEfficiency, 2 * expected);
  assert.ok(reflected.rays3D.some((ray) => ray.collected && ray.launchedBackward && Math.abs(ray.points.at(-1).x) > 1));
  assert.ok(reflected.rays.every((ray) => ray.points.every(({ x }) => x === 0)));
});

test('off-axis 3D collection agrees with a separate solid-angle integral over the detector disk', () => {
  const distance = 200;
  const radius = 15;
  const offset = 100;
  const radialSteps = 80;
  const angularSteps = 100;
  const dr = radius / radialSteps;
  const da = 2 * Math.PI / angularSteps;
  let expected = 0;
  for (let i = 0; i < radialSteps; i++) {
    const r = (i + .5) * dr;
    for (let j = 0; j < angularSteps; j++) {
      const azimuth = (j + .5) * da;
      const length = Math.hypot(distance, r * Math.cos(azimuth) - offset, r * Math.sin(azimuth));
      expected += distance * r * dr * da / (4 * Math.PI * length ** 3);
    }
  }
  const result = traceCollection3D(model({ source: { y: offset, detectorZ: distance, detectorDiameter: 2 * radius, rayCount: 41 } }));
  close(result.output.collectionEfficiency, expected, 3e-6);
  assert.ok(result.rays3D.some((ray) => ray.collected && Math.abs(ray.points.at(-1).x) > 1));
  assert.ok(result.rays3D.filter((ray) => ray.collected).every(({ points }) => {
    const point = points.at(-1);
    return point.z === distance && Math.hypot(point.y, point.x) <= radius + 1e-8;
  }));
});

test('a circular stop limits the 3D collection cone', () => {
  const stop = { id: 'stop', type: 'apertureStop', z: 100, diameter: 4 };
  const result = traceCollection3D(model({ source: { detectorZ: 200, detectorDiameter: 30, rayCount: 31 }, elements: [stop] }));
  close(result.output.collectionEfficiency, (1 - 100 / Math.hypot(100, 2)) / 2, 1e-7);
  assert.ok(result.rays3D.some(({ status }) => status === 'blocked'));
});

test('ray optimization moves the mirror and lens to improve collection at a fixed detector', () => {
  const elements = [{ id: 'rear', type: 'reflectingMirror', z: -46, r1: 60, diameter: 20 },
    { id: 'lens', type: 'thinLens', z: 120, diameter: 40, focalLength: 50 },
    { id: 'fixed', type: 'apertureStop', z: 175, diameter: 38 }];
  const input = model({ elements, source: { detectorZ: 240, detectorDiameter: 6, rayCount: 31 } });
  const result = fitSystem(input, { mode: 'ray', variables: [
    { id: 'rear', field: 'z', min: -85, max: -20 }, { id: 'lens', field: 'z', min: 70, max: 150 },
  ] });
  assert.equal(result.achieved, true);
  assert.equal(result.improved, true);
  assert.ok(result.output.collectionEfficiency > 1.5 * result.baseline);
  assert.ok(result.output.rearEfficiency > 0);
  assert.notEqual(result.model.elements[0].z, -46);
  assert.notEqual(result.model.elements[1].z, 120);
  assert.ok(result.model.elements[0].z >= -85 && result.model.elements[0].z <= -20);
  assert.ok(result.model.elements[1].z >= 70 && result.model.elements[1].z <= 150);
  assert.equal(result.model.elements[2].z, 175);
  assert.equal(result.model.source.detectorZ, 240);
  close(traceCollection3D(result.model).output.collectionEfficiency, result.output.collectionEfficiency);
});

test('ray optimization refines an interior maximum at ordinary collection efficiencies', () => {
  const lens = { id: 'lens', type: 'thinLens', z: 120, diameter: 40, focalLength: 50 };
  const input = model({ elements: [lens], source: { detectorZ: 240, detectorDiameter: 2, rayCount: 31 } });
  const efficiencyAt = (z) => traceCollection3D({ ...input, elements: [{ ...lens, z }] }).output.collectionEfficiency;
  const result = fitSystem(input, { mode: 'ray', variables: [{ id: 'lens', field: 'z', min: 67, max: 78 }] });
  assert.equal(result.achieved, true);
  const position = result.model.elements[0].z;
  assert.ok(position > 67 && position < 78);
  assert.ok(result.output.collectionEfficiency < .03);
  assert.ok(result.output.collectionEfficiency >= efficiencyAt(position - .02));
  assert.ok(result.output.collectionEfficiency >= efficiencyAt(position + .02));
});

test('ray optimization honors bounds when the starting position has higher efficiency outside them', () => {
  const lens = { id: 'lens', type: 'thinLens', z: 71.2, diameter: 40, focalLength: 50 };
  const input = model({ elements: [lens], source: { detectorZ: 240, detectorDiameter: 2, rayCount: 31 } });
  const result = fitSystem(input, { mode: 'ray', variables: [{ id: 'lens', field: 'z', min: 80, max: 90 }] });
  assert.equal(result.achieved, true);
  assert.equal(result.changed, true);
  assert.equal(result.improved, false);
  assert.equal(result.model.elements[0].z, 80);
  assert.ok(result.output.collectionEfficiency < result.baseline);
});

test('ray optimization resolves a narrow feasible gap without requiring unrelated skipped optics', () => {
  const lens = { id: 'lens', type: 'thinLens', z: 80, diameter: 40, focalLength: 50 };
  const before = { id: 'before', type: 'window', z: 99, thickness: 21.00003, n: 1.46, diameter: 40 };
  const after = { ...before, id: 'after', z: 120.00009, thickness: 12 };
  const unused = { ...lens, id: 'unused', z: 520 };
  const input = model({ elements: [lens, before, after, unused], source: { detectorZ: 240, detectorDiameter: 2 } });
  assert.match(traceCollection3D(input).warnings.join(' '), /beyond the end.*was skipped/);
  const result = fitSystem(input, { mode: 'ray', variables: [{ id: 'lens', field: 'z', min: 110, max: 130 }] });
  assert.equal(result.achieved, true);
  const position = result.model.elements[0].z;
  assert.ok(position >= before.z + before.thickness && position <= after.z);
  assert.ok(result.output.collectionEfficiency > 0);
  assert.equal(result.model.elements.at(-1).z, unused.z);
});

test('zero efficiency is a successful optimization when every feasible position blocks collection', () => {
  const input = model({ elements: [{ id: 'stop', type: 'apertureStop', z: 100, diameter: .01 }],
    source: { y: 20, detectorZ: 200, detectorDiameter: .01 } });
  const result = fitSystem(input, { mode: 'ray', variables: [{ id: 'stop', field: 'z', min: 95, max: 105 }] });
  assert.equal(result.achieved, true);
  assert.equal(result.changed, false);
  assert.equal(result.output.collectionEfficiency, 0);
});

test("vignetted rays and geometrically invalid elements report their outcome", () => {
  const small = { id: "pinhole", type: "thinLens", z: 100, focalLength: 50, diameter: 0.1 };
  const invalid = { type: "biConvex", z: 120, r1: 10, r2: -10, diameter: 60 };
  const result = traceRays(model({ elements: [small, invalid] }));
  assert.equal(result.output.transmitted, 1);
  assert.equal(result.output.focusZ, null);
  assert.equal(result.output.na, null);
  assert.equal(result.rays.filter(({ status }) => status === "clipped").length, 2);
  assert.ok(result.warnings.some((warning) => warning.includes("invalid geometry")));
});

test("a source at the rear vertex starts in the exterior medium", () => {
  const window = { type: "window", z: 20, thickness: 5, n: 1.5 };
  const setup = model({ elements: [window], source: { z: 25, waistPositionX: 25 } });
  assert.equal(traceRays(setup).output.transmitted, 3);
  close(simulateGaussian(setup).output.positionX, 25);
});
