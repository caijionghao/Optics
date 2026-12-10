import assert from "node:assert/strict";
import test from "node:test";
import { fitSystem, simulateGaussian, surfaceSag, traceRays } from "./physics.mjs";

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
  assert.deepEqual(tir.rays.map(({ status }) => status), ["tir", "transmitted", "tir"]);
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

test("a concave mirror traces back along the bench to its finite conjugate", () => {
  const mirror = { type: "mirror", z: 180, r1: -120, diameter: 20 };
  const result = traceRays(model({ elements: [mirror], source: { halfAngleDeg: 0.01 } }));
  close(result.output.focusZ, 90, 0.002);
  assert.equal(result.output.virtual, false);
  assert.equal(result.rays.at(-1).points.at(-1).z, 0);
  const gaussian = simulateGaussian(model({ elements: [mirror] }));
  assert.ok(gaussian.samples.some(({ branch }) => branch === 1));
  assert.equal(gaussian.samples.at(-1).z, 0);
});

test("focus and NA agree with the known ideal thin-lens ray slopes", () => {
  const angle = 2 * Math.PI / 180;
  const lens = { type: "thinLens", z: 150, focalLength: 100, diameter: 25.4 };
  const result = traceRays(model({ elements: [lens], source: { halfAngleDeg: 2 } }));
  const imageSlope = Math.tan(angle) * (1 - 150 / 100);
  close(result.output.focusZ, 450);
  close(result.output.na, Math.sin(Math.atan(Math.abs(imageSlope))));
  close(result.output.rms, 0);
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

test("ray fitting recovers a known focus/NA pair and respects fixed bounds", () => {
  const lens = { id: "lens", type: "thinLens", z: 120, focalLength: 50 };
  const input = model({ elements: [lens] });
  const targets = traceRays(model({ elements: [{ ...lens, z: 85 }] })).output;
  const result = fitSystem(input, {
    mode: "ray", targets,
    variables: [{ id: "lens", field: "z", min: 65, max: 130 }],
  });
  close(result.model.elements[0].z, 85, 0.001);
  close(result.output.focusZ, targets.focusZ, 0.001);
  close(result.output.na, targets.na, 0.000001);
  const constrained = fitSystem(input, {
    mode: "ray", targets,
    variables: [{ id: "lens", field: "z", min: 90, max: 100 }],
  });
  assert.equal(constrained.model.elements[0].z, 90);
  assert.ok(constrained.score > 0.01);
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
