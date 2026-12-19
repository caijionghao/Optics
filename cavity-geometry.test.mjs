import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cavityOptic, defaultCavity, linkCavity, changeCavityTrip, readCavity,
  ringPreset, moveOptics, solveCavity, stations, reflectAt, referenceCavity,
} from './cavity.mjs';
import { evaluateLayout, cavityChecks } from './cavity-layout.mjs';

const triangle = () => linkCavity(ringPreset(defaultCavity(), 'triangle'));
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-7, `${a} vs ${b}`);
const summary = (m) => cavityChecks(solveCavity(m));
function checkLinked(m) {
  const sol = solveCavity(m);
  assert.equal(sol.geometry.error, '');
  const mirrors = stations(m);
  assert.equal(m.layout.length, mirrors.length);
  mirrors.forEach((e, i) => near(e.angle, reflectAt(m.layout, i, m.trip === 'ring').angle));
  const xy = evaluateLayout(m, m.layout);
  assert.equal(xy.error, '');
  near(xy.trial.length, m.length);
  xy.trial.elements.forEach((e, i) => near(e.z, m.elements[i].z));
  for (const axis of ['T', 'S']) near(xy.solution.axes[axis].trace, sol.axes[axis].trace);
}

test('adding a flat to the triangular ring refolds all four mirrors before solving', () => {
  const before = triangle();
  const m = linkCavity({ ...before, elements: [...before.elements, cavityOptic('flat', 100)] });
  checkLinked(m);
  near(m.elements[3].angle, 56.309932474);
  near(m.elements[0].angle, 45);
  near(m.elements[1].angle, 45);
  near(m.elements[2].angle, 33.690067526);
  const r = solveCavity(m);
  near(r.axes.T.trace, -0.1742135624);
  near(r.axes.S.trace, 0.3528932188);
  assert.doesNotMatch(cavityChecks(r), /c-error|c-warning/);
  assert.equal(before.elements.length, 3);
  assert.notEqual(solveCavity(before).axes.T.waists[0].w, r.axes.T.waists[0].w);
});

test('a zero-degree interior fold can fail geometry with both 1D axes inside the band', () => {
  const m = triangle();
  m.elements[2].angle = 0;
  const loaded = linkCavity(readCavity(m), { keepAngles: true });
  const r = solveCavity(loaded);
  assert.ok(r.geometry.mismatch);
  assert.ok(r.axes.T.matrixStable && r.axes.S.matrixStable);
  assert.ok(!r.axes.T.stable && !r.axes.S.stable);
  const result = cavityChecks(r);
  assert.match(result, /c-error" data-check="geometry"/);
  assert.match(result, /Mirror 3.*0° fold sends the beam back/);
  assert.match(result, /1D only/);
  assert.doesNotMatch(result, /Stability warning|Stable on both/);
  checkLinked(linkCavity(loaded));
  assert.equal(loaded.elements[2].angle, 0);
});

test('a closed path with no focusing shows only the yellow stability warning, including in 2D', () => {
  const m = triangle();
  m.elements.forEach((e) => { e.type = 'flat'; });
  const result = evaluateLayout(m, m.layout);
  assert.equal(result.error, '');
  assert.match(summary(m), /c-warning" data-check="stability"/);
  assert.match(cavityChecks(result.solution), /Unstable on T and S/);
  assert.doesNotMatch(summary(m), /Geometry error|Not evaluated/);
  checkLinked(referenceCavity(m));
});

test('geometry appears first while a separate stability failure is still visible', () => {
  const m = triangle();
  m.elements.forEach((e) => { e.type = 'flat'; });
  m.elements[1].z = 260;
  const r = solveCavity(m);
  assert.ok(r.traceAvailable);
  assert.match(cavityChecks(r), /Geometry error[\s\S]*longest leg[\s\S]*Stability warning[\s\S]*1D only/);
  assert.doesNotMatch(cavityChecks(r), /Not evaluated/);
});

test('incomplete and overlapping prescriptions have no stability verdict', () => {
  const m = defaultCavity();
  const testMissing = (m) => {
    assert.match(summary(m), /Geometry error[\s\S]*Not evaluated/);
    assert.doesNotMatch(summary(m), /Half traces|Unstable|Stable on both/);
  };
  m.elements.pop();
  testMissing(m);
  const ring = triangle();
  ring.elements.pop();
  testMissing(ring);
  const overlap = linkCavity(defaultCavity());
  overlap.elements.push(cavityOptic('lens', 95));
  testMissing(overlap);
});

test('unsupported index prevents a stability test without creating a spurious geometry error', () => {
  const m = defaultCavity();
  m.elements[1].material = 'uvfs';
  m.wavelength = 1;
  assert.match(summary(m), /Not evaluated.*material/);
  assert.doesNotMatch(summary(m), /Geometry error|Unstable/);
});

test('a standing-wave fold needs a turn, while 0° works at both ends', () => {
  const m = defaultCavity();
  m.elements[1] = cavityOptic('flat', 50);
  const folded = linkCavity(m);
  assert.deepEqual(folded.elements.map((e) => e.angle), [0,45,0]);
  checkLinked(folded);
  const retrace = evaluateLayout(folded, [{x:0,y:0},{x:50,y:0},{x:25,y:0}]);
  assert.match(retrace.error, /straight back/);
  assert.match(cavityChecks(retrace.solution), /Geometry error/);
  assert.match(evaluateLayout(folded, [{x:0,y:0},{x:50,y:0},{x:200,y:0}]).error, /grazing/);
});

test('a mirror obstructing another leg is detected, a free-space bow-tie crossing is allowed', () => {
  const m = linkCavity(ringPreset(defaultCavity(), 'bowtie'));
  checkLinked(m);
  const chain = { ...defaultCavity(), elements: [
    { ...cavityOptic('mirror', 0), role: 'start' }, cavityOptic('flat', 90),
    cavityOptic('flat', 135), { ...cavityOptic('mirror', 200), role:'end' },
  ] };
  const blocked = evaluateLayout(chain, [{x:0,y:0},{x:90,y:0},{x:90,y:45},{x:30,y:0}]);
  assert.match(blocked.error, /Mirror 4 blocks the leg from 1 to 2/);
});

test('moving one mirror keeps the other two mounts fixed and updates all AOIs and both traces', () => {
  const m = triangle();
  const next = moveOptics(m, new Map([[1, 180]]));
  assert.deepEqual(next.layout[0], m.layout[0]);
  assert.deepEqual(next.layout[2], m.layout[2]);
  for (let i = 0; i < 3; i++) assert.notEqual(m.elements[i].angle, next.elements[i].angle);
  checkLinked(next);
  const coords = structuredClone(next.layout);
  coords[1].y += 15;
  const adjusted = evaluateLayout(next, coords);
  checkLinked(adjusted.trial);
  assert.notEqual(adjusted.trial.elements[1].z, next.elements[1].z);
  assert.notEqual(adjusted.trial.length, next.length);
});

test('custom ring centers and the return-leg lens survive switching, file save and reopening', () => {
  const m = linkCavity(ringPreset(defaultCavity(), 'bowtie'));
  m.elements.push(cavityOptic('lens', 760));
  const p = structuredClone(m.layout);
  p[2].x += 12;
  const ring = evaluateLayout(m,p).trial;
  const standing = linkCavity(changeCavityTrip(ring, 'standing'));
  checkLinked(standing);
  const loaded = linkCavity(readCavity(JSON.parse(JSON.stringify(standing))), {keepAngles:true});
  const back = linkCavity(changeCavityTrip(loaded, 'ring'));
  checkLinked(back);
  assert.deepEqual(back.layout, ring.layout);
  assert.deepEqual(back.elements, ring.elements);
});

test('one unstable axis does not mark the geometry or the other axis as failed', () => {
  const m = linkCavity(changeCavityTrip(triangle(), 'standing'));
  const s = solveCavity(m);
  assert.equal(s.geometry.error, '');
  assert.equal(s.axes.T.stable, false);
  assert.equal(s.axes.S.stable, true);
  assert.match(cavityChecks(s), /Stability warning.*Unstable on T \(tangential\)/);
  assert.doesNotMatch(cavityChecks(s), /Geometry error|Unstable on T and S/);
});

test('conflicting saved positions require review before using the reconstructed fold', () => {
  const m = triangle();
  m.layout[0].y += 15;
  const loaded = linkCavity(readCavity(m), {keepAngles:true});
  const r = solveCavity(loaded);
  assert.ok(r.geometry.review);
  assert.match(cavityChecks(r), /Geometry error.*Review the rebuilt path/);
  assert.deepEqual(loaded.layout, m.layout);
  checkLinked(linkCavity(loaded, {refold:true}));
});
