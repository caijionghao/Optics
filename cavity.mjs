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
  const role = e.role === 'start' ? 'Start mirror' : e.role === 'end' ? 'End mirror' : 'Steering mirror';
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
// The end of the unfolded circuit is the ring origin again. A standing-wave
// end mirror there must never be treated as another fold at the perimeter.
export const isStandingOnly = (e) => e.role === 'end' || e.standingOnly === true;

// Always encounter a boundary reflection outside any coincident thin optic,
// regardless of which one was added first.
function pathOrder(a, b) {
  const rank = (e) => e.role === 'start' ? -1 : e.role === 'end' ? 1 : 0;
  return a.z - b.z || rank(a) - rank(b);
}

// Distances follow optical order, even when elements were added out of order.
// A plate's station is its entrance, so this is not the intervening air gap.
export function cavityStations(model) {
  const ordered = model.elements.map((o, i) => ({ o, i })).sort((a, b) => pathOrder(a.o, b.o));
  return ordered.map(({ o, i }, j) => {
    const previous = ordered[j - 1] ?? (model.trip === 'ring' ? ordered.at(-1) : null);
    const spacing = previous ? o.z - previous.o.z + (j === 0 ? model.length : 0) : null;
    return { o, i, spacing, from: previous?.i, returning: j === 0 && model.trip === 'ring' };
  });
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
      if (e.standingOnly === true) optic.standingOnly = true;
    }
    return optic;
  });
  if (raw.trip === 'standing') {
    // Older files can have just one of the two role labels.
    for (const [role, z] of [['start', 0], ['end', raw.length]]) {
      const mirrors = elements.filter((e) => e.role === role || (!e.role && isCavityMirror(e) && e.z === z));
      if (mirrors.length > 1 || (mirrors.length && mirrors[0].z !== z))
        throw Error('Use one start mirror at 0 mm and one end mirror at the one-way length.');
      if (mirrors.length) mirrors[0].role = role;
    }
    if (elements.some((e) => isCavityMirror(e) && !e.role && (e.z <= 0 || e.z >= raw.length)))
      throw Error('Keep cavity mirrors strictly between the start and end mirrors.');
  }
  const model = { trip: raw.trip, length: raw.length, wavelength: raw.wavelength, seed: raw.seed, elements };
  // Keep the saved ring polygon while temporary endpoint mirrors are in use.
  const mirrors = elements.filter(isCavityMirror);
  if (Array.isArray(raw.layout) &&
      [mirrors.length, mirrors.filter((e) => !isStandingOnly(e)).length].includes(raw.layout.length) &&
      raw.layout.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)))
    model.layout = raw.layout.map(({ x, y }) => ({ x, y }));
  if (raw.trip === 'standing' && Array.isArray(raw.ringLayout) &&
      raw.ringLayout.length === mirrors.filter((e) => !isStandingOnly(e)).length &&
      raw.ringLayout.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)))
    model.ringLayout = raw.ringLayout.map(({ x, y }) => ({ x, y }));
  if (raw.trip === 'ring') {
    for (const role of ['start', 'end']) {
      const e = raw.standingMirrors?.[role];
      if (isCavityMirror(e) && Number.isFinite(e.radius) && e.radius !== 0 &&
          Number.isFinite(e.angle) && Math.abs(e.angle) < 90) {
        const saved = { type: e.type, radius: e.radius, angle: e.angle };
        if (role === 'end' && e.original === true) saved.original = true;
        if (Number.isInteger(e.slot) && e.slot >= 0 && e.slot < 60) saved.slot = e.slot;
        if (Number.isFinite(e.point?.x) && Number.isFinite(e.point?.y))
          saved.point = { x: e.point.x, y: e.point.y };
        (model.standingMirrors ??= {})[role] = saved;
      }
    }
  }
  return model;
}

export function missingEndpoints(model) {
  return model.trip === 'standing'
    ? ['start', 'end'].filter((role) => !model.elements.some((e) => e.role === role))
    : [];
}

export function standingEndpoint(role, length, saved) {
  const optic = { ...cavityOptic('flat', role === 'start' ? 0 : length), role };
  if (saved) {
    const { type, angle, radius } = saved;
    Object.assign(optic, { type, angle, radius });
  }
  if (!saved?.original) optic.standingOnly = true;
  return optic;
}

// Unfold the whole circuit, including any optics on the return leg. A plane
// mirror at an empty boundary adds no focusing power. These extra reflections
// belong only to the standing wave and must never become folds in the ring.
export function changeCavityTrip(model, trip) {
  if (model.trip === trip) return model;
  if (trip === 'standing') {
    const standing = readCavity({ ...model, trip });
    const missing = missingEndpoints(standing);
    const excess = standing.elements.length + missing.length - 60;
    if (excess > 0)
      throw Error(`Remove ${excess === 1 ? 'one optic' : 'two optics'} to make room for the standing-wave mirrors.`);
    const slot = (role) => model.standingMirrors?.[role]?.slot ?? Number.MAX_SAFE_INTEGER;
    for (const role of missing.sort((a, b) => slot(a) - slot(b)))
      standing.elements.splice(slot(role), 0, standingEndpoint(role, model.length, model.standingMirrors?.[role]));
    // Layout vertices follow optical order, independently of insertion order.
    if (standing.layout && missing.length && missing.every((role) => model.standingMirrors?.[role]?.point)) {
      const points = [...standing.layout];
      if (missing.includes('start')) points.unshift(model.standingMirrors.start.point);
      if (missing.includes('end')) points.push(model.standingMirrors.end.point);
      const folds = cavityStations(standing).filter(({o}) => isCavityMirror(o));
      if (points.length === folds.length && points.every((p, i) => !i ||
          Math.abs(Math.hypot(p.x - points[i-1].x, p.y - points[i-1].y) -
            (folds[i].o.z - folds[i-1].o.z)) < 1e-6)) standing.layout = points;
    }
    return standing;
  }
  const standingMirrors = {};
  const folds = cavityStations(model).filter(({ o }) => isCavityMirror(o));
  const fullLayout = model.layout?.length === folds.length;
  const lastShared = model.elements.findLastIndex((e) => !isStandingOnly(e));
  const elements = model.elements.filter((e, i) => {
    if (!isStandingOnly(e)) return true;
    // Older standing prescriptions had no standingOnly flag. Preserve the
    // mirror's shape and its optic number even after saving the ring to disk.
    const saved = { type: e.type, radius: e.radius, angle: e.angle };
    if (!e.standingOnly) saved.original = true;
    if (fullLayout) saved.point = e.role === 'start' ? model.layout[0] : model.layout.at(-1);
    if (i < lastShared || saved.original || (e.role === 'end' && i < model.elements.length - 1)) saved.slot = i;
    if (saved.slot != null || saved.point || e.type !== 'flat' || e.angle || e.radius !== cavityOptic('flat', 0).radius)
      standingMirrors[e.role] = saved;
    return false;
  });
  // A 2D layout applied in standing-wave mode may include the endpoints.
  const layout = fullLayout
    ? model.layout.filter((_, i) => !isStandingOnly(folds[i].o)) : model.layout;
  return readCavity({ ...model, trip, elements, layout: model.ringLayout ?? layout, standingMirrors });
}
const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const direction = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const along = (p, a, r) => ({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) });
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const near = (a, b) => Math.abs(a - b) < 1e-7 * Math.max(1, Math.abs(b));

export function stations(model) {
  return model.elements.map((e, index) => ({ ...e, index })).filter(isCavityMirror).sort((a, b) => a.z - b.z);
}

export function legLengths(model, mirrors) {
  const legs = mirrors.slice(1).map((e, i) => e.z - mirrors[i].z);
  if (model.trip === 'ring') legs.push(model.length - mirrors.at(-1).z + mirrors[0].z);
  return legs;
}

// One possible closed polygon for prescribed leg lengths. The longest side
// subtends the major arc when the circumcenter is outside the polygon.
function cyclicPolygon(legs) {
  const longest = Math.max(...legs);
  const index = legs.indexOf(longest);
  if (2 * longest >= legs.reduce((s, l) => s + l, 0))
    throw Error('Shorten the longest ring leg to less than half the perimeter.');
  const arcs = (diameter) => legs.map((l) => 2 * Math.asin(l / diameter));
  const sum = (values) => values.reduce((s, a) => s + a, 0);
  const major = sum(arcs(longest)) < 2 * Math.PI;
  const residual = (d) => {
    const angles = arcs(d);
    return major ? 2 * angles[index] - sum(angles) : sum(angles) - 2 * Math.PI;
  };
  let lo = longest, hi = 2 * longest;
  while (residual(hi) > 0 && hi < 1e9 * longest) hi *= 2;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (residual(mid) > 0) lo = mid;
    else hi = mid;
  }
  const angles = arcs(hi);
  if (major) angles[index] = 2 * Math.PI - angles[index];
  let heading = 0;
  const points = [{ x: 0, y: 0 }];
  for (let i = 0; i < legs.length - 1; i++) {
    points.push(along(points.at(-1), heading, legs[i]));
    heading += (angles[i] + angles[i+1]) / 2;
  }
  return points;
}

function checkedLegs(model, mirrors) {
  const ring = model.trip === 'ring';
  if (ring ? mirrors.length < 3 : mirrors[0]?.role !== 'start' || mirrors.at(-1)?.role !== 'end')
    throw Error(ring ? 'Add at least three ring mirrors.' : 'Add both endpoint mirrors first.');
  if (ring && (mirrors[0].z < 0 || mirrors.at(-1).z >= model.length))
    throw Error('Keep each mirror inside the ring and leave a positive return leg.');
  const legs = legLengths(model, mirrors);
  if (legs.some((l) => !(l >= 1e-6)))
    throw Error('Separate the mirrors and leave room for every leg.');
  if (ring && 2 * Math.max(...legs) >= model.length)
    throw Error('Shorten the longest ring leg to less than half the perimeter.');
  return legs;
}

export function startLayout(model) {
  const mirrors = stations(model);
  const ring = model.trip === 'ring';
  const legs = checkedLegs(model, mirrors);
  const saved = model.layout;
  if (Array.isArray(saved) && saved.length === mirrors.length &&
      legs.every((l, i) => near(distance(saved[i], saved[(i+1) % saved.length]), l)))
    return structuredClone(saved);
  let points;
  if (ring) {
    // Respect the crossed branch of the four-mirror preset.
    if (legs.length === 4 && near(legs[0], legs[2]) && near(legs[1], legs[3]) &&
        legs[1] > legs[0] && mirrors.every((e) => near(Math.abs(e.angle), Math.acos(legs[0]/legs[1]) / (2*rad)))) {
      const x = legs[0], y = Math.sqrt(legs[1] ** 2 - x ** 2);
      points = [{ x: 0, y: 0 }, { x, y: 0 }, { x: 0, y }, { x, y }];
    } else points = cyclicPolygon(legs);
  } else {
    points = [{ x: 0, y: 0 }];
    let heading = 0;
    for (const [i, length] of legs.entries()) {
      // A zero-incidence interior fold would exactly retrace the previous leg.
      if (i) heading += (i % 2 ? 1 : -1) * (180 - 2 * (Math.abs(mirrors[i].angle) || 45)) * rad;
      points.push(along(points.at(-1), heading, length));
    }
  }
  return points;
}

// The inward normal bisects directions to the previous and next centers.
// A standing-wave endpoint sends the ray straight back along its last leg.
export function reflectAt(points, i, ring) {
  const p = points[i];
  const before = points[i-1] ?? (ring ? points.at(-1) : points[1]);
  const next = points[i+1] ?? (ring ? points[0] : before);
  const back = direction(p, before);
  const turn = wrap(direction(p, next) - back);
  return { normal: back + turn / 2, angle: Math.abs(turn) / (2 * rad) };
}

// Check the central ray itself. Crossing empty space (e.g. a bow tie) is
// allowed, but passing through another mirror center on the way is not.
export function layoutError(points, mirrors, ring) {
  const tol = 1e-6;
  for (const [i, p] of points.entries()) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return 'Use finite mirror coordinates.';
    if (points.some((q, j) => j < i && distance(p, q) < tol))
      return 'Separate coincident mirrors in the 2D layout.';
  }
  for (const [i, p] of points.entries()) {
    if (!ring && (i === 0 || i === points.length - 1)) continue;
    const { angle } = reflectAt(points, i, ring);
    const name = 'Mirror ' + (mirrors[i].index + 1);
    if (angle >= 90 - tol) return name + ' is at grazing incidence. Move it off the straight beam line.';
    if (angle <= tol) return name + ' sends the beam straight back. Move the fold off the incoming path.';
  }
  for (let i = 0; i < points.length - (ring ? 0 : 1); i++) {
    const j = (i + 1) % points.length, a = points[i], b = points[j];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    for (const [k, p] of points.entries()) {
      if (i === k || j === k) continue;
      const rx = p.x - a.x, ry = p.y - a.y;
      const t = (rx * dx + ry * dy) / len;
      if (t > 0 && t < len && Math.abs(rx * dy - ry * dx) < tol * len)
        return `Mirror ${mirrors[k].index+1} blocks the leg from ${mirrors[i].index+1} to ${mirrors[j].index+1}. Move it in 2D.`;
    }
  }
  return '';
}

// Keep as many mounts as possible in place on a spacing edit. A moved
// vertex must lie on both circles centered at its two neighbors.
function reshape(points, legs, ring) {
  const n = points.length;
  const changed = legs.flatMap((l,i) => near(distance(points[i],points[(i+1)%n]),l) ? [] : [i]);
  if (!changed.length) return points;
  if (!ring) {
    const result = [points[0]];
    for (const [i, l] of legs.entries())
      result.push(along(result[i], direction(points[i], points[i+1]), l));
    return result;
  }
  let best, least = Infinity;
  for (const i of [changed[0], (changed[0]+1)%n]) {
    const prev = (i+n-1)%n, next = (i+1)%n;
    if (changed.some((j) => j !== i && j !== prev)) continue;
    const a = points[prev], b = points[next], d = distance(a,b);
    if (!d) continue;
    const x = (legs[prev]**2 - legs[i]**2 + d**2)/(2*d);
    const h = Math.sqrt(legs[prev]**2 - x**2);
    if (!(h > 1e-6)) continue;
    const base = along(a,direction(a,b),x);
    for (const side of [-1,1]) {
      const point = along(base,direction(a,b)+side*Math.PI/2,h);
      if (distance(points[i],point) < least) {
        least = distance(points[i],point);
        best = points.map((p,j) => i === j ? point : p);
      }
    }
  }
  return best;
}

// Use the very same centers for the bench, the 2D editor and the optical
// powers. Moving a lens, editing a radius or reopening a file never moves
// a mount. Rebuilding a path leaves all 1D stations and lengths untouched.
export function linkCavity(model, { keepAngles = false, refold = false } = {}) {
  const mirrors = stations(model), ring = model.trip === 'ring';
  let points;
  const sameCount = model.layout?.length === mirrors.length;
  if (keepAngles && sameCount) return model;
  try {
    if (sameCount) {
      points = reshape(model.layout, checkedLegs(model, mirrors), ring);
      // Avoid silently replacing a custom fold when a local move is
      // impossible. The editor offers a new polygon for explicit review.
      if (!points && !refold) return model;
    }
    if (!points) points = startLayout(model);
  } catch {
    // Keep an incomplete design editable. The check below reports why it
    // cannot be folded and keeps the previous mount locations for recovery.
    return model;
  }
  if (layoutError(points, mirrors, ring)) return { ...model, layout: points };
  const next = { ...model, layout: points, elements: model.elements.slice() };
  if (!ring && !sameCount && model.layout?.length === mirrors.filter((o) => !isStandingOnly(o)).length)
    next.ringLayout = model.layout;
  if (!keepAngles) for (const [i, { index }] of mirrors.entries()) {
    const angle = reflectAt(points, i, ring).angle;
    const optic = model.elements[index];
    if (Math.abs(optic.angle-angle) > 1e-10)
      next.elements[index] = { ...optic, angle };
  }
  return next;
}

export function checkGeometry(model) {
  const mirrors = stations(model), ring = model.trip === 'ring';
  let points;
  try { points = startLayout(model); }
  catch (err) { return { error: err.message }; }
  const error = layoutError(points, mirrors, ring);
  if (error) return { error, points };
  if (model.layout?.length === mirrors.length && model.layout.some((p,i) => !near(distance(p,points[i]),0)))
    return { error: 'The saved 2D positions disagree with the bench distances. Review the rebuilt path in 2D.', review: true };
  for (const [i,m] of mirrors.entries()) {
    const expected = reflectAt(points,i,ring).angle;
    if (Math.abs(Math.abs(m.angle)-expected) > 1e-6) {
      const why = !m.role && m.angle === 0 ? ' A 0° fold sends the beam back.' : '';
      return { points, mismatch: true, error:
        `Mirror ${m.index+1} has ${+m.angle.toFixed(7)}° incidence. The 2D path requires ${+expected.toFixed(7)}°.${why}` };
    }
  }
  return { points, error: '' };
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
  const elements = [...model.elements].sort(pathOrder);
  const steps = [];
  let error = '', opticalError = '',
    z = 0;
  const drift = (length, n = 1, medium) => {
    if (length > 0) steps.push({ length, n, medium, T: [1, length / n, 0, 1], S: [1, length / n, 0, 1] });
  };
  for (const e of elements) {
    const plate = isCavityPlate(e) ? cavityPlate(e, model.wavelength) : null;
    if (plate?.error) {
      opticalError = error = `${cavityTypes[e.type]} at ${e.z} mm. ${plate.error}`;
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
      steps.push({ T: [1, 0, -t, 1], S: [1, 0, -s, 1], optic: e.type, role: e.role,
        mirrorIndex: model.trip === 'ring' && isCavityMirror(e) ? model.elements.indexOf(e) : null });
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
    error = 'Increase the ring perimeter or move the last optic inward to leave room for the return leg.';
  if (!error && model.trip === 'ring' && elements.filter(isCavityMirror).length < 3)
    error = 'Add at least three steering mirrors for a folded ring and include its return leg in the perimeter.';
  // A full unfolded matrix can exist even if no polygon closes in 2D.
  const traceAvailable = !error;
  if (!error && model.trip === 'ring') {
    const folds = elements.filter(isCavityMirror);
    const legs = folds.map((e, i) => (i ? e.z - folds[i - 1].z : model.length + e.z - folds.at(-1).z));
    if (legs.some((l) => l <= 0 || l >= model.length / 2))
      error =
        'Separate the ring mirrors and shorten the longest leg to less than half the perimeter to allow a closed fold.';
  }
  return { steps, error, opticalError, traceAvailable, forwardCount };
}
function beam(x, y, n, lambda) {
  return { w: 1000 * Math.sqrt((lambda * (x * x + y * y)) / (Math.PI * y)), curvature: x / (n * (x * x + y * y)) };
}
export function solveCavity(model, sample = true, probeZ = NaN, { benchOnly = false, checkLayout = sample || !!model.layout } = {}) {
  const { steps, error, opticalError, traceAvailable, forwardCount } = path(model);
  const displayCount = benchOnly ? forwardCount : steps.length;
  const geometry = checkLayout ? checkGeometry(model) : null;
  if (geometry && error && !opticalError) geometry.error = error;
  const result = { error, opticalError, traceAvailable, geometry, axes: {}, length: steps.reduce((s, p) => s + (p.length || 0), 0) };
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
    const matrixStable = traceAvailable && Math.abs(trace) < 1 - 1e-12 && c !== 0;
    const stable = !error && matrixStable && !(model.layout && geometry?.error);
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
    result.axes[axis] = { trace, stable, matrixStable, samples, waists, probe, start, end: [x, y] };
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
  const trial = { ...model, elements, length };
  return model.layout && [...changes.keys()].some((i) => isCavityMirror(elements[i])) ? linkCavity(trial) : trial;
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

// Fixed in-plane folds. The bow tie visits (0,0), (200,0), (0,60),
// (200,60) in order. The triangle has a 200 mm base and 150 mm sides.
export function ringPreset(model, kind) {
  const bow = kind === 'bowtie';
  if (!bow && kind !== 'triangle') throw Error('Unknown ring layout.');
  const leg = bow ? Math.hypot(200, 60) : 150;
  const angle = (bow ? Math.atan2(60, 200) : Math.acos(100 / leg)) * 90 / Math.PI;
  const length = bow ? 400 + 2 * leg : 200 + 2 * leg;
  const positions = bow ? [0, 200, 200 + leg, 400 + leg] : [0, 200, 200 + leg];
  const elements = positions.map((z, i) => ({
    ...cavityOptic(i < 2 ? 'mirror' : 'flat', z),
    angle: !bow && i === 2 ? 90 - 2 * angle : angle,
    radius: 2 * length,
  }));
  const { wavelength, seed } = model;
  return { trip: 'ring', wavelength, seed, length, elements };
}

function reciprocal([x, y]) {
  const norm = x * x + y * y;
  return [x / norm, -y / norm];
}

// Cut the circuit at the target waist. For each mirror pair propagate
// forward to the first and backward to the second. Reflection subtracts
// real power from 1/Q. The imaginary part after propagation between them
// fixes the first power up to two roots. The second closes the real part.
function ringPairs(model, steps, target, consider) {
  const adjustable = (i) => i != null && (!target.keepPlanes || model.elements[i].type !== 'flat');
  let z = 0;
  for (const [i, step] of steps.entries()) {
    if (!step.length) continue;
    const offset = target.z - z;
    z += step.length;
    if (offset < 0 || offset > step.length) continue;
    const loop = [...steps.slice(i + 1), ...steps.slice(0, i)];
    for (const axis of ['T', 'S']) {
      if (target[axis] == null) continue;
      const y = Math.PI * target[axis] ** 2 / model.wavelength;
      let q = [-offset / step.n, y];
      const after = [];
      for (let j = loop.length - 1; j >= 0; j--) {
        after[j] = reciprocal(q);
        const [a, b, c, d] = loop[j][axis];
        q = transform(q, [d, -b, -c, a]);
      }
      q = [(step.length - offset) / step.n, y];
      for (const [j, first] of loop.entries()) {
        const [v, im] = reciprocal(q);
        q = transform(q, first[axis]);
        if (!adjustable(first.mirrorIndex)) continue;
        let matrix = identity;
        for (let k = j + 1; k < loop.length; k++) {
          const second = loop[k];
          const [a, b] = matrix;
          const between = matrix;
          matrix = multiply(second[axis], matrix);
          if (!adjustable(second.mirrorIndex) || !b) continue;
          const [out, imagOut] = after[k];
          const discriminant = im / imagOut - (b * im) ** 2;
          if (!(discriminant >= 0)) continue;
          for (const sign of [-1, 1]) {
            const h = (sign * Math.sqrt(discriminant) - a) / b;
            const [arriving] = reciprocal(transform(reciprocal([h, im]), between));
            const elements = model.elements.slice();
            for (const [index, power] of [[first.mirrorIndex, v - h], [second.mirrorIndex, arriving - out]]) {
              const e = elements[index];
              const cos = Math.cos(e.angle * Math.PI / 180);
              elements[index] = Math.abs(power * model.length) < 1e-12
                ? { ...e, type: 'flat' }
                : { ...e, type: 'mirror', radius: 2 * (axis === 'T' ? 1 / cos : cos) / power };
            }
            consider({ ...model, elements });
          }
        }
      }
    }
  }
}

function designRing(model, steps, target, score) {
  let best = null, quality = -Infinity;
  function consider(trial) {
    if (trial.elements.some((e) => !Number.isFinite(e.radius) || !e.radius)) return;
    const result = designSolve(trial);
    const stability = margin(result);
    if (!(stability > 0 && score(result) <= 1)) return;
    const changes = trial.elements.filter((e, i) => e.type !== model.elements[i].type).length;
    const value = stability / (1 + changes);
    if (value > quality) {
      best = trial;
      quality = value;
    }
  }
  consider(model);
  if (best) return best;
  ringPairs(model, steps, target, consider);
  if (best) return best;
  // A long return arm can make two real powers insufficient. Sample one
  // extra curvature and re-solve the pair, with a bounded interactive cost.
  const mirrors = model.elements.filter((e) => isCavityMirror(e) && (!target.keepPlanes || e.type !== 'flat'));
  if (mirrors.length < 3) return null;
  const budget = Math.min(64, Math.floor(4000 / mirrors.length ** 3));
  for (let n = 1; n <= budget; n++) {
    const radius = model.length / (n * 0.25);
    for (const e of mirrors) {
      const elements = model.elements.slice();
      elements[elements.indexOf(e)] = { ...e, type: 'mirror', radius };
      const trial = { ...model, elements };
      ringPairs(trial, path(trial).steps, target, consider);
    }
    // A matched return pair preserves symmetry in a four-fold bow tie.
    if (mirrors.length === 4) {
      const elements = model.elements.map((e) => mirrors.includes(e) ? { ...e, type: 'mirror', radius } : e);
      const trial = { ...model, elements };
      ringPairs(trial, path(trial).steps, target, consider);
    }
    if (quality > 0.1) break;
  }
  return best;
}

// Match the wavefront on both end mirrors by propagating from a real waist
// through the intervening optics. Q is reduced, so Im Q at a waist is
// pi*w^2/lambda0 even inside a crystal. Invert matrices towards the start.
export function designMirrors(model, target) {
  const score = waistScore(target);
  const { steps, forwardCount, error } = path(model);
  if (error) throw Error(error);
  if (model.trip === 'ring') return designRing(model, steps, target, score);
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
  // Changing a ring leg alone can invalidate the physical fold.
  // Prefer curvature changes at the original incidence angles.
  if (model.trip === 'ring' && nearest) {
    for (const [i, e] of model.elements.entries())
      if (isCavityMirror(e)) mirrorTrials(model, i, consider);
    if (best) return best;
  }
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
  const trial = linkCavity({ trip: model.trip, seed: model.seed, wavelength: model.wavelength, length, elements });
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

// A circuit can start inside the return leg. Keep both pieces in bench
// coordinates so the displayed seam never adds a second reflection.
export function returnLeg(model) {
  if (model.trip !== 'ring') return null;
  const folds = cavityStations(model).filter(({ o }) => isCavityMirror(o));
  if (folds.length < 3) return null;
  const first = folds[0], last = folds.at(-1);
  if (first.o.z < 0 || last.o.z >= model.length) return null;
  const length = model.length - last.o.z + first.o.z;
  return {
    first: first.i, last: last.i, length,
    midpoint: (last.o.z + length / 2) % model.length,
    spans: [[last.o.z, model.length], [0, first.o.z]].filter(([a,b]) => b > a),
  };
}

// A design alternative, separate from a bounded fit. Scale all stations
// together to preserve the fold angles. Keep the requested waist in absolute
// bench coordinates, and keep lens powers and material thicknesses fixed.
export function suggestSpacing(model, target) {
  const score = waistScore(target);
  const mirrors = model.elements.filter(isCavityMirror);
  const ring = model.trip === 'ring';
  if (ring && (mirrors.length < 3 || mirrors.length > 12)) return null;
  let best = null, quality = 0;
  function consider(trial, scale) {
    if (!trial) return;
    const result = designSolve(trial);
    const stability = margin(result);
    if (!(stability > 0 && score(result) <= 1)) return;
    const value = stability / (1 + 3 * Math.abs(Math.log(scale)));
    if (value > quality) {
      best = trial;
      quality = value;
    }
  }
  const scales = new Set([1]);
  for (let i = 1; i <= 64; i++) {
    scales.add(2 ** (i/20));
    scales.add(2 ** (-i/20));
  }
  if (target.z > 0) scales.add(2 * target.z / model.length);
  for (const scale of scales) {
    const length = model.length * scale;
    if (!Number.isFinite(length) || length < target.z || !(length > 0)) continue;
    const trial = { ...model, length, elements: model.elements.map((e) => ({ ...e, z: e.z * scale })) };
    if (model.layout) trial.layout = model.layout.map(({ x, y }) => ({ x: x * scale, y: y * scale }));
    if (designSolve(trial).error) continue;
    consider(trial, scale);
    if (!ring) {
      consider(designMirrors(trial, target), scale);
      continue;
    }
    // Try two focusing mirrors only. Leave existing flat folds untouched
    // when locked, otherwise allow the pair surrounding the target.
    const folds = cavityStations(trial).filter(({ o }) => isCavityMirror(o));
    const next = folds.findIndex(({ o }) => o.z > target.z);
    const right = next < 0 ? 0 : next;
    const pairs = [folds.filter(({ o }) => o.type !== 'flat')];
    if (!target.keepPlanes) pairs.push([folds.at(right-1), folds[right]]);
    for (const pair of pairs) {
      if (pair.length !== 2) continue;
      const elements = trial.elements.map((e, i) => !isCavityMirror(e) ? e :
        { ...e, type: pair.some((f) => f.i === i) ? 'mirror' : 'flat' });
      const design = designMirrors({ ...trial, elements }, { ...target, keepPlanes: true });
      if (design && pair.every(({ i }) => design.elements[i].type === 'mirror' && design.elements[i].radius > 0))
        consider(design, scale);
    }
  }
  return best;
}
