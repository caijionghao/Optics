import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject, readProject } from './project.mjs';
import { focalLength, materialIndex, radiiForFocus } from './prescription.mjs';
import { simulateGaussian, traceRays } from './physics.mjs';

const near = (a, b, delta = 1e-8) => assert.ok(Math.abs(a - b) < delta, `${a} vs ${b}`);

test('catalog glass indices disperse with vacuum wavelength and respect their tabulated range', () => {
  near(materialIndex({ material: 'nbk7' }, 587.6), 1.5167984, 1e-6);
  near(materialIndex({ material: 'uvfs' }, 587.6), 1.45846, 1e-5);
  assert.ok(materialIndex({ material: 'nsf11' }, 532) > materialIndex({ material: 'nsf11' }, 1064));
  assert.equal(materialIndex({ material: 'nbk7' }, 280), null);
  assert.equal(materialIndex({ n: 1.4 }, 280), 1.4);
});

test('effective focal lengths derive thick lens radii and keep the chosen surface', () => {
  const model = defaultProject();
  const element = model.elements[2];
  element.material = 'nbk7';
  const radii = radiiForFocus(model, element, 'X', 80);
  near(radii.r1, -radii.r2);
  Object.assign(element, radii);
  near(focalLength(model, element), 80);
  element.radiusHold = 'front';
  const revised = radiiForFocus(model, element, 'X', 72);
  near(revised.r1, radii.r1);
  Object.assign(element, revised);
  near(focalLength(model, element), 72);
  const plano = model.elements[0];
  const planar = radiiForFocus(model, plano, 'X', 120);
  assert.ok(planar.r2 === 0);
  near(planar.r1, (plano.n - model.mediumN) * 120);
  const mirror = { type: 'mirror', r1: -200 };
  near(focalLength(model, mirror), 100);
  assert.deepEqual(radiiForFocus(model, mirror, 'X', 75), { r1: -150 });
});

test('elliptical optics drive separate Gaussian and ray focal behavior', () => {
  const system = defaultProject();
  Object.assign(system.source, { elliptical: true, waistY: system.source.waistX, halfAngleDeg: 4 });
  const symmetric = simulateGaussian(system);
  near(symmetric.output.positionX, symmetric.output.positionY);
  const lens = system.elements.at(-1);
  lens.r1Y = 130;
  lens.r2Y = -130;
  const dual = simulateGaussian(system);
  near(dual.output.positionX, symmetric.output.positionX);
  assert.ok(Math.abs(dual.output.waistY - dual.output.waistX) > 0.02);
  const reference = { ...system, source: { ...system.source, elliptical: false },
    elements: system.elements.map((element) => element === lens ? { ...lens, r1: lens.r1Y, r2: lens.r2Y } : element) };
  near(dual.output.positionY, simulateGaussian(reference).output.positionX);
  const ray = traceRays(system);
  assert.equal(ray.raysY.filter((sample) => !sample.launchedBackward).length, system.source.rayCount);
  assert.ok(Math.abs(ray.output.focusZ - ray.outputY.focusZ) > 5);

  const reopened = readProject({ format: 'optics-workbench', version: 1, system });
  assert.equal(reopened.elements.at(-1).r1Y, 130);
  near(simulateGaussian(reopened).output.positionY, dual.output.positionY);
});

test('opening an earlier prescription makes reflecting mirrors front-facing and moves misplaced ones behind the source', () => {
  const system = defaultProject();
  system.source.z = 20;
  system.elements = [
    { id: 'existing', type: 'reflectingMirror', z: -40, r1: 125 },
    { id: 'misplaced', type: 'reflectingMirror', z: 35, r1: -90, r1Y: 0, incidenceDeg: 45 },
    { id: 'steering', type: 'steeringMirror', z: 60, r1: -90, incidenceDeg: 45 },
  ];
  const reopened = readProject({ format: 'optics-workbench', version: 1, system });
  const [existing, migrated, steering] = reopened.elements;
  assert.equal(existing.z, -40);
  assert.equal(existing.r1, 125);
  assert.ok(migrated.z < existing.z);
  assert.equal(migrated.r1, 90);
  assert.equal(migrated.r1Y, 90);
  assert.equal(migrated.incidenceDeg, undefined);
  assert.equal(steering.incidenceDeg, 45);
});
