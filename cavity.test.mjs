import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultCavity, cavityOptic, solveCavity, fitCavity, readCavity, cavityPlate } from './cavity.mjs';

function close(a, b, tolerance = 1e-8) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
}
function symmetric() {
  const model = defaultCavity();
  model.elements.splice(1, 1);
  return model;
}

test('symmetric standing cavity reproduces g stability, waist, end wavefront and periodic q', () => {
  const model = symmetric();
  const result = solveCavity(model);
  const L = model.length,
    R = model.elements[0].radius;
  const rayleigh = Math.sqrt((L / 2) * (R - L / 2));
  assert.equal(result.length, 2 * L);
  for (const axis of Object.values(result.axes)) {
    assert.equal(axis.stable, true);
    close(axis.trace, 2 * (1 - L / R) ** 2 - 1);
    assert.deepEqual(
      axis.waists.map((w) => Math.round(w.z)),
      [100, 300],
    );
    close(axis.waists[0].w, 1000 * Math.sqrt((rayleigh * model.wavelength * 1e-6) / Math.PI));
    close(axis.samples[0].curvature, -1 / R);
    axis.start.forEach((v, i) => close(v, axis.end[i]));
  }
});

test('Brewster faces expand the internal T radius and give L/n³ and L/n effective lengths', () => {
  const model = defaultCavity();
  const crystal = model.elements[1],
    n = crystal.index;
  const { axes } = solveCavity(model, true, 100);
  for (const [name, exponent] of [
    ['T', 3],
    ['S', 1],
  ]) {
    const axis = axes[name];
    const effective = model.length - crystal.length + crystal.length / n ** exponent;
    close(axis.trace, 2 * (1 - effective / 300) ** 2 - 1);
    const faces = axis.samples.filter((p) => p.z === crystal.z);
    close(faces.at(-1).w / faces[0].w, name === 'T' ? n : 1);
    close(axis.waists[0].z, 100);
    assert.equal(axis.waists[0].n, n);
    assert.equal(axis.probe.n, n);
    close(axis.probe.w, axis.waists[0].w);
    close(axis.probe.curvature, 0);
    close(axis.samples.find((p) => Math.abs(p.z - 100) < 1e-8).curvature, 0);
  }
  crystal.type = 'crystal';
  crystal.angle = (Math.atan(n) * 180) / Math.PI;
  close(solveCavity(model).axes.T.trace, axes.T.trace);
});

test('mirrors act once in a ring and a tilted cylinder focuses only its selected axis', () => {
  const model = symmetric();
  model.trip = 'ring';
  model.elements = [cavityOptic('flat', 0), cavityOptic('cylinderT', 75), cavityOptic('flat', 140)];
  model.elements[1].angle = 45;
  for (const active of ['T', 'S']) {
    model.elements[1].type = 'cylinder' + active;
    const result = solveCavity(model);
    assert.equal(result.length, 200);
    assert.equal(result.error, '');
    const cos = Math.cos(Math.PI / 4);
    close(result.axes[active].trace, 1 - (200 / 300) * (active === 'T' ? 1 / cos : cos));
    assert.equal(result.axes[active].stable, true);
    const other = result.axes[active === 'T' ? 'S' : 'T'];
    close(other.trace, 1);
    assert.equal(other.stable, false);
    assert.ok(other.samples.length > 10);
  }
});

test('missing end mirror, unstable cavity and overlapping optics retain preview propagation', () => {
  const model = symmetric();
  model.elements.pop();
  let r = solveCavity(model);
  assert.match(r.error, /mirror at 0/);
  assert.ok(r.axes.T.samples.length);
  model.elements.push({ ...cavityOptic('mirror', 200), radius: -100 });
  assert.equal(solveCavity(model).axes.S.stable, false);
  model.elements.push(cavityOptic('crystal', 190));
  r = solveCavity(model);
  assert.match(r.error, /overlapping/);
  assert.equal(r.axes.S.samples.at(-1).z, 200);
});

test('bounded waist fit moves end mirror and never applies an unreachable target', () => {
  const model = symmetric(),
    original = structuredClone(model);
  const goal = { ...model, length: 180, elements: [model.elements[0], { ...model.elements[1], z: 180 }] };
  const waist = solveCavity(goal).axes.T.waists[0];
  const target = { z: waist.z, T: waist.w, S: waist.w, dz: 0.002, dw: 0.02 };
  const variables = [{ index: 1, min: 170, max: 215 }];
  const fitted = fitCavity(model, variables, target);
  assert.ok(fitted);
  close(fitted.elements[1].z, 180, 0.004);
  assert.equal(fitted.length, fitted.elements[1].z);
  assert.equal(fitCavity(model, variables, { ...target, z: 999 }), null);
  assert.deepEqual(model, original);
  assert.deepEqual(readCavity(JSON.parse(JSON.stringify(fitted))), fitted);
});

test('three equal ring arms have three distinct waist positions per circuit', () => {
  const model = {
    ...symmetric(),
    trip: 'ring',
    length: 300,
    elements: [0, 100, 200].map((z) => cavityOptic('mirror', z)),
  };
  const r = solveCavity(model);
  assert.equal(r.error, '');
  for (const a of Object.values(r.axes)) {
    assert.equal(a.stable, true);
    assert.deepEqual(
      a.waists.map((w) => Math.round(w.z)),
      [50, 150, 250],
    );
    close(a.start[0], a.end[0]);
    close(a.start[1], a.end[1]);
  }
  model.elements[2].z = 125;
  assert.match(solveCavity(model).error, /longest leg/);
});

test('Brewster angle follows material dispersion while a physical cut stays fixed', () => {
  const optic = { ...cavityOptic('brewster', 90), material: 'bbo' };
  const green = cavityPlate(optic, 532);
  const infrared = cavityPlate(optic, 1064);
  assert.ok(green.n > infrared.n);
  assert.ok(green.brewster > infrared.brewster);
  close(infrared.incidence + infrared.refraction, 90);
  close(Math.tan((green.brewster * Math.PI) / 180), green.n);
  optic.cut = infrared.refraction;
  const fixed = cavityPlate(optic, 532);
  close(fixed.refraction, optic.cut);
  close(Math.sin((fixed.incidence * Math.PI) / 180), fixed.n * Math.sin((optic.cut * Math.PI) / 180));
  assert.notEqual(fixed.incidence, fixed.brewster);
  assert.match(cavityPlate(optic, 100).error, /no supported index/);
});

test('tilted plane-parallel window uses its normal thickness and selected incidence plane', () => {
  const model = symmetric();
  const window = cavityOptic('window', 90);
  model.elements.push(window);
  const plate = cavityPlate(window, model.wavelength);
  close(plate.length * Math.cos((plate.refraction * Math.PI) / 180), window.length);
  const { axes: horizontal } = solveCavity(model, true, 91);
  for (const [axis, m] of [
    ['T', plate.magnification],
    ['S', 1],
  ]) {
    const gap = model.length - plate.length + plate.length / (plate.n * m ** 2);
    close(horizontal[axis].trace, 2 * (1 - gap / 300) ** 2 - 1);
    close(horizontal[axis].probe.n, plate.n);
    horizontal[axis].start.forEach((value, i) => close(value, horizontal[axis].end[i]));
  }
  window.plane = 'S';
  const { axes: vertical } = solveCavity(model);
  close(horizontal.T.trace, vertical.S.trace);
  close(horizontal.S.trace, vertical.T.trace);
  assert.deepEqual(readCavity(JSON.parse(JSON.stringify(model))), model);
});

test('older cavity prescriptions retain the constant index and automatic Brewster angle', () => {
  const model = defaultCavity();
  const original = solveCavity(model);
  for (const optic of model.elements) {
    delete optic.material;
    delete optic.plane;
    delete optic.cut;
  }
  assert.deepEqual(solveCavity(readCavity(model)), original);
  const air = symmetric();
  const waist = solveCavity(air).axes.T.waists[0].w;
  air.wavelength /= 2;
  close(solveCavity(air).axes.T.waists[0].w, waist / Math.sqrt(2));
});
