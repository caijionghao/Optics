import { materialIndex, materials } from './prescription.mjs';

// Unfolded, coplanar paraxial resonators. Coordinates are (height, n*angle)
// and Q=q/n, so a physical path L advances Q by L/n in a uniform medium.
export const cavityTypes = {
  mirror: 'Spherical mirror',
  cylinderT: 'Cylindrical mirror · T',
  cylinderS: 'Cylindrical mirror · S',
  flat: 'Plane mirror',
  lens: 'Thin lens',
  crystal: 'Tilted crystal',
  brewster: 'Brewster crystal',
  window: 'Tilted window',
};
export const isCavityPlate = (e) => ['crystal', 'brewster', 'window'].includes(e.type);
export const isCavityMirror = (e) => ['mirror', 'cylinderT', 'cylinderS', 'flat'].includes(e?.type);
export function opticName(e) {
  if (!isCavityMirror(e)) return cavityTypes[e.type];
  const role = e.role === 'start' ? 'Start mirror' : e.role === 'end' ? 'End mirror' : 'Cavity mirror';
  return role + ' · ' + cavityTypes[e.type].replace(' mirror', '');
}

export const cavityMaterials = {
  custom: 'Custom index',
  bbo: 'BBO (ordinary polarization)',
  ...Object.fromEntries(
    Object.entries(materials)
      .filter(([, m]) => m.range)
      .map(([id, m]) => [id, m.label]),
  ),
};

export function cavityOptic(type, z) {
  const window = type === 'window';
  return {
    type,
    z,
    radius: 300,
    angle: window ? 45 : 0,
    index: window ? 1.45 : 1.75,
    length: window ? 3 : 20,
    focal: 120,
    material: window ? 'uvfs' : 'custom',
    plane: 'T',
    cut: null,
  };
}

export function cavityPlate(optic, wavelength) {
  let n;
  if (optic.material === 'bbo') {
    // Tamošauskas et al., Opt. Mater. Express 8, 1410 (2018), ordinary index.
    const square = (wavelength / 1000) ** 2;
    if (wavelength >= 188 && wavelength <= 5200) {
      n = Math.sqrt(
        1 +
          (0.90291 * square) / (square - 0.003926) +
          (0.83155 * square) / (square - 0.018786) +
          (0.76536 * square) / (square - 60.01),
      );
    }
  } else {
    n = materialIndex({ material: optic.material, n: optic.index }, wavelength);
  }
  if (!(n >= 1 && Number.isFinite(n))) {
    return { error: 'The selected material has no supported index at this wavelength.' };
  }

  const radians = Math.PI / 180;
  const brewster = Math.atan(n);
  const fixedCut = optic.type === 'brewster' && optic.cut != null;
  const sinIncidence = fixedCut ? n * Math.sin(optic.cut * radians) : null;
  if (fixedCut && Math.abs(sinIncidence) >= 1) {
    return { error: 'The fixed Brewster cut cannot align the internal ray with the rod axis at this wavelength.' };
  }
  const incidence = fixedCut
    ? Math.asin(sinIncidence)
    : optic.type === 'brewster'
      ? brewster
      : optic.angle * radians;
  const refraction = Math.asin(Math.sin(incidence) / n);
  const length = optic.type === 'window' ? optic.length / Math.cos(refraction) : optic.length;
  return {
    n,
    incidence: incidence / radians,
    refraction: refraction / radians,
    brewster: brewster / radians,
    length,
    magnification: Math.cos(refraction) / Math.cos(incidence),
    plane: optic.plane ?? 'T',
  };
}
export function defaultCavity() {
  return {
    trip: 'standing',
    length: 200,
    wavelength: 1064,
    seed: 250,
    elements: [
      { ...cavityOptic('mirror', 0), role: 'start' },
      cavityOptic('brewster', 90),
      { ...cavityOptic('mirror', 200), role: 'end' },
    ],
  };
}
export function readCavity(raw) {
  if (
    !raw ||
    !['standing', 'ring'].includes(raw.trip) ||
    ![raw.length, raw.wavelength, raw.seed].every((v) => Number.isFinite(v) && v > 0) ||
    !Array.isArray(raw.elements) ||
    raw.elements.length > 60
  )
    throw Error('Invalid cavity path or wavelength.');
  const elements = raw.elements.map((e) => {
    if (!e || !Object.hasOwn(cavityTypes, e.type)) throw Error('Unknown cavity optic.');
    const optic = cavityOptic(e.type, e.z);
    for (const key of ['z', 'radius', 'angle', 'index', 'length', 'focal']) {
      if (!Number.isFinite(e[key])) throw Error('A cavity optic has an invalid parameter.');
      optic[key] = e[key];
    }
    if (e.material != null) {
      if (!Object.hasOwn(cavityMaterials, e.material)) throw Error('Unknown cavity material.');
      optic.material = e.material;
    }
    if (e.plane != null) {
      if (!['T', 'S'].includes(e.plane)) throw Error('Choose a horizontal or vertical tilt plane.');
      optic.plane = e.plane;
    }
    if (e.cut != null) {
      if (!Number.isFinite(e.cut) || Math.abs(e.cut) >= 90)
        throw Error('Enter a cut angle below 90° in magnitude.');
      optic.cut = e.cut;
    }
    if (
      Math.abs(optic.angle) >= 90 ||
      optic.index < 1 ||
      optic.length <= 0 ||
      optic.radius === 0 ||
      optic.focal === 0
    )
      throw Error(
        'Use a positive crystal length, index ≥ 1, nonzero curvature radius and focal length, and incidence below 90°.',
      );
    if (raw.trip === 'standing' && e.role != null) {
      if (!isCavityMirror(e) || !['start', 'end'].includes(e.role))
        throw Error('Only mirrors can define the start and end of a cavity.');
      optic.role = e.role;
    }
    return optic;
  });
  if (raw.trip === 'standing') {
    // Infer roles only when opening a legacy prescription or converting a ring.
    const legacy = !elements.some((e) => e.role);
    for (const [role, z] of [['start', 0], ['end', raw.length]]) {
      const mirrors = elements.filter((e) => legacy ? isCavityMirror(e) && e.z === z : e.role === role);
      if (mirrors.length > 1 || (mirrors.length && mirrors[0].z !== z))
        throw Error('Use one start mirror at 0 mm and one end mirror at the one-way length.');
      if (mirrors.length) mirrors[0].role = role;
    }
    if (elements.some((e) => isCavityMirror(e) && !e.role && (e.z <= 0 || e.z >= raw.length)))
      throw Error('Keep cavity mirrors strictly between the start and end mirrors.');
  }
  return { trip: raw.trip, length: raw.length, wavelength: raw.wavelength, seed: raw.seed, elements };
}
const identity = [1, 0, 0, 1];
function multiply([a, b, c, d], [e, f, g, h]) {
  return [a * e + b * g, a * f + b * h, c * e + d * g, c * f + d * h];
}
function transform([x, y], [a, b, c, d]) {
  const den = (c * x + d) ** 2 + (c * y) ** 2;
  return [((a * x + b) * (c * x + d) + a * c * y * y) / den, (y * (a * d - b * c)) / den];
}
function path(model) {
  const elements = [...model.elements].sort((a, b) => a.z - b.z);
  const steps = [];
  let error = '',
    z = 0;
  const drift = (length, n = 1, medium) => {
    if (length > 0) steps.push({ length, n, medium, T: [1, length / n, 0, 1], S: [1, length / n, 0, 1] });
  };
  for (const e of elements) {
    const plate = isCavityPlate(e) ? cavityPlate(e, model.wavelength) : null;
    if (plate?.error) {
      error = `${cavityTypes[e.type]} at ${e.z} mm. ${plate.error}`;
      break;
    }
    if (e.z < z || e.z > model.length || e.z + (plate?.length ?? 0) > model.length) {
      error = 'Separate overlapping optics and keep each optic inside the path bounds.';
      break;
    }
    drift(e.z - z);
    z = e.z;
    const cos = Math.cos((e.angle * Math.PI) / 180);
    if (plate) {
      const m = plate.magnification;
      steps.push({
        T: identity,
        S: identity,
        [plate.plane]: [m, 0, 0, 1 / m],
        optic: e.type,
        interface: plate.plane,
      });
      drift(plate.length, plate.n, e.type);
      steps.push({
        T: identity,
        S: identity,
        [plate.plane]: [1 / m, 0, 0, m],
        optic: e.type,
        interface: plate.plane,
      });
      z += plate.length;
    } else {
      const t =
        e.type === 'lens' ? 1 / e.focal : ['mirror', 'cylinderT'].includes(e.type) ? 2 / (e.radius * cos) : 0;
      const s =
        e.type === 'lens' ? 1 / e.focal : ['mirror', 'cylinderS'].includes(e.type) ? (2 * cos) / e.radius : 0;
      steps.push({ T: [1, 0, -t, 1], S: [1, 0, -s, 1], optic: e.type, role: e.role });
    }
  }
  drift(model.length - z);
  const forwardCount = steps.length;
  if (!error && model.trip === 'standing') {
    if (
      !isCavityMirror(elements[0]) ||
      elements[0].role !== 'start' ||
      elements[0].z !== 0 ||
      !isCavityMirror(elements.at(-1)) ||
      elements.at(-1).role !== 'end' ||
      elements.slice(1, -1).some((e) => e.role || (isCavityMirror(e) && (e.z <= 0 || e.z >= model.length))) ||
      elements.at(-1).z !== model.length
    )
      error = 'Place the start mirror at 0 mm, the end mirror at the one-way length and cavity mirrors between them.';
    else {
      // Each end mirror acts once; interior optics and spaces are retraced.
      for (const step of steps.slice(1, -1).reverse()) {
        const axis = step.interface;
        const matrix = step[axis];
        steps.push(axis ? { ...step, [axis]: [matrix[3], 0, 0, matrix[0]] } : step);
      }
    }
  }
  if (!error && model.trip === 'ring' && elements.at(-1)?.z === model.length)
    error = 'Move the last ring optic before the perimeter to leave room for the return leg.';
  if (!error && model.trip === 'ring' && elements.filter(isCavityMirror).length < 3)
    error = 'Add at least three steering mirrors for a folded ring and include its return leg in the perimeter.';
  if (!error && model.trip === 'ring') {
    const folds = elements.filter(isCavityMirror);
    const legs = folds.map((e, i) => (i ? e.z - folds[i - 1].z : model.length + e.z - folds.at(-1).z));
    if (legs.some((l) => l <= 0 || l >= model.length / 2))
      error =
        'Separate the ring mirrors and shorten the longest leg to less than half the perimeter to allow a closed fold.';
  }
  return { steps, error, forwardCount };
}
function beam(x, y, n, lambda) {
  return { w: 1000 * Math.sqrt((lambda * (x * x + y * y)) / (Math.PI * y)), curvature: x / (n * (x * x + y * y)) };
}
export function solveCavity(model, sample = true, probeZ = NaN, { benchOnly = false } = {}) {
  const { steps, error, forwardCount } = path(model);
  const displayCount = benchOnly ? forwardCount : steps.length;
  const result = { error, axes: {}, length: steps.reduce((s, p) => s + (p.length || 0), 0) };
  const mediaByStep = new Map();
  if (sample) {
    result.regions = [];
    result.stations = [];
    let z = 0;
    for (let i = 0; i < displayCount; i++) {
      const step = steps[i];
      if (step.optic) result.stations.push({ z, type: step.optic, role: step.role });
      if (step.medium) {
        const region = { start: z, end: z + step.length, n: step.n, type: step.medium, midpointRadii: {} };
        result.regions.push(region);
        mediaByStep.set(i, region);
      }
      z += step.length || 0;
    }
  }
  const lambda = model.wavelength * 1e-6;
  for (const axis of ['T', 'S']) {
    const [a, b, c, d] = steps.reduce((m, p) => multiply(p[axis], m), identity);
    const trace = (a + d) / 2;
    const stable = !error && Math.abs(trace) < 1 - 1e-12 && c !== 0;
    let [x, y] = stable
      ? [(a - d) / (2 * c), Math.sqrt(1 - trace * trace) / Math.abs(c)]
      : [0, (Math.PI * (model.seed / 1000) ** 2) / lambda];
    const start = [x, y],
      samples = [],
      waists = [];
    let z = 0;
    let probe = null;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.length && i < displayCount) {
        const { length, n, medium } = step;
        if (probeZ >= z && probeZ <= z + length) {
          probe = { n, medium, ...beam(x + (probeZ - z) / n, y, n, lambda) };
        }
        const focus = -x * n;
        if (focus >= -1e-9 && focus <= length + 1e-9) {
          const pos = z + Math.max(0, Math.min(length, focus));
          const w = beam(0, y, n, lambda).w;
          const previous = waists.at(-1);
          if (!previous || Math.abs(previous.z - pos) > 1e-8 || Math.abs(previous.w - w) > 1e-8)
            waists.push({ z: pos, w, n });
        }
        if (sample) {
          const region = mediaByStep.get(i);
          if (region) region.midpointRadii[axis] = beam(x + length / (2 * n), y, n, lambda).w;
          const points = Array.from({ length: 33 }, (_, i) => (length * i) / 32);
          for (const offset of [focus, focus - y * n, focus + y * n])
            if (offset > 0 && offset < length) points.push(offset);
          for (const l of points.sort((a, b) => a - b))
            samples.push({ z: z + l, n, ...beam(x + l / n, y, n, lambda) });
        }
      }
      z += step.length || 0;
      [x, y] = transform([x, y], step[axis]);
    }
    if (
      stable &&
      waists.length > 1 &&
      waists[0].z < 1e-8 &&
      Math.abs(waists.at(-1).z - z) < 1e-8 &&
      Math.abs(waists[0].w - waists.at(-1).w) < 1e-8
    )
      waists.pop();
    result.axes[axis] = { trace, stable, samples, waists, probe, start, end: [x, y] };
  }
  return result;
}

// A standing-wave end mirror defines the one-way path length when it moves.
export function moveOptics(model, changes) {
  let length = model.length;
  const elements = model.elements.map((e, index) => {
    if (!changes.has(index)) return e;
    const z = changes.get(index);
    if (model.trip === 'standing' && e.role === 'end') length = z;
    return { ...e, z };
  });
  if (model.trip === 'standing') {
    if (!(length > 0)) return null;
    for (const [i, e] of elements.entries()) {
      if (e.role === 'start' && e.z !== 0) return null;
      if (e.role || (!changes.has(i) && length === model.length)) continue;
      if (e.z < 0 || e.z > length || (isCavityMirror(e) && (e.z === 0 || e.z === length))) return null;
      if (isCavityPlate(e) && e.z + cavityPlate(e, model.wavelength).length > length) return null;
    }
  }
  return { ...model, elements, length };
}

const designSolve = (model) => solveCavity(model, false, NaN, { benchOnly: true });

function requireTravel(variables) {
  if (
    !variables.length ||
    variables.some((v) => !Number.isFinite(v.min) || !Number.isFinite(v.max) || v.min >= v.max)
  )
    throw Error('Select movable optics and enter increasing travel bounds.');
}

function waistScore(target) {
  const axes = ['T', 'S'].filter((axis) => target[axis] != null);
  if (
    !axes.length ||
    !axes.every((axis) => Number.isFinite(target[axis]) && target[axis] > 0) ||
    ![target.z, target.dz, target.dw].every(Number.isFinite) ||
    target.z < 0 ||
    target.dz <= 0 ||
    target.dw <= 0
  )
    throw Error('Enter a bench position, at least one positive waist radius, and positive tolerances.');
  return (solution) =>
    Math.max(
      ...axes.map((axis) =>
        Math.min(
          ...solution.axes[axis].waists.map((w) =>
            Math.max(Math.abs(w.z - target.z) / target.dz, Math.abs(w.w - target[axis]) / target.dw),
          ),
        ),
      ),
    );
}

// Match the wavefront on both end mirrors by propagating from a real waist
// through the intervening optics. Q is reduced, so Im Q at a waist is
// pi*w^2/lambda0 even inside a crystal. Invert matrices towards the start.
export function designMirrors(model, target) {
  const score = waistScore(target);
  const { steps, forwardCount, error } = path(model);
  if (error) throw Error(error);
  if (model.trip !== 'standing') throw Error('Use position fitting for a ring.');
  const interior = steps.slice(1, forwardCount - 1);
  let z = 0;
  for (const [i, step] of interior.entries()) {
    if (!step.length) continue;
    const offset = target.z - z;
    z += step.length;
    if (offset < 0 || offset > step.length) continue;
    for (const axis of ['T', 'S']) {
      if (target[axis] == null) continue;
      const y = Math.PI * target[axis] ** 2 / model.wavelength;
      let left = [-offset / step.n, y], right = [(step.length - offset) / step.n, y];
      for (const p of interior.slice(0, i).reverse()) {
        const [a, b, c, d] = p[axis];
        left = transform(left, [d, -b, -c, a]);
      }
      for (const p of interior.slice(i + 1)) right = transform(right, p[axis]);
      const elements = model.elements.map((e) => {
        if (!e.role) return e;
        const [x, y] = e.role === 'start' ? [-left[0], left[1]] : right;
        if (x === 0) return { ...e, type: 'flat' };
        const cos = Math.cos(e.angle * Math.PI / 180);
        const radius = (x + y * y / x) * (axis === 'T' ? 1 / cos : cos);
        return { ...e, type: 'mirror', radius };
      });
      if (elements.some((e) => !Number.isFinite(e.radius) || !e.radius)) continue;
      const trial = { ...model, elements };
      const result = designSolve(trial);
      if (margin(result) > 0 && score(result) <= 1) return trial;
    }
  }
  return null;
}

function margin({ axes }) {
  if (![axes.T, axes.S].every((a) => a.stable && a.start[1] > 0 &&
    a.start.every((v, i) => Number.isFinite(v) &&
      Math.abs(v - a.end[i]) <= 1e-7 * Math.max(1, Math.abs(v), a.start[1]))))
    return -Infinity;
  return 1 - Math.max(Math.abs(axes.T.trace), Math.abs(axes.S.trace));
}

// Search only closed eigenmodes; score both the location and size of each requested waist.
export function fitCavity(model, variables, target) {
  requireTravel(variables);
  const lossFor = waistScore(target);
  let best = null,
    score = Infinity;
  function evaluate(values) {
    const trial = moveOptics(
      model,
      new Map(variables.map(({ index, min, max }, i) => [index, min + values[i] * (max - min)])),
    );
    if (!trial || trial.length <= 0) return Infinity;
    const solution = designSolve(trial);
    if (!(margin(solution) > 0)) return Infinity;
    const loss = lossFor(solution);
    if (loss < score) {
      score = loss;
      best = { values: [...values], model: trial };
    }
    return loss;
  }
  const initial = variables.map(({ index, min, max }) =>
    Math.max(0, Math.min(1, (model.elements[index].z - min) / (max - min))),
  );
  evaluate(initial);
  let seed = 127;
  for (let i = 0; i <= 96 && score > 1; i++) {
    evaluate(
      variables.map(() =>
        variables.length === 1 ? i / 96 : (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32,
      ),
    );
  }
  if (!best) {
    const stable = suggestStability(model, variables);
    if (stable) evaluate(variables.map(({ index, min, max }) => (stable.elements[index].z - min) / (max - min)));
  }
  for (let step = 0.125; best && step > 1e-7 && score > 1; step /= 2) {
    for (let pass = 0; pass < 12 && score > 1; pass++) {
      const before = score;
      for (let j = 0; j < variables.length; j++)
        for (const sign of [-1, 1]) {
          const trial = [...best.values];
          trial[j] = Math.max(0, Math.min(1, trial[j] + sign * step));
          evaluate(trial);
        }
      if (before === score) break;
    }
  }
  return score <= 1 ? best.model : null;
}

// A mirror appears at most twice on a round trip. Each half trace is
// quadratic or linear in u = L/R. Split at every +/-1 crossing so even
// narrow common stability bands have a trial point on both axes.
function mirrorTrials(model, index, consider) {
  const mirror = model.elements[index];
  const trial = (u) => {
    const elements = model.elements.slice();
    elements[index] = u === 0 ? { ...mirror, type: 'flat' } : {
      ...mirror, type: mirror.type === 'flat' ? 'mirror' : mirror.type, radius: model.length / u,
    };
    return { ...model, elements };
  };
  const [zero, plus, minus] = [0, 1, -1].map((u) => designSolve(trial(u)).axes);
  const cuts = [0];
  for (const axis of ['T', 'S']) {
    const c = zero[axis].trace;
    const b = (plus[axis].trace - minus[axis].trace) / 2;
    const a = model.trip === 'standing' && !mirror.role
      ? (plus[axis].trace + minus[axis].trace) / 2 - c : 0;
    for (const edge of [-1, 0, 1]) {
      if (!a) {
        if (b) cuts.push((edge - c) / b);
      } else {
        const disc = b * b - 4 * a * (c - edge);
        if (disc < 0) continue;
        const q = -(b + (Math.sign(b) || 1) * Math.sqrt(disc)) / 2;
        cuts.push(q / a, (c - edge) / q);
      }
    }
  }
  const points = cuts.filter(Number.isFinite).sort((a, b) => a - b);
  for (const [i, u] of points.entries()) {
    consider(trial(u));
    if (i) consider(trial((u + points[i - 1]) / 2));
  }
}

export function suggestStability(model, variables = []) {
  let best = null, quality = 0, nearest = null, nearestCost = Infinity;
  function consider(trial, cost = 1) {
    if (!trial || trial.elements.some((e) => !Number.isFinite(e.radius) || !e.radius)) return;
    const result = designSolve(trial);
    if (!result.error && cost < nearestCost) {
      nearestCost = cost;
      nearest = trial;
    }
    const waistPenalty = result.axes.T.waists.length && result.axes.S.waists.length ? 1 : 2;
    const value = margin(result) / (cost * waistPenalty);
    if (value > quality) {
      best = trial;
      quality = value;
    }
  }
  if (variables.length) {
    requireTravel(variables);
    // Keep unselected optics and all optical powers fixed.
    let seed = 127;
    for (let i = 0; i <= 512; i++) {
      const changes = variables.map(({ index, min, max }) => {
        const t = variables.length === 1 ? i / 512 :
          (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
        return [index, min + t * (max - min)];
      });
      consider(moveOptics(model, new Map(changes)));
    }
    return best;
  }
  const mirrors = model.elements.filter(isCavityMirror);
  if (model.trip === 'standing') {
    const elements = [...model.elements];
    if (!mirrors.some((e) => e.role === 'start'))
      elements.push({ ...cavityOptic('mirror', 0), role: 'start' });
    if (!mirrors.some((e) => e.role === 'end'))
      elements.push({ ...cavityOptic('mirror', model.length), role: 'end' });
    if (elements.length > 60) return null;
    model = { ...model, elements };
  } else if (designSolve(model).error) {
    const folds = [...mirrors].sort((a,b) => a.z - b.z);
    while (folds.length < 3) folds.push(cavityOptic('flat', 0));
    const elements = [...model.elements, ...folds.slice(mirrors.length)];
    if (elements.length > 60) return null;
    for (const [i, e] of folds.entries())
      elements[elements.indexOf(e)] = { ...e, z: model.length * i / folds.length };
    model = { ...model, elements };
  }
  consider(model);
  if (best) return best;
  for (const [index, e] of model.elements.entries()) {
    if (e.role === 'start') continue;
    const limit = e.role === 'end' ? 2 : 1;
    for (let i = 0; i <= 80; i++) {
      const z = model.length * limit * i / 80;
      // Preserve the optical sequence and leave room for distinct mounts.
      if (model.elements.some((o) => o !== e && (o.z - e.z) * (o.z - z) <= 0 && o.z !== e.z)) continue;
      consider(moveOptics(model, new Map([[index, z]])), 1 + 8 * Math.abs(z - e.z) / model.length);
    }
  }
  if (!nearest || quality >= 0.25) return best;
  // A move may repair an overlap but leave an unstable resonator.
  // Search curvature on that valid path as well.
  model = nearest;
  for (const [i, e] of model.elements.entries())
    if (isCavityMirror(e)) mirrorTrials(model, i, (trial) => {
      const replacement = trial.elements[i];
      const sameShape = replacement.type === e.type && Math.sign(replacement.radius) === Math.sign(e.radius);
      consider(trial, sameShape ? 3 : 5);
    });
  if (best) return best;

  // Strong compound systems may require several changes. Weaken the
  // focusing elements together, then try one concave mirror and plane folds.
  for (const scale of [2, 4, 8, 16, 64, 256, 1024]) {
    const elements = model.elements.map((e) => {
      if (e.type === 'lens') return { ...e, focal: e.focal * scale };
      return isCavityMirror(e) ? { ...e, radius: e.radius * scale } : e;
    });
    if (elements.some((e) => !Number.isFinite(e.focal))) continue;
    consider({ ...model, elements });
    const first = elements.findIndex(isCavityMirror);
    consider({ ...model, elements: elements.map((e, i) => {
      if (i === first) return { ...e, type: 'mirror', radius: 2 * model.length };
      return isCavityMirror(e) ? { ...e, type: 'flat' } : e;
    }) });
  }
  return best;
}

// A separate, explicitly destructive alternative for impossible geometry
// or missing material data. Never present it as a fit of the original path.
export function referenceCavity(model) {
  const { length } = model;
  const elements = model.trip === 'standing'
    ? [{ ...cavityOptic('mirror', 0), role: 'start', radius: 2 * length },
       { ...cavityOptic('mirror', length), role: 'end', radius: 2 * length }]
    : [{ ...cavityOptic('mirror', 0), radius: 2 * length, angle: 30 },
       cavityOptic('flat', length / 3), cavityOptic('flat', 2 * length / 3)];
  const trial = { ...model, elements };
  return Number.isFinite(2 * length) && margin(designSolve(trial)) > 0 ? trial : null;
}

// Swapping a plate's incidence plane interchanges the effective propagation
// lengths. Try each separately, keeping all positions and material data.
export function designWithPlateRotation(model, target) {
  for (const [i, e] of model.elements.entries()) {
    if (!isCavityPlate(e)) continue;
    const elements = model.elements.slice();
    elements[i] = { ...e, plane: e.plane === 'S' ? 'T' : 'S' };
    const trial = designMirrors({ ...model, elements }, target);
    if (trial) return trial;
  }
  return null;
}
