import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cavityOptic, cavityStations, changeCavityTrip, defaultCavity, missingEndpoints,
  moveOptics, readCavity, returnLeg, ringPreset, solveCavity, standingEndpoint,
} from './cavity.mjs';
import { startLayout, evaluateLayout } from './cavity-layout.mjs';

const reopen = (model) => readCavity(JSON.parse(JSON.stringify(model)));

function checkEnds(model) {
  const stations = cavityStations(model);
  assert.equal(model.trip, 'standing');
  assert.deepEqual(stations.filter(({ o }) => o.role).map(({ o }) => o.role), ['start', 'end']);
  assert.equal(stations[0].o.role, 'start');
  assert.equal(stations[0].o.z, 0);
  assert.equal(stations.at(-1).o.role, 'end');
  assert.equal(stations.at(-1).o.z, model.length);
  assert.equal(solveCavity(model, false).error, '');
}

for (const kind of ['triangle', 'bowtie']) {
  for (const offset of [0, 10]) {
    test(`${kind} with a return-leg lens and first mirror at ${offset} mm`, () => {
      const original = ringPreset(defaultCavity(), kind);
      original.elements[0].z = offset;
      original.elements.unshift(cavityOptic('lens', original.length - 40));
      original.elements.push(cavityOptic('window', original.length - 20));
      original.layout = startLayout(original);
      const initialLeg = returnLeg(original);
      assert.equal(solveCavity(original, false).error, '');
      let ring = structuredClone(original);
      for (let i = 0; i < 4; i++) {
        const standing = reopen(changeCavityTrip(ring, 'standing'));
        checkEnds(standing);
        assert.equal(standing.length, original.length);
        const extras = standing.elements.filter((o) => o.standingOnly);
        assert.equal(extras.length, offset ? 2 : 1);
        assert.ok(extras.every((o) => o.type === 'flat'));
        assert.deepEqual(standing.elements.slice(0, original.elements.length).map((o) => o.z),
          original.elements.map((o) => o.z));
        ring = reopen(changeCavityTrip(standing, 'ring'));
        assert.deepEqual(ring, original);
        assert.deepEqual(returnLeg(ring), initialLeg);
      }
    });
  }
}

test('existing boundary mirrors keep their shapes, radii, and positions', () => {
  const model = defaultCavity();
  model.elements[0].type = 'cylinderS';
  model.elements[2].radius = 487;
  const ring = changeCavityTrip(model, 'ring');
  assert.ok(ring.elements.every((o) => !o.role));
  assert.deepEqual(changeCavityTrip(ring, 'standing'), model);
});

test('saved edits to an added end mirror stay out of the ring and return in standing mode', () => {
  const ring = ringPreset(defaultCavity(), 'bowtie');
  const first = changeCavityTrip(ring, 'standing');
  const index = first.elements.findIndex((e) => e.role === 'end');
  Object.assign(first.elements[index], { type: 'mirror', radius: 800, angle: 2 });
  const moved = moveOptics(first, new Map([[index, 850]]));
  const back = reopen(changeCavityTrip(reopen(moved), 'ring'));
  assert.deepEqual(back.elements, ring.elements);
  assert.equal(back.length, 850);
  assert.deepEqual(changeCavityTrip(back, 'standing'), moved);
});

test('legacy files infer either role independently and offer only missing mirrors', () => {
  const model = defaultCavity();
  delete model.elements[2].role;
  checkEnds(readCavity(model));
  model.elements.pop();
  const incomplete = readCavity(model);
  assert.deepEqual(missingEndpoints(incomplete), ['end']);
  incomplete.elements.push(standingEndpoint('end', model.length));
  checkEnds(incomplete);
  assert.deepEqual(missingEndpoints(incomplete), []);
  assert.deepEqual(missingEndpoints(changeCavityTrip(incomplete, 'ring')), []);
});

test('a lens on a boundary stays inside the two mirrors in the list and the solver', () => {
  const ring = ringPreset(defaultCavity(), 'triangle');
  ring.elements[0].z = 12;
  ring.elements.push(cavityOptic('lens', 0));
  const standing = changeCavityTrip(ring, 'standing');
  standing.elements.push(cavityOptic('lens', standing.length));
  checkEnds(standing);
});

test('ambiguous and over-capacity conversions preserve the original design', () => {
  const ring = ringPreset(defaultCavity(), 'triangle');
  ring.elements.push(cavityOptic('flat', 0));
  assert.throws(() => changeCavityTrip(ring, 'standing'), /one start mirror/);
  ring.elements.pop();
  for (let i = 1; i <= 57; i++) ring.elements.push(cavityOptic('lens', i));
  const before = structuredClone(ring);
  assert.throws(() => changeCavityTrip(ring, 'standing'), /Remove one optic/);
  assert.deepEqual(ring, before);
});

test('2D layout round trips retain only the ring vertices when returning to ring mode', () => {
  const ring = ringPreset(defaultCavity(), 'triangle');
  const standing = changeCavityTrip(ring, 'standing');
  const result = evaluateLayout(standing, startLayout(standing));
  assert.equal(result.error, '');
  checkEnds(result.trial);
  const back = changeCavityTrip(result.trial, 'ring');
  assert.equal(back.layout.length, ring.elements.length);
  assert.equal(solveCavity(back, false).error, '');
  assert.deepEqual(changeCavityTrip(reopen(back), 'standing').layout, result.trial.layout);
});

test('an older end mirror does not block the ring return when a lens was added last', () => {
  const original = ringPreset(defaultCavity(), 'bowtie');
  original.trip = 'standing';
  original.elements[0].role = 'start';
  original.elements.push({ ...cavityOptic('mirror', original.length), role: 'end', radius: 950 });
  original.elements.push(cavityOptic('lens', 700));
  checkEnds(original);
  const ring = reopen(changeCavityTrip(original, 'ring'));
  assert.equal(solveCavity(ring).error, '');
  assert.ok(ring.elements.every((o) => !o.role && o.z < ring.length));
  assert.equal(ring.elements.at(-1).z, 700);
  assert.equal(returnLeg(ring).last, 3);
  assert.deepEqual(changeCavityTrip(ring, 'standing'), original);
});

test('optics inserted after temporary mirrors retain their numbers, even across save and open', () => {
  const ring = ringPreset(defaultCavity(), 'triangle');
  ring.elements[0].z = 14;
  const standing = changeCavityTrip(ring, 'standing');
  standing.elements.push(cavityOptic('lens', 440));
  const back = reopen(changeCavityTrip(standing, 'ring'));
  assert.equal(back.elements.length, 4);
  assert.equal(solveCavity(back).error, '');
  assert.deepEqual(changeCavityTrip(back, 'standing'), standing);
});

test('the start stays fixed while moving the end sets the length and protects the last plate', () => {
  const ring = ringPreset(defaultCavity(), 'triangle');
  ring.elements.push(cavityOptic('crystal', 440));
  const standing = changeCavityTrip(ring, 'standing');
  const index = (role) => standing.elements.findIndex((e) => e.role === role);
  assert.equal(moveOptics(standing, new Map([[index('start'), 5]])), null);
  assert.equal(moveOptics(standing, new Map([[index('end'), 450]])), null);
  const longer = moveOptics(standing, new Map([[index('end'), 510]]));
  assert.equal(longer.length, 510);
  checkEnds(longer);
});
