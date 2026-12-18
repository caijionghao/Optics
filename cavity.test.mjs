import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultCavity, cavityOptic, solveCavity, fitCavity, readCavity, moveOptics, cavityPlate, designMirrors, designWithPlateRotation, suggestStability, referenceCavity, ringPreset, returnLeg, suggestSpacing } from './cavity.mjs';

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

test('bench view shows one standing-wave pass but uses the same round-trip mode', () => {
  const model = defaultCavity();
  const full = solveCavity(model);
  const bench = solveCavity(model, true, model.length, { benchOnly: true });
  assert.equal(bench.length, full.length);
  assert.equal(bench.regions.length, 1);
  assert.equal(full.regions.length, 2);
  assert.equal(bench.regions[0].type, 'brewster');
  for (const axis of ['T', 'S']) {
    assert.equal(bench.axes[axis].trace, full.axes[axis].trace);
    assert.deepEqual(bench.axes[axis].end, full.axes[axis].end);
    assert.equal(bench.axes[axis].waists.length, 1);
    const atMirror = bench.axes[axis].samples.filter((p) => p.z === model.length);
    assert.equal(atMirror.length, 1);
    close(bench.axes[axis].probe.curvature, atMirror[0].curvature);
    close(bench.regions[0].midpointRadii[axis], bench.axes[axis].waists[0].w);
  }
  assert.equal(solveCavity(model, true, 300, { benchOnly: true }).axes.T.probe, null);

  const ring = {
    ...model,
    trip: 'ring',
    length: 300,
    elements: [0, 100, 200].map((z) => cavityOptic('mirror', z)),
  };
  assert.deepEqual(solveCavity(ring, true, 275, { benchOnly: true }), solveCavity(ring, true, 275));
});

test('each transmitting optic reports index and beam radii at its midpoint', () => {
  const model = defaultCavity();
  model.elements.push(cavityOptic('window', 50));
  const results = [532, 1064].map((wavelength) => {
    const design = { ...model, wavelength };
    const plotted = solveCavity(design, true, NaN, { benchOnly: true });
    assert.deepEqual(
      plotted.regions.map((r) => r.type),
      ['window', 'brewster'],
    );
    for (const region of plotted.regions) {
      const probe = solveCavity(design, true, (region.start + region.end) / 2, { benchOnly: true });
      for (const axis of ['T', 'S']) {
        assert.equal(probe.axes[axis].probe.n, region.n);
        assert.equal(probe.axes[axis].probe.medium, region.type);
        close(probe.axes[axis].probe.w, region.midpointRadii[axis]);
      }
    }
    return plotted;
  });
  assert.notEqual(results[0].regions[0].n, results[1].regions[0].n);
  assert.notEqual(results[0].regions[0].midpointRadii.T, results[1].regions[0].midpointRadii.T);
});

test('standing-wave mirrors keep their roles through repeated moves and length edits', () => {
  const model = symmetric();
  model.elements.push(cavityOptic('mirror', 100));
  const move = (m, i, z) => moveOptics(m, new Map([[i, z]]));
  const near = move(model, 2, 199.9);
  for (const z of [200, 201, 230, 0, -1]) assert.equal(move(near, 2, z), null);
  assert.equal(move(near, 0, 5), null);
  assert.equal(move(near, 1, 199.9), null);
  assert.equal(move(near, 1, 180), null);
  const longer = move(near, 1, 220);
  assert.equal(longer.length, 220);
  assert.deepEqual(longer.elements.map((e) => e.z), [0, 220, 199.9]);
  assert.equal(solveCavity(longer).error, '');
  assert.equal(move(defaultCavity(), 2, 105), null); // Would cut through the crystal.
});

test('legacy projects infer endpoints once and ring mirrors can move freely', () => {
  const legacy = symmetric();
  legacy.elements.reverse();
  for (const e of legacy.elements) delete e.role;
  legacy.elements.push(cavityOptic('flat', 120));
  const model = readCavity(legacy);
  assert.deepEqual(model.elements.map((e) => e.role), ['end', 'start', undefined]);
  assert.deepEqual(readCavity(JSON.parse(JSON.stringify(model))), model);
  const ring = readCavity({ ...model, trip: 'ring' });
  assert.ok(ring.elements.every((e) => !e.role));
  const moved = moveOptics(ring, new Map([[0, 170], [1, 40]]));
  assert.equal(moved.length, 200);
  assert.equal(solveCavity(moved).error, '');
  model.elements[0].z = 120;
  model.elements[2].z = 200;
  assert.throws(() => readCavity(model), /end mirror/);
  assert.match(solveCavity(model).error, /end mirror/);
});

test('interior plane and spherical mirrors have zero and thin-lens power on both passes', () => {
  const model = symmetric();
  const bare = solveCavity(model);
  model.elements.push(cavityOptic('flat', 70));
  const plane = solveCavity(model);
  assert.equal(plane.error, '');
  assert.deepEqual(plane.stations.map((s) => s.z), [0, 70, 200, 330]);
  model.elements[2].type = 'mirror';
  model.elements[2].radius = 800;
  const curved = solveCavity(model);
  model.elements[2] = { ...cavityOptic('lens', 70), focal: 400 };
  const lens = solveCavity(model);
  for (const axis of ['T', 'S']) {
    close(plane.axes[axis].trace, bare.axes[axis].trace);
    assert.deepEqual(curved.axes[axis], lens.axes[axis]);
  }
});

function checkDesign(model) {
  assert.ok(model);
  assert.deepEqual(readCavity(JSON.parse(JSON.stringify(model))), model);
  const result = solveCavity(model, false, NaN, { benchOnly: true });
  assert.equal(result.error, '');
  for (const axis of Object.values(result.axes)) {
    assert.ok(axis.stable);
    close(axis.start[0], axis.end[0], 1e-6);
    close(axis.start[1], axis.end[1], 1e-6);
  }
  return result.axes;
}

test('direct mirror design matches an off-centre air waist and a waist on a plane mirror', () => {
  const model = symmetric();
  for (const z of [0, 65, 200]) {
    const target = { z, T: 120, S: 120, dz: 1e-6, dw: 1e-6 };
    const trial = designMirrors(model, target);
    const axes = checkDesign(trial);
    const zr = Math.PI * 120 ** 2 / model.wavelength;
    for (const e of trial.elements) {
      const d = Math.abs(e.z - z);
      if (d) close(e.radius, d + zr * zr / d);
      else assert.equal(e.type, 'flat');
    }
    for (const a of Object.values(axes)) {
      close(a.waists[0].w, 120);
      close(a.waists[0].z, z);
    }
  }
});

test('direct design handles crystal magnification and rejects unstable or conflicting targets', () => {
  const model = defaultCavity();
  const target = { z: 100, T: 200, dz: 1, dw: 2 };
  const axes = checkDesign(designMirrors(model, target));
  close(axes.T.waists[0].w, 200);
  close(axes.T.waists[0].z, 100);
  assert.equal(designMirrors(model, { ...target, T: 100 }), null);
  assert.equal(designMirrors(model, { ...target, S: 200 }), null);
  assert.equal(designMirrors(model, { ...target, z: 300 }), null);
  assert.throws(() => designMirrors(model, { ...target, dw: 0 }), /tolerance/);
  assert.deepEqual(model, defaultCavity());
});

test('stability search respects bounded travel, including impossible travel', () => {
  const model = symmetric();
  model.elements[0].type = 'flat';
  model.elements[1].radius = 150;
  const before = structuredClone(model);
  assert.equal(suggestStability(model, [{ index: 1, min: 160, max: 200 }]), null);
  const trial = suggestStability(model, [{ index: 1, min: 70, max: 80 }]);
  checkDesign(trial);
  assert.ok(trial.length >= 70 && trial.length <= 80);
  assert.equal(trial.elements[1].radius, 150);
  assert.deepEqual(model, before);
});

test('repair missing mirrors, plane cavities and invalid rings, and isolate replacement designs', () => {
  const empty = { ...defaultCavity(), elements: [] };
  for (const trip of ['standing', 'ring']) {
    const model = { ...empty, trip };
    checkDesign(suggestStability(model));
    checkDesign(referenceCavity(model));
    assert.deepEqual(model.elements, []);
  }
  const plane = symmetric();
  for (const e of plane.elements) e.type = 'flat';
  checkDesign(suggestStability(plane));
  const invalid = defaultCavity();
  invalid.elements[1].length = 999;
  assert.equal(suggestStability(invalid), null);
  checkDesign(referenceCavity(invalid));
  assert.equal(invalid.elements[1].length, 999);
});

test('recover unstable and overlapping layouts across a 750-case standing and ring sweep', () => {
  const counts = { stable: 0, unstable: 0, invalid: 0 };
  for (const trip of ['standing', 'ring'])
    for (const type of ['mirror', 'flat', 'cylinderT', 'cylinderS', 'lens'])
      for (const z of [15, 45, 95, 135, 180])
        for (const angle of [0, 45, 75])
          for (const radius of [-100, 20, 100, 300, 800]) {
            const model = defaultCavity();
            if (trip === 'ring') {
              model.trip = trip;
              model.length = 300;
              model.elements = [cavityOptic('mirror', 0), cavityOptic('flat', 100), cavityOptic('flat', 200)];
            }
            model.elements.push({ ...cavityOptic(type, z), angle, radius, focal: radius / 2 });
            const result = solveCavity(model, false);
            if (result.axes.T.stable && result.axes.S.stable) {
              counts.stable++;
              continue;
            }
            counts[result.error ? 'invalid' : 'unstable']++;
            const before = structuredClone(model);
            const trial = suggestStability(model);
            checkDesign(trial);
            assert.equal(trial.elements.length, model.elements.length);
            assert.deepEqual(model, before);
          }
  assert.deepEqual(counts, { stable: 296, unstable: 379, invalid: 75 });
});

test('rotating one plate can recover a tight waist while keeping the orthogonal mode stable', () => {
  for (const fold of [false, true]) {
    const model = defaultCavity();
    if (fold) model.elements.push(cavityOptic('mirror', 50));
    for (const T of [50, 100, 150, 200, 250, 300, 350, 400]) {
      const target = { z: 100, T, dz: 1, dw: 2 };
      const trial = designMirrors(model, target) ?? designWithPlateRotation(model, target);
      const axes = checkDesign(trial);
      assert.ok(axes.T.waists.some((w) => Math.abs(w.w - T) < 1e-6 && Math.abs(w.z - 100) < 1e-6));
      assert.equal(model.elements[1].plane, 'T');
    }
  }
});

for (const kind of ['triangle', 'bowtie']) {
  test(kind + ' closes geometrically and recovers from plane folds at fixed locations', () => {
    const model = ringPreset(defaultCavity(), kind);
    const points = kind === 'triangle'
      ? [[0, 0], [200, 0], [100, Math.sqrt(150 ** 2 - 100 ** 2)]]
      : [[0, 0], [200, 0], [0, 60], [200, 60]];
    let distance = 0;
    for (const [i, [x, y]] of points.entries()) {
      const [a, b] = points[(i + points.length - 1) % points.length];
      const [c, d] = points[(i + 1) % points.length];
      const cos = ((a-x)*(c-x) + (b-y)*(d-y)) / (Math.hypot(a-x, b-y) * Math.hypot(c-x, d-y));
      close(model.elements[i].angle, Math.acos(cos) * 90 / Math.PI);
      close(model.elements[i].z, distance);
      distance += Math.hypot(c-x, d-y);
    }
    close(distance, model.length);
    checkDesign(model);
    for (const e of model.elements) e.type = 'flat';
    assert.equal(solveCavity(model, false).axes.T.stable, false);
    const repaired = suggestStability(model);
    checkDesign(repaired);
    assert.deepEqual(repaired.elements.map((e) => e.z), model.elements.map((e) => e.z));
  });

  test(kind + ' fits single and simultaneous waists, including the return leg and a crystal', () => {
    const model = ringPreset(defaultCavity(), kind);
    const target = { z: 100, dz: 1, dw: 2, T: 200 };
    function verify(request) {
      const before = structuredClone(model);
      const trial = designMirrors(model, request);
      const axes = checkDesign(trial);
      assert.deepEqual(model, before);
      assert.equal(trial.elements.length, model.elements.length);
      for (const [i, e] of trial.elements.entries()) {
        assert.equal(e.angle, model.elements[i].angle);
        assert.equal(e.z, model.elements[i].z);
        if (request.keepPlanes && model.elements[i].type === 'flat') assert.equal(e.type, 'flat');
      }
      for (const a of ['T', 'S']) {
        if (request[a] == null) continue;
        assert.ok(axes[a].waists.some((w) =>
          Math.abs(w.z - request.z) <= request.dz && Math.abs(w.w - request[a]) <= request.dw));
      }
    }
    for (const T of [50, 100, 150, 200, 250, 300, 350, 400]) verify({ ...target, T });
    verify({ ...target, S: 200 });
    verify({ ...target, T: null, S: 200 });
    verify({ ...target, z: model.length - 1 });
    verify({ ...target, T: 50, keepPlanes: true });
    assert.equal(designMirrors(model, { ...target, keepPlanes: true }), null);
    assert.equal(designMirrors(model, { ...target, z: model.length + 1 }), null);
    model.elements.push(cavityOptic('brewster', 90));
    verify(target);
  });
}

test('custom rings with five, six and eight mirrors solve independently of array order', () => {
  for (const n of [5, 6, 8]) {
    const elements = Array.from({ length: n }, (_, i) => ({
      ...cavityOptic('flat', 100 * i), angle: 90 - 180 / n,
    })).reverse();
    const model = { ...defaultCavity(), trip: 'ring', length: 100 * n, elements };
    const trial = designMirrors(model, { T: 200, z: 50, dz: 1, dw: 2 });
    const axes = checkDesign(trial);
    assert.deepEqual(trial.elements.map((e) => e.z), elements.map((e) => e.z));
    assert.ok(axes.T.waists.some((w) => Math.abs(w.z - 50) <= 1 && Math.abs(w.w - 200) <= 2));
  }
});

test('return leg wraps at the bench origin and ignores intervening transmitting optics', () => {
  const ring = ringPreset(defaultCavity(), 'bowtie');
  const leg = returnLeg(ring);
  close(leg.length, Math.hypot(200, 60));
  close(leg.midpoint, ring.length - leg.length / 2);
  assert.deepEqual(leg.spans, [[ring.elements[3].z, ring.length]]);
  assert.equal(returnLeg(defaultCavity()), null);
  ring.elements.reverse();
  ring.elements.forEach((e) => e.z += 150);
  ring.elements.push(cavityOptic('lens', 10));
  const split = returnLeg(ring);
  assert.deepEqual(split.spans, [[ring.elements[0].z, ring.length], [0, 150]]);
  close(split.midpoint, 150 - leg.length / 2);
  close(split.length, leg.length);
  assert.equal(split.first, 3);
  assert.equal(split.last, 0);
});

test('spacing alternatives meet the specified absolute waist and preserve plane folds', () => {
  for (const kind of ['standing', 'triangle', 'bowtie']) {
    const model = kind === 'standing' ? defaultCavity() : ringPreset(defaultCavity(), kind);
    const target = { z: 100, T: kind === 'standing' ? 100 : 200, dz: 1, dw: 2, keepPlanes: true };
    const before = structuredClone(model);
    assert.equal(designMirrors(model, target), null);
    const candidate = suggestSpacing(model, target);
    const axes = checkDesign(candidate);
    assert.ok(axes.T.waists.some(w => Math.abs(w.z - target.z) <= 1 && Math.abs(w.w - target.T) <= 2));
    assert.notEqual(candidate.length, model.length);
    assert.deepEqual(model, before);
    for (const [i, e] of model.elements.entries()) {
      if (e.type === 'flat') assert.equal(candidate.elements[i].type, 'flat');
      close(candidate.elements[i].z / candidate.length, e.z / model.length);
    }
  }
  assert.equal(suggestSpacing(defaultCavity(), { T: 200, S: 500, z: 100, dz: 0.001, dw: 0.001 }), null);
});
