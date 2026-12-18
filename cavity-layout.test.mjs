import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultCavity, ringPreset, cavityOptic, cavityStations, readCavity, solveCavity } from './cavity.mjs';
import { startLayout, evaluateLayout, reflectAt } from './cavity-layout.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} vs ${b}`);
const ring = (kind) => ringPreset(defaultCavity(), kind);

test('moving either endpoint always targets the other center at normal incidence', () => {
  const model = defaultCavity();
  for (const index of [0, 1]) {
    const points = startLayout(model);
    points[index].y = 120;
    const result = evaluateLayout(model, points);
    assert.equal(result.error, '');
    close(result.trial.length, Math.hypot(200, 120));
    for (const p of result.path) close(p.angle, 0);
  }
});

test('optic spacing follows path order, with plate entrances as stations', () => {
  const model = defaultCavity();
  model.elements.reverse();
  const rows = cavityStations(model);
  assert.deepEqual(rows.map((r) => r.spacing), [null, 90, 110]);
  assert.deepEqual(rows.map((r) => r.from), [undefined, 2, 1]);
  assert.deepEqual(rows.map((r) => r.o.z), [0, 90, 200]);
});

test('moving an endpoint updates length and crystal position while keeping thickness', () => {
  const model = defaultCavity();
  const points = startLayout(model);
  points[1] = { x: 180, y: 240 };
  const { trial, solution } = evaluateLayout(model, points);
  close(trial.length, 300);
  close(trial.elements[1].z, 135);
  close(trial.elements[1].length, 20);
  close(trial.elements[2].z, 300);
  close(solution.length, 600);
  assert.deepEqual(model, defaultCavity());
  points[1].x = points[1].y = 0;
  assert.match(evaluateLayout(model, points).error, /coincident/);
  points[1].x = 30;
  assert.match(evaluateLayout(model, points).error, /overlapping/);
});

test('an interior fold turns a standing ray 90 degrees and retraces through the same vertex', () => {
  const model = defaultCavity();
  model.elements[1] = cavityOptic('flat', 100);
  const points = startLayout(model);
  const { trial, path } = evaluateLayout(model, points);
  close(trial.elements[1].angle, 45);
  close(trial.elements[0].angle, 0);
  close(trial.elements[2].angle, 0);
  close(path[1].normal, 3 * Math.PI/4);
  close(reflectAt([...points].reverse(), 1, false).angle, 45);
  points[2] = { x: 200, y: 0 };
  assert.match(evaluateLayout(model, points).error, /grazing/);
});

for (const kind of ['triangle', 'bowtie']) {
  test(kind + ' preserves preset optics, then stores arbitrary moved coordinates and circuit order', () => {
    const model = ring(kind);
    model.elements.reverse();
    const points = startLayout(model);
    const original = evaluateLayout(model, points);
    const before = solveCavity(model, false);
    close(original.trial.length, model.length);
    for (const axis of ['T','S']) close(original.solution.axes[axis].trace, before.axes[axis].trace);
    for (const p of original.path) {
      close(p.angle, model.elements[p.index].angle);
    }
    if (kind === 'bowtie') {
      close(points[2].x, 0);
      close(points[2].y, 60);
      close(points[3].x, 200);
    }
    points[1].x += 12;
    points[0].y -= 25;
    const moved = evaluateLayout(model, points);
    assert.equal(moved.error, '');
    assert.notEqual(moved.trial.length, model.length);
    const rows = cavityStations(moved.trial);
    assert.ok(rows[0].returning);
    close(rows[0].spacing, moved.lengths.at(-1));
    close(rows.reduce((sum, r) => sum + r.spacing, 0), moved.trial.length);
    for (const [i, p] of points.entries()) {
      const prev = points.at(i-1), next = points[(i+1) % points.length];
      const dx = prev.x-p.x, dy = prev.y-p.y, ex = next.x-p.x, ey = next.y-p.y;
      const cosine = (dx*ex + dy*ey) / (Math.hypot(dx,dy) * Math.hypot(ex,ey));
      close(rows[i].o.angle, Math.acos(cosine) * 90 / Math.PI);
      if (i) close(rows[i].o.z, rows[i-1].o.z + Math.hypot(dx,dy));
    }
    const roundTrip = solveCavity(moved.trial, false);
    for (const a of ['T','S']) close(roundTrip.axes[a].trace, moved.solution.axes[a].trace);
    const loaded = readCavity(JSON.parse(JSON.stringify(moved.trial)));
    assert.deepEqual(startLayout(loaded), points);
    assert.deepEqual(loaded, moved.trial);
  });
}

test('custom rings close with a major arc and preserve an origin inside the return leg', () => {
  const model = { ...defaultCavity(), trip: 'ring', length: 12,
    elements: [1, 4, 8].map((z) => cavityOptic('flat', z)) };
  const points = startLayout(model);
  const result = evaluateLayout(model, points);
  close(result.trial.length, 12);
  for (const [i, expected] of [3,4,5].entries()) close(result.lengths[i], expected);
  close(result.trial.elements[0].z, 1);
  assert.equal(result.error, '');
  assert.equal(result.solution.axes.T.stable, false);
  model.length = 13;
  close(evaluateLayout(model, startLayout(model)).lengths[2], 6);
  model.length = 14;
  assert.throws(() => startLayout(model), /longest/);
});

test('a saved layout with stale lengths is rebuilt and malformed data is ignored', () => {
  const model = defaultCavity();
  model.layout = [{ x: 0, y: 0 }, { x: 0, y: 20 }];
  close(startLayout(model)[1].x, 200);
  model.layout[0].x = NaN;
  assert.equal(readCavity(model).layout, undefined);
});
