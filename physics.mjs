import { axisPrescription, isBehindSource, materialIndex, mirrorFocalLength, mirrorModel, mirrorProjection } from './prescription.mjs';
import { axialProfile, gradientSamples, indexInGradient } from './medium.mjs';

// Distances are in millimetres. Vacuum wavelength enters the public model in nm.
const EPS = 1e-8;
export const FIT_POSITION_TOLERANCE_MM = 0.001;
export const DEFAULT_WAIST_AREA_OVERLAP = 0.95;
const THICK_DEFAULTS = {
  lens: { r1: 50, r2: -50 },
  planoConvex: { r1: 50, r2: 0 },
  biConvex: { r1: 50, r2: -50 },
  asphere: { r1: 50, r2: 0, k1: -1 },
  window: { r1: 0, r2: 0 },
};

function number(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function positive(value, fallback) {
  return value > 0 && Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function surfaceParameters(element, surfaceIndex) {
  const defaults = THICK_DEFAULTS[element.type];
  const front = surfaceIndex === 1;
  let radius = number(element[front ? "r1" : "r2"], defaults?.[front ? "r1" : "r2"] ?? 0);
  if (element.type === "window") radius = 0;
  if (mirrorModel(element.type) && element.r1 == null) {
    radius = -2 * number(element.focalLength, 0);
  }
  return {
    c: radius === 0 ? 0 : 1 / radius,
    k: number(element[front ? "k1" : "k2"], front ? defaults?.k1 ?? 0 : 0),
    a4: number(element[front ? 'a4' : 'a4Rear'], 0),
    a6: number(element[front ? 'a6' : 'a6Rear'], 0),
  };
}

function sag(parameters, y) {
  const { c, k, a4, a6 } = parameters;
  const y2 = y * y;
  const radicand = 1 - (1 + k) * c * c * y2;
  if (radicand < -EPS) return NaN;
  return c * y2 / (1 + Math.sqrt(Math.max(0, radicand))) + y2 * y2 * (a4 + a6 * y2);
}

function sagSlope(parameters, y) {
  const { c, k, a4, a6 } = parameters;
  const y2 = y * y;
  const radialTerm = c * y / Math.sqrt(Math.max(EPS * EPS, 1 - (1 + k) * c * c * y2));
  return radialTerm + y * y2 * (4 * a4 + 6 * a6 * y2);
}

export function surfaceSag(element, surfaceIndex, y) {
  return sag(surfaceParameters(element, surfaceIndex), y);
}

function axialLength(element) {
  if (Object.hasOwn(THICK_DEFAULTS, element.type)) return positive(element.thickness, 4);
  if (element.type === 'gradient') return positive(element.gradientLength, 50);
  return 0;
}

function buildBench(model, axis = "X", dual = false, rayMode = false, axisymmetric = false) {
  const source = model.source ?? {};
  const z = number(source.z, 0);
  const elements = (model.elements ?? [])
    .filter((element) => Number.isFinite(element.z) && (rayMode || !['reflectingMirror', 'apertureStop'].includes(element.type)))
    .sort((a, b) => a.z - b.z);
  const right = Math.max(z + EPS, number(model.endZ, z + 500));
  const first = Math.min(z, elements[0]?.z ?? z);
  const left = first < z || rayMode
    ? first - Math.max(10, (right - first) * 0.12) : z;
  const warnings = new Set();
  const events = [];
  let n = positive(model.mediumN, 1);

  for (const original of elements) {
    const element = original.type === 'apertureStop' ? original : axisPrescription(original, axis);
    const other = dual ? axisPrescription(original, "Y") : element;
    const kind = element.type;
    const mirror = mirrorModel(kind, rayMode ? 'ray' : 'gaussian');
    const rearReflector = kind === 'reflectingMirror';
    const label = element.name || (rearReflector ? 'Reflecting mirror' : kind) || "Optic";
    const start = element.z;
    if (rearReflector && !isBehindSource(start, z)) {
      warnings.add(`${label} must be behind the source and was skipped.`);
      continue;
    }
    if (start > right) {
      warnings.add(`${label} is beyond the end of the bench and was skipped.`);
      break;
    }
    const event = {
      kind, mirror, id: original.id, start, end: start + axialLength(element), nLeft: n, nRight: n, label,
      radius: positive(element.diameter, 25.4) / 2,
      radiusY: positive(other.diameter, 25.4) / 2,
    };
    if (Object.hasOwn(THICK_DEFAULTS, kind)) {
      const glass = materialIndex(element, positive(source.wavelengthNm, 1064));
      if (glass === null) {
        warnings.add(`${label} is outside its material's wavelength range and was skipped.`);
        continue;
      }
      event.glass = positive(glass, 1.5168);
      event.front = surfaceParameters(element, 1);
      event.rear = surfaceParameters(element, 2);
      event.frontY = surfaceParameters(other, 1);
      event.rearY = surfaceParameters(other, 2);
    } else if (mirror === 'reflecting') {
      event.front = surfaceParameters(element, 1);
      if (rearReflector && !(event.front.c > 0)) {
        warnings.add(`${label} requires a positive curvature radius and was skipped.`);
        continue;
      }
      const tilt = rearReflector || axisymmetric ? 0 : number(element.incidenceDeg, 0) * Math.PI / 180;
      event.cos = Math.cos(tilt);
      event.sin = Math.sin(tilt);
    } else if (mirror === 'steering') {
      event.focalLength = mirrorFocalLength(original, axis);
      event.focalLengthY = dual ? mirrorFocalLength(original, "Y") : event.focalLength;
      if (axis === "X") event.radius *= mirrorProjection(original);
    } else if (kind === "thinLens") {
      event.focalLength = number(element.focalLength, 75);
      event.focalLengthY = number(other.focalLength, 75);
      if (Math.min(Math.abs(event.focalLength), Math.abs(event.focalLengthY)) < EPS) {
        warnings.add(`${label} was skipped because its focal length is zero.`);
        continue;
      }
    } else if (kind === "apertureStop") {
      if (!Number.isFinite(element.diameter) || element.diameter <= 0) {
        warnings.add('The aperture stop requires a positive clear diameter and was skipped.');
        continue;
      }
    } else if (kind === "boundary") {
      event.nRight = positive(element.n, positive(element.nEnd, n));
    } else if (kind === "gradient") {
      try {
        event.profile = axialProfile({ ...element, nEnd: positive(element.nEnd, positive(element.n, n)) }, start, event.end, n);
        event.nRight = event.profile.at(-1);
      } catch (error) {
        warnings.add(`${label} was skipped. ${error.message}`);
        continue;
      }
    } else {
      warnings.add(`${label} has an unsupported optic type.`);
      continue;
    }

    if (event.end > right + EPS) {
      warnings.add(`${label} extends beyond the end of the bench and was skipped.`);
      continue;
    }
    const previous = events.at(-1);
    if (previous && start < previous.end - EPS) {
      warnings.add(`${label} overlaps ${previous.label} and was skipped.`);
      continue;
    }
    if (event.front && (!validSurfaces(event) || (dual && !validSurfaces(event, "Y")))) {
      warnings.add(`${label} has invalid geometry at its clear aperture and was skipped.`);
      continue;
    }
    events.push(event);
    n = event.nRight;
  }

  const index = events.findIndex((event) => event.start >= z - EPS || event.end > z + EPS);
  return { source, z, left, right, events, index, n: initialIndex(events, z, model.mediumN), warnings };
}

function validSurfaces(event, suffix = "") {
  const aperture = event["radius" + suffix];
  const frontSurface = event["front" + suffix];
  const rearSurface = event["rear" + suffix];
  for (let index = 0; index <= 16; index++) {
    const y = aperture * index / 16;
    const front = sag(frontSurface, y);
    const rear = rearSurface ? sag(rearSurface, y) : 0;
    if (!Number.isFinite(front) || !Number.isFinite(rear)) return false;
    if (rearSurface && event.end + rear <= event.start + front + EPS) return false;
  }
  return true;
}

function initialIndex(events, z, mediumN) {
  let n = positive(mediumN, 1);
  for (const event of events) {
    if (z <= event.start + EPS) break;
    if (z < event.end - EPS) {
      return event.kind === "gradient" ? indexInGradient(event, z) : event.glass;
    }
    n = event.nRight;
  }
  return n;
}

function walkBench(bench, visit) {
  for (let index = bench.index; index >= 0 && index < bench.events.length; index++) {
    const event = bench.events[index];
    const inside = index === bench.index && bench.z > event.start + EPS && bench.z < event.end - EPS;
    if (visit(event, inside) === "stop") return false;
  }
  return true;
}

function mediaRegions(bench) {
  const changes = bench.events.filter((event) => event.kind === "boundary" || event.kind === "gradient");
  return changes.flatMap((event, index) => {
    const next = changes[index + 1]?.start ?? bench.right;
    const downstream = { id: event.id, start: event.end, end: next, n: event.nRight };
    return event.profile
      ? [{ id: event.id, start: event.start, end: event.end, profile: event.profile }, downstream]
      : [downstream];
  });
}

function transformQ(q, c) {
  // Thin interface in reduced coordinates: q' = q / (1 + C q).
  const a = 1 + c * q.re;
  const b = c * q.im;
  const denominator = a * a + b * b;
  return { re: (q.re * a + q.im * b) / denominator, im: q.im / denominator };
}

function reducedLength(length, nFrom, nTo) {
  const change = nTo - nFrom;
  if (Math.abs(change) <= EPS * nFrom) return length / nFrom;
  return length * Math.log1p(change / nFrom) / change;
}

function beamRadius(q, lambda) {
  return Math.hypot(q.re, q.im) * Math.sqrt(lambda / (Math.PI * q.im));
}

function gaussian(model, collectSamples) {
  const bench = buildBench(model, "X", model.source?.elliptical === true);
  const { source, warnings } = bench;
  const lambda = positive(source.wavelengthNm, 1064) * 1e-6;
  const waistX = positive(source.waistX, 0.75);
  const waistY = source.elliptical ? positive(source.waistY, waistX) : waistX;
  const zX = number(source.waistPositionX, bench.z);
  const zY = source.elliptical ? number(source.waistPositionY, zX) : zX;
  let n = bench.n;
  let z = bench.z;
  let qx = { re: (z - zX) / n, im: Math.PI * waistX * waistX / lambda };
  let qy = { re: (z - zY) / n, im: Math.PI * waistY * waistY / lambda };
  const samples = [];
  const sample = (position, index, b = 0) => {
    if (!collectSamples) return;
    samples.push({
      z: position, n: index, branch: 0,
      wx: beamRadius({ re: qx.re + b, im: qx.im }, lambda),
      wy: beamRadius({ re: qy.re + b, im: qy.im }, lambda),
    });
  };
  sample(z, n);

  function propagate(to) {
    const length = to - z;
    if (length <= EPS) {
      return;
    }
    if (collectSamples) {
      const steps = clamp(Math.ceil(length / ((bench.right - bench.left) / 240)), 6, 240);
      for (let i = 1; i <= steps; i++) {
        const fraction = i / steps;
        sample(z + length * fraction, n, length * fraction / n);
      }
    }
    const b = length / n;
    qx.re += b;
    qy.re += b;
    z = to;
  }

  function power(cx, cy) {
    qx = transformQ(qx, cx);
    qy = transformQ(qy, cy);
  }

  function refract(x, y, nextN) {
    const factor = n - nextN;
    power(factor * x.c, factor * y.c);
    n = nextN;
  }

  function checkAperture(event) {
    if (beamRadius(qx, lambda) > event.radius || beamRadius(qy, lambda) > event.radiusY) {
      warnings.add(`${event.label} clips the 1/e² beam envelope. ABCD propagation omits diffraction.`);
    }
  }

  walkBench(bench, (event, inside) => {
    if (!inside) propagate(event.start);

    if (event.kind === "gradient") {
      n = indexInGradient(event, z);
      sample(z, n);
      for (const point of gradientSamples(event, z, collectSamples ? 32 : 1)) {
        const distance = reducedLength(point.z - z, n, point.n);
        qx.re += distance;
        qy.re += distance;
        z = point.z;
        n = point.n;
        sample(z, n);
      }
    } else if (event.kind === "boundary") {
      n = event.nRight;
    } else {
      if (!inside) checkAperture(event);
      if (event.kind === "thinLens" || event.mirror === 'steering') {
        power(-n / event.focalLength, -n / event.focalLengthY);
      } else {
        if (!inside) refract(event.front, event.frontY, event.glass);
        propagate(event.end);
        checkAperture(event);
        refract(event.rear, event.rearY, event.nRight);
      }
    }
    sample(z, n);
  });

  const output = {
    waistX: null, waistY: null, positionX: null, positionY: null, rayleighX: null, rayleighY: null,
    n, virtualX: null, virtualY: null,
  };
  if ([qx.re, qx.im, qy.re, qy.im].every(Number.isFinite)) {
    output.waistX = Math.sqrt(lambda * qx.im / Math.PI);
    output.waistY = Math.sqrt(lambda * qy.im / Math.PI);
    output.positionX = z - n * qx.re;
    output.positionY = z - n * qy.re;
    output.rayleighX = n * qx.im;
    output.rayleighY = n * qy.im;
    output.virtualX = bench.index >= 0 && qx.re > EPS;
    output.virtualY = bench.index >= 0 && qy.re > EPS;
    propagate(bench.right);
  } else {
    warnings.add("The Gaussian beam calculation became singular.");
  }
  return { samples, output, warnings: [...warnings], ...(collectSamples && { regions: mediaRegions(bench) }) };
}

export function simulateGaussian(model) {
  return gaussian(model, true);
}

function advanceToPlane(ray, z) {
  const distance = (z - ray.z) / ray.dz;
  if (distance < -EPS || !Number.isFinite(distance)) return false;
  ray.y += ray.dy * distance;
  ray.x += ray.dx * distance;
  ray.z = z;
  return true;
}

function apertureInterval(start, component, low, high) {
  if (Math.abs(component) < EPS) return start >= low && start <= high ? [-Infinity, Infinity] : [1, 0];
  const a = (low - start) / component;
  const b = (high - start) / component;
  return [Math.min(a, b), Math.max(a, b)];
}

function radialInterval(ray, radius) {
  if (ray.x === 0 && ray.dx === 0) return apertureInterval(ray.y, ray.dy, -radius, radius);
  const a = ray.dx ** 2 + ray.dy ** 2;
  const b = ray.x * ray.dx + ray.y * ray.dy;
  const c = ray.x ** 2 + ray.y ** 2 - radius ** 2;
  if (a < EPS * EPS) return c <= 0 ? [-Infinity, Infinity] : [1, 0];
  const discriminant = b * b - a * c;
  if (discriminant < 0) return [1, 0];
  const root = Math.sqrt(discriminant);
  return [(-b - root) / a, (-b + root) / a];
}

function surfaceIntersection(ray, vertex, surface, radius) {
  // Each sag term is bounded in absolute value by its magnitude at the rim.
  const extent = Math.abs(sag({ ...surface, a4: 0, a6: 0 }, radius))
    + Math.abs(surface.a4) * radius ** 4 + Math.abs(surface.a6) * radius ** 6 + EPS;
  const [zMin, zMax] = apertureInterval(ray.z, ray.dz, vertex - extent, vertex + extent);
  const [yMin, yMax] = radialInterval(ray, radius + EPS);
  const start = Math.max(0, zMin, yMin);
  const end = Math.min(zMax, yMax);
  if (start > end || !Number.isFinite(end)) return null;

  const difference = (t) => {
    const r = Math.min(radius, Math.hypot(ray.y + ray.dy * t, ray.x + ray.dx * t));
    return ray.z + ray.dz * t - vertex - sag(surface, r);
  };
  let previousT = start;
  let previousValue = difference(start);
  if (Math.abs(previousValue) < EPS) return start;
  for (let index = 1; index <= 24; index++) {
    const t = start + (end - start) * index / 24;
    const value = difference(t);
    if (Math.abs(value) < EPS) return t;
    if (Math.sign(value) !== Math.sign(previousValue)) {
      let lower = previousT;
      let upper = t;
      for (let iteration = 0; iteration < 44 && upper - lower > EPS; iteration++) {
        const middle = (lower + upper) / 2;
        if (Math.sign(difference(middle)) === Math.sign(previousValue)) lower = middle;
        else upper = middle;
      }
      return (lower + upper) / 2;
    }
    previousT = t;
    previousValue = value;
  }
  return null;
}

function hitSurface(ray, vertex, surface, radius) {
  const distance = surfaceIntersection(ray, vertex, surface, radius);
  if (distance == null) {
    advanceToPlane(ray, vertex);
    return false;
  }
  ray.z += ray.dz * distance;
  ray.y += ray.dy * distance;
  ray.x += ray.dx * distance;
  return true;
}

function refractRay(ray, surface, fromN, toN) {
  const radius = Math.hypot(ray.y, ray.x);
  const slope = surface ? sagSlope(surface, radius) : 0;
  const norm = Math.hypot(1, slope);
  const normalZ = 1 / norm;
  const radialNormal = radius ? -slope / (norm * radius) : 0;
  const normalY = radialNormal * ray.y;
  const normalX = radialNormal * ray.x;
  const normal = ray.dz * normalZ + ray.dy * normalY + ray.dx * normalX;
  const ratio = fromN / toN;
  const tangentSquared = Math.max(0, 1 - normal * normal) * ratio * ratio;
  if (tangentSquared >= 1) return false;
  const correction = Math.sign(normal) * Math.sqrt(1 - tangentSquared) - ratio * normal;
  ray.dz = ratio * ray.dz + correction * normalZ;
  ray.dy = ratio * ray.dy + correction * normalY;
  ray.dx = ratio * ray.dx + correction * normalX;
  return true;
}

function gradientOffset(length, nFrom, nTo, momentum) {
  if (momentum === 0) return 0;
  const p = Math.abs(momentum);
  const change = nTo - nFrom;
  const axial = (n) => Math.sqrt(Math.max(0, (n - p) * (n + p)));
  const from = axial(nFrom);
  const to = axial(nTo);
  if (change === 0) return length * momentum / from;
  // Difference of acosh terms, rearranged to retain precision for a shallow ramp.
  const ratio = (1 + (nTo + nFrom) / (from + to)) / (nFrom + from);
  return length * momentum * Math.log1p(change * ratio) / change;
}

function mirrorHit(ray, event) {
  const { start, cos, sin, front, radius } = event;
  const local = {
    z: (ray.z - start) * cos + ray.y * sin,
    y: ray.y * cos - (ray.z - start) * sin,
    dz: ray.dz * cos + ray.dy * sin,
    dy: ray.dy * cos - ray.dz * sin,
    x: ray.x, dx: ray.dx,
  };
  const distance = surfaceIntersection(local, 0, front, radius);
  if (distance == null) return null;
  const pupil = local.y + distance * local.dy;
  const x = local.x + distance * local.dx;
  ray.z += distance * ray.dz;
  ray.y += distance * ray.dy;
  ray.x = x;
  const radial = Math.hypot(pupil, x);
  const slope = sagSlope(front, radial);
  const gradient = radial ? slope / radial : 0;
  const normalZ = cos + gradient * pupil * sin;
  const normalY = sin - gradient * pupil * cos;
  const normalX = -gradient * x;
  const factor = 2 * (ray.dz * normalZ + ray.dy * normalY + ray.dx * normalX) / (1 + slope * slope);
  if (event.kind === 'reflectingMirror' && (factor >= 0 || ray.dz - factor * normalZ <= EPS)) return null;
  ray.dz -= factor * normalZ;
  ray.dy -= factor * normalY;
  ray.dx -= factor * normalX;
  return pupil;
}

function traceOne(bench, angle, collectPoints, azimuth = 0) {
  const { source, events } = bench;
  const sine = Math.sin(angle);
  const ray = { z: bench.z, y: number(source.y, 0), x: 0, dz: Math.cos(angle), dy: sine * Math.cos(azimuth), dx: sine * Math.sin(azimuth) };
  const launchedBackward = ray.dz < -EPS;
  let n = bench.n;
  let status = "transmitted";
  let reflectionCount = 0;
  let lastOptic = null;
  let pupil = 0;
  let imageOrigin = { z: ray.z, y: ray.y };
  const points = [];
  const point = () => {
    if (!collectPoints) return;
    const previous = points.at(-1);
    if (!previous || Math.abs(previous.z - ray.z) > EPS || Math.abs(previous.y - ray.y) > EPS || Math.abs(previous.x - ray.x) > EPS) {
      points.push({ z: ray.z, y: ray.y, x: ray.x });
    }
  };
  function miss() {
    if (source.fullCircle || launchedBackward) return false;
    status = "clipped";
    return true;
  }
  point();

  let direction = Math.sign(ray.dz);
  let index = direction > 0 ? bench.index : events.findLastIndex((event) => event.start <= bench.z + EPS);
  let first = true;
  let budget = 4 * events.length + 16;
  while (Math.abs(ray.dz) > EPS && index >= 0 && index < events.length && budget-- > 0) {
    const event = events[index];
    const arrival = direction;
    const inside = first && bench.z > event.start + EPS && bench.z < event.end - EPS;
    const forward = direction > 0;
    const entrance = forward ? event.start : event.end;
    const exit = forward ? event.end : event.start;
    const exteriorN = forward ? event.nRight : event.nLeft;
    first = false;
    let apertureHeight = null;

    if (event.mirror === 'reflecting') {
      if (event.kind === 'reflectingMirror' && forward) {
        index++;
        continue;
      }
      apertureHeight = mirrorHit(ray, event);
      if (apertureHeight == null) {
        if (miss()) {
          advanceToPlane(ray, entrance);
          point();
          break;
        }
      } else {
        point();
        reflectionCount++;
        direction = Math.sign(ray.dz);
      }
    } else if (event.front) {
      const firstSurface = forward ? event.front : event.rear;
      const secondSurface = forward ? event.rear : event.front;
      if (!inside && !hitSurface(ray, entrance, firstSurface, event.radius)) {
        if (miss()) { point(); break; }
        index += direction;
        continue;
      }
      point();
      if (!inside && !refractRay(ray, firstSurface, n, event.glass)) {
        status = "tir";
        break;
      }
      if (ray.dz * direction <= EPS) {
        status = "invalid";
        break;
      }
      if (!hitSurface(ray, exit, secondSurface, event.radius)) {
        point();
        status = "clipped";
        break;
      }
      point();
      if (!refractRay(ray, secondSurface, event.glass, exteriorN)) {
        status = "tir";
        break;
      }
      if (ray.dz * direction <= EPS) {
        status = "invalid";
        break;
      }
      n = exteriorN;
      apertureHeight = ray.y;
    } else {
      if (!inside && !advanceToPlane(ray, entrance)) {
        status = "invalid";
        break;
      }
      point();
      if (event.kind === 'detector') {
        status = Math.hypot(ray.y, ray.x) <= event.radius + EPS ? 'detected' : 'missedDetector';
        break;
      } else if (event.kind === "gradient") {
        const entranceN = indexInGradient(event, ray.z);
        if (!inside && !refractRay(ray, null, n, entranceN)) {
          status = "tir";
          break;
        }
        n = entranceN;
        const py = n * ray.dy;
        const px = n * ray.dx;
        const p = Math.hypot(py, px);
        const unitY = p ? py / p : 0;
        const unitX = p ? px / p : 0;
        for (const sample of gradientSamples(event, ray.z, collectPoints ? 16 : 1, direction)) {
          const distance = Math.abs(sample.z - ray.z);
          if (sample.n <= p) {
            const toTurn = distance * (p - n) / (sample.n - n);
            const shift = gradientOffset(toTurn, n, p, p);
            ray.y += shift * unitY;
            ray.x += shift * unitX;
            ray.z += direction * toTurn;
            point();
            status = "tir";
            break;
          }
          const shift = gradientOffset(distance, n, sample.n, p);
          ray.y += shift * unitY;
          ray.x += shift * unitX;
          ray.z = sample.z;
          n = sample.n;
          point();
        }
        if (status === "tir") break;
        ray.dy = py / n;
        ray.dx = px / n;
        ray.dz = direction * Math.sqrt(1 - (p / n) ** 2);
      } else if (event.kind === "boundary") {
        if (!refractRay(ray, null, n, exteriorN)) {
          status = "tir";
          break;
        }
        n = exteriorN;
      } else if (event.kind === 'apertureStop') {
        if (Math.hypot(ray.y, ray.x) > event.radius + EPS) {
          status = 'blocked';
          break;
        }
        if (!lastOptic) apertureHeight = ray.y;
      } else if (Math.hypot(ray.y, ray.x) <= event.radius + EPS) {
        const slope = ray.dy / Math.abs(ray.dz) - ray.y / event.focalLength;
        const slopeX = ray.dx / Math.abs(ray.dz) - ray.x / event.focalLength;
        const norm = Math.hypot(1, slope, slopeX);
        ray.dz = direction / norm;
        ray.dy = slope / norm;
        ray.dx = slopeX / norm;
        apertureHeight = ray.y;
      } else if (miss()) break;
    }
    if (apertureHeight !== null) {
      lastOptic = { key: (event.id ?? `optic-${index}`) + (arrival > 0 ? ":+" : ":-"),
        label: event.label, kind: event.kind };
      pupil = apertureHeight / event.radius;
    }
    if ((apertureHeight !== null && event.kind !== 'apertureStop') || event.kind === 'boundary' || event.kind === 'gradient') {
      imageOrigin = { z: ray.z, y: ray.y };
    }
    index += direction;
  }
  if (budget < 0) status = "invalid";
  const exit = status === "transmitted" || status === 'detected' ? { ...ray, n, imageOrigin } : null;
  if (status === 'transmitted' && collectPoints) {
    // Limit uncollected grazing rays to a finite plot extent.
    const side = Math.max(10, (bench.right - bench.left) * .5);
    const axial = Math.abs(ray.dz) > EPS ? ((ray.dz > 0 ? bench.right : bench.left) - ray.z) / ray.dz : Infinity;
    const [, lateral] = radialInterval(ray, side);
    const distance = Math.max(0, Math.min(axial, lateral));
    if (Number.isFinite(distance)) {
      ray.z += distance * ray.dz;
      ray.y += distance * ray.dy;
      ray.x += distance * ray.dx;
      point();
    }
  }
  return { points, status, exit, angle, lastOptic, pupil, reflectionCount, launchedBackward };
}

function rayAngles(bench, rayCount) {
  const fan = (center, width) => Array.from({ length: rayCount }, (_, index) =>
    center + width * (2 * index / (rayCount - 1) - 1));
  function aimAtPupil(event) {
    const sourceY = number(bench.source.y, 0);
    const center = Math.atan2(-sourceY, event.start - bench.z);
    const edge = (sign) => {
      const y = sign * event.radius;
      const sagZ = event.mirror === 'reflecting' ? sag(event.front, y) : 0;
      const z = event.start + sagZ * (event.cos ?? 1) - y * (event.sin ?? 0);
      const h = sagZ * (event.sin ?? 0) + y * (event.cos ?? 1);
      const offset = Math.atan2(h - sourceY, z - bench.z) - center;
      return Math.atan2(Math.sin(offset), Math.cos(offset));
    };
    const low = edge(-1);
    const high = edge(1);
    return fan(center + (low + high) / 2, Math.abs(high - low) / 2);
  }
  function unique(angles) {
    return [...new Map(angles.map((angle) => {
      const wrapped = Math.atan2(Math.sin(angle), Math.cos(angle));
      const direction = Math.abs(Math.abs(wrapped) - Math.PI) < 1e-9 ? Math.PI : wrapped;
      return [Math.round(direction * 1e9), direction];
    })).values()];
  }

  const rearMirror = bench.events.findLast(({ mirror, start }) => mirror === 'reflecting' && start < bench.z - EPS);
  if (!bench.source.fullCircle) {
    const rear = [-60, -30, 0, 30, 60].map((angle) => Math.PI + angle * Math.PI / 180);
    if (rearMirror) rear.push(...aimAtPupil(rearMirror));
    const forward = fan(0, clamp(number(bench.source.halfAngleDeg, 7), 0, 89.5) * Math.PI / 180);
    return [...unique(rear), ...forward];
  }

  const background = Array.from({ length: 72 }, (_, i) => 2 * Math.PI * i / 72);
  const optics = bench.events.filter(({ kind }) => kind !== "boundary" && kind !== "gradient");
  const entrances = new Set([optics.findLast(({ start }) => start < bench.z), optics.find(({ start }) => start >= bench.z), rearMirror]);
  const aimed = [...entrances].filter(Boolean).flatMap(aimAtPupil);
  return unique([...background, ...aimed]).sort((a, b) => a - b);
}

function chiefRay(bundle) {
  return bundle.reduce((a, b) => Math.abs(a.pupil) < Math.abs(b.pupil) ||
    (Math.abs(a.pupil) === Math.abs(b.pupil) && Math.abs(a.angle) <= Math.abs(b.angle)) ? a : b).exit;
}

function collectImageRays(rays, source) {
  const groups = new Map();
  for (const ray of rays) {
    if (!ray.exit || (source.fullCircle && !ray.lastOptic) ||
      (!source.fullCircle && ray.launchedBackward && !ray.reflectionCount)) continue;
    const key = ray.lastOptic?.key ?? "source:+";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ray);
  }
  for (const [key, bundle] of groups) {
    const chief = chiefRay(bundle);
    groups.set(key, bundle.filter(({ exit }) => exit.dz * chief.dz + exit.dy * chief.dy > EPS));
  }
  const paths = [...groups].map(([key, bundle]) => ({
    key, label: bundle[0].lastOptic?.label ?? "Direct fan", kind: bundle[0].lastOptic?.kind,
    count: bundle.length, reflected: bundle.filter((ray) => ray.reflectionCount).length,
  })).sort((a, b) => Number(b.count >= 2) - Number(a.count >= 2)
    || Number(b.reflected > 0 && b.reflected < b.count) - Number(a.reflected > 0 && a.reflected < a.count)
    || Number(b.reflected > 0) - Number(a.reflected > 0) || b.count - a.count);
  const selected = paths.find(({ key }) => key && key === source.rayImagePath) ?? paths[0];
  return { bundle: groups.get(selected?.key) ?? [], paths, selected };
}

function sourceAperture(bundle, n, direction) {
  const angles = bundle.filter(({ angle }) => direction * Math.cos(angle) > EPS)
    .map(({ angle }) => Math.atan2(Math.sin(angle), direction * Math.cos(angle)));
  if (angles.length < 2) return null;
  return n * Math.sin((Math.max(...angles) - Math.min(...angles)) / 2);
}

function collectedSolidAngle(rays, collected) {
  let solidAngle = 0;
  for (const direction of [1, -1]) {
    const samples = new Map();
    for (const ray of rays) {
      const axial = direction * Math.cos(ray.angle);
      if (axial < -EPS) continue;
      const polar = Math.atan2(Math.abs(Math.sin(ray.angle)), Math.max(0, axial));
      const key = Math.round(polar * 1e9);
      const previous = samples.get(key);
      samples.set(key, { polar, accepted: !!previous?.accepted || collected.has(ray) });
    }
    let previous = null;
    for (const sample of [...samples.values()].sort((a, b) => a.polar - b.polar)) {
      // Rotate each sampled accepted interval about the bench axis. Keep the
      // two emission hemispheres separate even when their image cones overlap.
      if (previous?.accepted && sample.accepted) {
        solidAngle += 2 * Math.PI * (Math.cos(previous.polar) - Math.cos(sample.polar));
      }
      previous = sample;
    }
  }
  return solidAngle;
}

function focus(bundle, total, collectPoints) {
  const output = {
    focusZ: null, focusY: null, na: null, focusConeNA: null, focusHalfAngleDeg: null,
    rms: null, transmitted: bundle.length,
    reflected: bundle.filter((ray) => ray.reflectionCount).length, total, n: null, virtual: null,
  };
  if (bundle.length < 2) return { output, fan: [] };
  const chief = chiefRay(bundle);
  const { dz, dy } = chief;
  const lines = bundle.map(({ exit, pupil }) => {
    const axial = exit.dz * dz + exit.dy * dy;
    const transverse = exit.dy * dz - exit.dz * dy;
    const slope = transverse / axial;
    const z = (exit.z - chief.z) * dz + (exit.y - chief.y) * dy;
    const height = (exit.y - chief.y) * dz - (exit.z - chief.z) * dy - z * slope;
    const origin = (exit.imageOrigin.z - chief.z) * dz + (exit.imageOrigin.y - chief.y) * dy;
    return { slope, height, origin, pupil, angle: Math.atan2(transverse, axial), aperture: exit.n * Math.abs(transverse) };
  });
  const count = lines.length;
  const mean = (key) => lines.reduce((sum, line) => sum + line[key], 0) / count;
  const meanSlope = mean("slope");
  const meanHeight = mean("height");
  const variance = lines.reduce((sum, line) => sum + (line.slope - meanSlope) ** 2, 0);
  output.n = chief.n;
  output.na = Math.max(...lines.map((line) => line.aperture));
  if (variance <= EPS * EPS) return { output, fan: [] };
  const covariance = lines.reduce((sum, line) => sum + (line.slope - meanSlope) * (line.height - meanHeight), 0);
  const distance = -covariance / variance;
  const centroid = meanHeight + meanSlope * distance;
  output.focusZ = chief.z + distance * dz - centroid * dy;
  output.focusY = chief.y + distance * dy + centroid * dz;
  output.rms = Math.sqrt(lines.reduce((sum, line) => sum + (line.height + line.slope * distance - centroid) ** 2, 0) / count);
  output.virtual = lines.some((line) => distance < line.origin - EPS);
  if (!output.virtual && bundle.every(({ exit }) => Math.abs(exit.n - chief.n) <= EPS * chief.n)) {
    const angles = lines.map(({ angle }) => angle);
    const halfAngle = (Math.max(...angles) - Math.min(...angles)) / 2;
    output.focusHalfAngleDeg = halfAngle * 180 / Math.PI;
    output.focusConeNA = chief.n * Math.sin(halfAngle);
  }
  const fan = collectPoints && bundle[0].lastOptic ? lines.map(({ height, slope, pupil }) => ({
    pupil, transverse: height + distance * slope - centroid,
  })) : [];
  return { output, fan };
}

function trace(model, collectPoints, axis = "X") {
  const bench = buildBench(model, axis, false, true);
  const rayCount = Math.round(clamp(positive(bench.source.rayCount, 21), 3, 201));
  const rays = rayAngles(bench, rayCount).map((angle) => traceOne(bench, angle, collectPoints));
  const { bundle, paths, selected } = collectImageRays(rays, bench.source);
  const { output, fan } = focus(bundle, rays.length, collectPoints);
  const collected = new Set(bundle);
  if (collectPoints) {
    output.sourceNAForward = sourceAperture(bundle, bench.n, 1);
    output.sourceNABackward = sourceAperture(bundle, bench.n, -1);
    output.blockedByStops = rays.filter(({ status }) => status === 'blocked').length;
    if (!bench.source.elliptical && Math.abs(number(bench.source.y, 0)) <= EPS &&
      !model.elements?.some(({ type, incidenceDeg }) => type !== 'reflectingMirror' && mirrorModel(type) && Math.abs(incidenceDeg ?? 0) > EPS)) {
      output.collectedSolidAngle = collectedSolidAngle(rays, collected);
    }
  }
  if (rays.some((ray) => ray.status === "clipped")) bench.warnings.add("Some rays miss a clear aperture.");
  if (rays.some((ray) => ray.status === "tir")) bench.warnings.add("Some rays reach total internal reflection and leave the sequential trace.");
  if (rays.some((ray) => ray.status === "invalid")) bench.warnings.add("Some rays leave the sequential bench or exceed the reflection limit.");
  if (output.transmitted >= 2 && output.focusZ == null) bench.warnings.add("The collected fan has no finite focus.");
  return {
    output, warnings: [...bench.warnings],
    ...(collectPoints && {
      rays: rays.map(({ points, status, reflectionCount, launchedBackward }, i) => ({
        points, status, launchedBackward, reflected: reflectionCount > 0, collected: collected.has(rays[i]),
      })),
      fan, paths, imagePath: selected?.key ?? "", left: bench.left,
      ...(axis === "X" && { regions: mediaRegions(bench) }),
    }),
  };
}

function traceAxes(model, collectPoints) {
  const x = trace(model, collectPoints);
  if (!model.source?.elliptical) return x;
  const y = trace(model, collectPoints, "Y");
  return {
    ...x, raysY: y.rays, outputY: y.output, fanY: y.fan,
    warnings: [...x.warnings.map((message) => `X: ${message}`), ...y.warnings.map((message) => `Y: ${message}`)],
  };
}

export function traceRays(model) {
  return traceAxes(model, true);
}

export function collectionDetector(model) {
  return {
    z: model.source?.detectorZ ?? model.endZ ?? 500,
    diameter: model.source?.detectorDiameter ?? 10,
  };
}

function collectionBench(model) {
  const bench = buildBench(model, 'X', false, true, true);
  const detector = collectionDetector(model);
  const valid = Number.isFinite(detector.z) && detector.z > bench.z + EPS && detector.z <= bench.right + EPS &&
    Number.isFinite(detector.diameter) && detector.diameter > 0;
  if (!valid) bench.warnings.add('Place the detector after the source and within the plot. Its diameter must be positive.');
  else if (bench.events.some(({ start, end }) => start < detector.z - EPS && end > detector.z + EPS)) {
    bench.warnings.add('The detector plane intersects an optic or index gradient. Place it in a gap.');
  } else {
    const event = { kind: 'detector', start: detector.z, end: detector.z, radius: detector.diameter / 2 };
    const index = bench.events.findIndex(({ start }) => start > detector.z);
    bench.events.splice(index < 0 ? bench.events.length : index, 0, event);
    if (bench.index < 0) bench.index = bench.events.indexOf(event);
    return { ...bench, detector, source: { ...bench.source, fullCircle: true } };
  }
  return { ...bench, detector: null };
}

function collectionAngles(bench, resolution) {
  const base = rayAngles(bench, resolution).map((angle) => Math.acos(clamp(Math.cos(angle), -1, 1)));
  for (let i = 0; i <= 36; i++) base.push(Math.acos(1 - 2 * i / 36));
  const pupils = bench.events.filter(({ kind }) => kind !== 'gradient' && kind !== 'boundary');
  const entrances = new Set([pupils.find(({ start }) => start > bench.z),
    pupils.findLast(({ start }) => start < bench.z),
    pupils.findLast(({ start, mirror }) => mirror === 'reflecting' && start < bench.z),
    pupils.find(({ kind }) => kind === 'detector')]);
  return { base, entrances: [...entrances].filter(Boolean) };
}

function integrateAzimuth(bench, azimuth, base, entrances) {
  const angles = [...base];
  const height = number(bench.source.y, 0);
  for (const { start, radius } of entrances) {
    const along = height * Math.cos(azimuth);
    const across = height * Math.sin(azimuth);
    const chord = radius * radius - across * across;
    if (chord < 0) continue;
    const rim = Math.sqrt(chord);
    const near = Math.max(0, -along - rim);
    const far = -along + rim;
    if (far <= 0) continue;
    for (let i = 0; i <= 8; i++) {
      const acute = Math.atan2(near + (far - near) * i / 8, Math.abs(start - bench.z));
      angles.push(start > bench.z ? acute : Math.PI - acute);
    }
  }
  angles.sort((a, b) => a - b);
  let front = 0;
  let rear = 0;
  let previous = 0;
  const detected = (angle) => traceOne(bench, angle, false, azimuth).status === 'detected';
  let accepted = detected(previous);
  const representatives = accepted ? [0] : [];
  for (const angle of angles) {
    if (angle - previous < 1e-10) continue;
    const nextAccepted = detected(angle);
    let start = previous;
    let end = angle;
    if (accepted !== nextAccepted) {
      let a = previous;
      let b = angle;
      for (let i = 0; i < 13; i++) {
        const mid = (a + b) / 2;
        if (detected(mid) === accepted) a = mid;
        else b = mid;
      }
      if (accepted) end = a;
      else start = b;
    }
    if (accepted || nextAccepted) {
      if (start < Math.PI / 2) front += (Math.cos(start) - Math.cos(Math.min(end, Math.PI / 2))) / 2;
      if (end > Math.PI / 2) rear += (Math.cos(Math.max(start, Math.PI / 2)) - Math.cos(end)) / 2;
    }
    if (nextAccepted) representatives.push(angle);
    previous = angle;
    accepted = nextAccepted;
  }
  return { front, rear, representatives };
}

function measureCollection(bench, resolution, details) {
  const { base, entrances } = collectionAngles(bench, resolution);
  const height = Math.abs(number(bench.source.y, 0));
  if (height <= EPS) {
    // At an axial source, rotating a meridional ray gives the exact 3D ray.
    return { ...integrateAzimuth(bench, 0, base, entrances), symmetric: true, scans: [] };
  }
  const count = Math.max(12, Math.min(32, Math.ceil(resolution / 2)));
  const cuts = Array.from({ length: count + 1 }, (_, i) => i * 2 * Math.PI / count);
  for (const { radius } of entrances) {
    if (radius >= height) continue;
    const half = Math.asin(radius / height);
    const center = bench.source.y > 0 ? Math.PI : 0;
    // Sample the projected acceptance sector itself, including narrow sectors
    // which would otherwise fall inside one azimuth bin.
    const subdivisions = resolution >= 24 ? 24 : 12;
    for (let i = 0; i <= subdivisions; i++) {
      cuts.push((center - half * Math.cos(Math.PI * i / subdivisions) + 2 * Math.PI) % (2 * Math.PI));
    }
  }
  cuts.sort((a, b) => a - b);
  let front = 0;
  let rear = 0;
  const scans = [];
  for (let i = 1; i < cuts.length; i++) {
    const width = cuts[i] - cuts[i - 1];
    if (width <= EPS) continue;
    const azimuth = (cuts[i] + cuts[i - 1]) / 2;
    const result = integrateAzimuth(bench, azimuth, base, entrances);
    front += result.front * width / (2 * Math.PI);
    rear += result.rear * width / (2 * Math.PI);
    if (details && result.representatives.length) scans.push({ azimuth, angles: result.representatives });
  }
  if (!details) return { front, rear };
  return { front, rear, scans, representatives: integrateAzimuth(bench, 0, base, entrances).representatives,
    negative: integrateAzimuth(bench, Math.PI, base, entrances).representatives };
}

function collectionTrace(model, details = true, resolution = null, bench = collectionBench(model)) {
  if (!bench.detector) return { output: { collectionEfficiency: null }, warnings: [...bench.warnings], rays: [], rays3D: [] };
  const count = Math.round(clamp(positive(bench.source.rayCount, 31), 3, 201));
  const measured = measureCollection(bench, resolution ?? Math.min(41, count), details);
  const output = { collectionEfficiency: measured.front + measured.rear,
    frontEfficiency: measured.front, rearEfficiency: measured.rear };
  if (!details) return { output, warnings: [...bench.warnings] };

  function subset(samples, limit) {
    const size = Math.min(limit, samples.length);
    return Array.from({ length: size }, (_, i) => samples[
      Math.round(i * (samples.length - 1) / Math.max(1, size - 1))]);
  }
  const selected = subset(measured.representatives, 13);
  const negative = measured.symmetric ? selected : subset(measured.negative, 13);
  const angles = [...rayAngles(bench, Math.min(count, 23)), ...selected, ...negative.map((angle) => -angle)];
  const rays = [...new Set(angles.map((angle) => Number(angle.toPrecision(10))))].map((angle) => traceOne(bench, angle, true));
  const displayRay = ({ points, status, reflectionCount, launchedBackward }) => ({
    points, status, reflected: reflectionCount > 0, launchedBackward, collected: status === 'detected',
  });
  const bundle = rays.filter(({ status }) => status === 'detected');
  const { output: image, fan } = focus(bundle, rays.length, true);
  const rays3D = [];
  const overviewAngles = Array.from({ length: 10 }, (_, i) => Math.acos(1 - (2 * i + 1) / 10));
  if (measured.symmetric) overviewAngles.push(...selected);
  for (let i = 0; i < 10; i++) {
    const azimuth = i * 2 * Math.PI / 10;
    rays3D.push(...overviewAngles.map((angle) => displayRay(traceOne(bench, angle, true, azimuth))));
  }
  for (const { azimuth, angles: scan } of subset(measured.scans, 12)) {
    rays3D.push(...subset(scan, 7).map((angle) => displayRay(traceOne(bench, angle, true, azimuth))));
  }
  return {
    output: { ...image, ...output, blockedByStops: rays.filter(({ status }) => status === 'blocked').length },
    warnings: [...bench.warnings], rays: rays.map(displayRay), rays3D, fan, detector: bench.detector,
    left: bench.left, regions: mediaRegions(bench),
  };
}

export function traceCollection3D(model) {
  return collectionTrace(model);
}

function fitVariables(model, variables) {
  return variables.filter(({ id, field, min, max }) => {
    const owner = id === "source" ? model.source : model.elements?.find((element) => element.id === id);
    return Number.isFinite(owner?.[field]) && Number.isFinite(min) && Number.isFinite(max) && max > min;
  });
}

function updateModel(model, variables, normalized) {
  const source = { ...model.source };
  const elements = (model.elements ?? []).map((element) => ({ ...element }));
  for (const [index, { id, field, min, max }] of variables.entries()) {
    const owner = id === "source" ? source : elements.find((element) => element.id === id);
    owner[field] = min + normalized[index] * (max - min);
  }
  return { ...model, source, elements };
}

function openTravel(intervals, length, obstacles) {
  for (const { start, end } of obstacles) {
    const lower = start - length;
    const upper = end;
    if (upper <= lower) continue;
    intervals = intervals.flatMap(([min, max]) => {
      if (max <= lower || min >= upper) return [[min, max]];
      const remaining = [];
      if (min <= lower) remaining.push([min, lower]);
      if (max >= upper) remaining.push([upper, max]);
      return remaining;
    });
  }
  return intervals;
}

function nearestPosition(intervals, target) {
  let nearest;
  for (const [min, max] of intervals) {
    const position = clamp(target, min, max);
    if (nearest === undefined || Math.abs(position - target) < Math.abs(nearest - target)) nearest = position;
  }
  return nearest;
}

function sampleTravel(intervals, fraction) {
  const width = intervals.reduce((total, [min, max]) => total + max - min, 0);
  if (!width) return intervals[Math.min(intervals.length - 1, Math.floor(fraction * intervals.length))][0];
  let distance = fraction * width;
  for (const [min, max] of intervals) {
    if (distance <= max - min) return min + distance;
    distance -= max - min;
  }
  return intervals.at(-1)[1];
}

export function optimizeCollection(model, { variables = [] } = {}) {
  const adjustable = fitVariables(model, variables).filter(({ id, field }) => id !== 'source' && field === 'z');
  if (!adjustable.length) throw new Error('Choose at least one movable optic with valid travel bounds.');
  const baselineBench = collectionBench(model);
  const baseline = collectionTrace(model, false, null, baselineBench).output.collectionEfficiency;
  const detector = collectionDetector(model);
  const movableIds = new Set(adjustable.map(({ id }) => id));
  const fixed = baselineBench.events.filter((event) => event.kind !== 'detector' && !movableIds.has(event.id));
  const requiredIds = new Set([...movableIds, ...fixed.map(({ id }) => id).filter(Boolean)]);
  const obstacles = [...fixed, { start: detector.z, end: detector.z }];
  const travel = adjustable.map(({ id, min, max }) => {
    const element = model.elements.find((optic) => optic.id === id);
    const length = axialLength(element);
    const beforeSource = element.type === 'reflectingMirror' ? baselineBench.z - 2 * EPS : Infinity;
    const limit = Math.min(max, baselineBench.right - length, beforeSource);
    const intervals = limit >= min ? openTravel([[min, limit]], length, obstacles) : [];
    return { element, length, intervals, width: max - min };
  });
  const blocked = travel.find(({ intervals }) => !intervals.length);
  if (blocked) {
    return { achieved: false, baseline, iterations: 0,
      reason: `${blocked.element.name || blocked.element.type} has no clearance inside its entered travel range.` };
  }

  const original = travel.map(({ element }) => element.z);
  const order = travel.map((_, index) => index).sort((a, b) => {
    const width = (index) => travel[index].intervals.reduce((sum, [min, max]) => sum + max - min, 0);
    return width(a) - width(b);
  });
  const coarse = Math.abs(number(model.source?.y, 0)) > EPS ? 17 : null;
  const sampled = new Map();
  const verified = coarse ? new Map() : sampled;
  let iterations = 0;
  let rejection;
  const roundoff = 8 * Number.EPSILON;

  function evaluate(positions, resolution, cache) {
    const key = positions.join(',');
    if (cache.has(key)) return cache.get(key);
    iterations++;
    const positionsById = new Map(adjustable.map(({ id }, index) => [id, positions[index]]));
    const candidateModel = { ...model, elements: model.elements.map((element) =>
      positionsById.has(element.id) ? { ...element, z: positionsById.get(element.id) } : element) };
    const bench = collectionBench(candidateModel);
    const active = new Set(bench.events.map(({ id }) => id));
    let output;
    if (bench.detector && [...requiredIds].every((id) => active.has(id))) {
      output = collectionTrace(candidateModel, false, resolution, bench).output;
    } else {
      rejection ??= [...bench.warnings].find((message) => message.includes('detector') || message.includes('overlaps')) ??
        [...bench.warnings].at(-1);
    }
    const candidate = { model: candidateModel, positions, efficiency: output?.collectionEfficiency ?? -Infinity, output };
    cache.set(key, candidate);
    return candidate;
  }

  function score(positions) { return evaluate(positions, coarse, sampled); }
  function better(candidate, current) {
    return candidate && candidate.efficiency > (current?.efficiency ?? -Infinity) + roundoff;
  }
  function layout(indices, choose) {
    const positions = [];
    const occupied = [];
    for (const index of indices) {
      const { intervals, length } = travel[index];
      const available = openTravel(intervals, length, occupied);
      if (!available.length) return null;
      const position = choose(available, index);
      positions[index] = position;
      occupied.push({ start: position, end: position + length });
    }
    return positions;
  }

  let best;
  const originalInRange = adjustable.every(({ min, max }, index) => original[index] >= min && original[index] <= max);
  if (originalInRange) {
    const start = score(original);
    if (Number.isFinite(start.efficiency)) best = start;
  }
  const consider = (positions) => {
    if (!positions) return;
    const candidate = score(positions);
    if (better(candidate, best)) best = candidate;
  };

  if (travel.length === 1) {
    for (const [min, max] of travel[0].intervals) {
      for (let i = 0; i <= 24; i++) consider([min + (max - min) * i / 24]);
    }
  } else {
    const reverse = [...order].reverse();
    for (const indices of [order, reverse]) {
      consider(layout(indices, (available, index) => nearestPosition(available, original[index])));
      for (const fraction of [0, .5, 1]) consider(layout(indices, (available) => sampleTravel(available, fraction)));
    }
    let random = 47129;
    const sample = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random / 2 ** 32;
    };
    for (let i = 0; i < Math.min(90, 34 + 8 * travel.length); i++) {
      const indices = i % 3 === 0 ? order : i % 3 === 1 ? reverse : order.map((index) => ({ index, key: sample() }))
        .sort((a, b) => a.key - b.key).map(({ index }) => index);
      consider(layout(indices, (available) => sampleTravel(available, sample())));
    }
  }
  if (!best) return { achieved: false, baseline, iterations, reason: rejection };

  function refine(start, evaluateAt, budget) {
    let candidate = start;
    const end = iterations + budget;
    let step = .2;
    while (iterations < end && step >= .00005) {
      const previous = candidate;
      for (let axis = 0; axis < travel.length && iterations < end; axis++) {
        const { length, intervals, width } = travel[axis];
        const positions = candidate.positions;
        const occupied = travel.flatMap((other, index) =>
          index === axis ? [] : [{ start: positions[index], end: positions[index] + other.length }]);
        const available = openTravel(intervals, length, occupied);
        const currentInterval = available.find(([min, max]) => positions[axis] >= min && positions[axis] <= max);
        const span = currentInterval ? currentInterval[1] - currentInterval[0] : width;
        for (const sign of [-1, 1]) {
          const position = nearestPosition(available, positions[axis] + sign * step * span);
          if (position === undefined || position === positions[axis]) continue;
          const trial = [...positions];
          trial[axis] = position;
          const next = evaluateAt(trial);
          if (better(next, candidate)) candidate = next;
        }
      }
      if (previous === candidate) step /= 2;
    }
    return candidate;
  }

  best = refine(best, score, 144);
  let result = best;
  if (coarse) {
    const verify = (positions) => evaluate(positions, null, verified);
    result = null;
    const finalists = [...sampled.values()].filter(({ efficiency }) => Number.isFinite(efficiency))
      .sort((a, b) => b.efficiency - a.efficiency).slice(0, 8);
    if (originalInRange) finalists.unshift({ positions: original });
    for (const finalist of finalists) {
      const candidate = verify(finalist.positions);
      if (better(candidate, result)) result = candidate;
    }
    if (!result) return { achieved: false, baseline, iterations, reason: rejection };
    result = refine(result, verify, 56);
  }

  const changed = result.positions.some((position, index) => position !== original[index]);
  const improved = result.efficiency > (baseline ?? -Infinity) + roundoff;
  return { model: result.model, output: result.output, achieved: true, changed, improved, baseline, iterations };
}

function waistAreaOverlap(output, targets, radii) {
  if (!radii.length) return null;
  if (radii.length === 1) {
    const [axis] = radii;
    return (Math.min(output[axis], targets[axis]) / Math.max(output[axis], targets[axis])) ** 2;
  }

  const x = output.waistX / targets.waistX;
  const y = output.waistY / targets.waistY;
  if (x <= 1 && y <= 1) return x * y;
  if (x >= 1 && y >= 1) return (1 / x) / y;

  // Scale and exchange axes as needed to get two centered ellipses (a, 1) and
  // (1, b). Integrate their smaller radial extent on each side of the crossing.
  const a = Math.min(x, 1 / x);
  const b = Math.min(y, 1 / y);
  if (a === 0 || b === 0) return 0;
  const dx = Math.sqrt((1 - b) * (1 + b));
  const dy = Math.sqrt((1 - a) * (1 + a));
  const intersection = a * Math.atan2(b * dy, dx) + b * Math.atan2(a * dx, dy);
  return intersection / (Math.PI / 2 * (a + b) - intersection);
}

function solveLinear(matrix, right) {
  const rows = matrix.map((row, i) => [...row, right[i]]);
  const count = right.length;
  for (let i = 0; i < count; i++) {
    let pivot = i;
    for (let j = i + 1; j < count; j++) {
      if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j;
    }
    [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
    const diagonal = rows[i][i];
    if (!Number.isFinite(diagonal) || diagonal === 0) return null;
    for (let k = i; k <= count; k++) rows[i][k] /= diagonal;
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const factor = rows[j][i];
      for (let k = i; k <= count; k++) rows[j][k] -= factor * rows[i][k];
    }
  }
  return rows.map((row) => row[count]);
}

function boundedLeastSquares(start, evaluate, residual, limit) {
  const cost = (errors) => errors.reduce((sum, error) => sum + error ** 2, 0);
  let current = start;
  let errors = residual(current);
  let score = cost(errors);
  let damping = 1e-3;
  const step = 1e-6;
  for (let iteration = 0; iteration < limit && score > 1e-24 && Number.isFinite(score); iteration++) {
    let columns = current.values.map((value, axis) => {
      for (const sign of value <= 0.5 ? [1, -1] : [-1, 1]) {
        const values = [...current.values];
        values[axis] = clamp(value + sign * step, 0, 1);
        const delta = values[axis] - value;
        if (!delta) continue;
        const next = residual(evaluate(values));
        if (next.every(Number.isFinite)) return next.map((error, row) => (error - errors[row]) / delta);
      }
      return errors.map(() => 0);
    });
    const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
    columns = columns.map((column, i) => {
      const slope = dot(column, errors);
      const value = current.values[i];
      return (value === 0 && slope > 0) || (value === 1 && slope < 0) ? errors.map(() => 0) : column;
    });
    // Solve in goal space, whose size is independent of the number of optics.
    const rows = errors.map((_, row) => columns.map((column) => column[row]));
    const gram = rows.map((row) => rows.map((other) => dot(row, other)));
    const diagonal = Math.max(1e-12, ...gram.map((row, i) => row[i]));
    let improved = false;
    for (let attempt = 0; attempt < 10; attempt++, damping *= 8) {
      const system = gram.map((row, i) => row.map((value, j) => i === j ? value + damping * diagonal : value));
      const weights = solveLinear(system, errors);
      if (!weights) break;
      const values = current.values.map((value, i) => clamp(value - dot(columns[i], weights), 0, 1));
      if (values.every((value, i) => Math.abs(value - current.values[i]) < 1e-13)) break;
      const next = evaluate(values);
      const nextErrors = residual(next);
      const nextScore = cost(nextErrors);
      if (nextScore < score) {
        current = next;
        errors = nextErrors;
        score = nextScore;
        damping = Math.max(1e-13, damping / 4);
        improved = true;
        break;
      }
    }
    if (!improved) break;
  }
  return current;
}

export function fitSystem(model, {
  mode, targets = {}, variables = [], minimumAreaOverlap = DEFAULT_WAIST_AREA_OVERLAP,
} = {}) {
  if (mode === 'ray') return optimizeCollection(model, { variables });
  const fields = ["waistX", "waistY", "positionX", "positionY"];
  const goals = fields.filter((field) => Number.isFinite(targets[field]));
  const radii = goals.filter((field) => field.startsWith("waist"));
  const positions = goals.filter((field) => field.startsWith("position"));
  const adjustable = fitVariables(model, variables);
  const dimensions = adjustable.length;
  const meetsTargets = ({ score, positionError, areaOverlap }) => goals.length > 0 && Number.isFinite(score) &&
    positionError <= FIT_POSITION_TOLERANCE_MM && (areaOverlap === null || areaOverlap + 1e-12 >= minimumAreaOverlap);
  let iterations = 0;
  let best;

  function better(next, previous) {
    if (!previous) return true;
    if (!Number.isFinite(next.score)) return false;
    const positionMet = next.positionError <= FIT_POSITION_TOLERANCE_MM;
    const previousPositionMet = previous.positionError <= FIT_POSITION_TOLERANCE_MM;
    if (positionMet !== previousPositionMet) return positionMet;
    if (positionMet && next.areaOverlap !== previous.areaOverlap) return next.areaOverlap > previous.areaOverlap;
    return next.positionError < previous.positionError;
  }

  function candidate(values) {
    iterations++;
    const fitModel = updateModel(model, adjustable, values);
    const { warnings, output } = gaussian(fitModel, false);
    const unavailable = warnings.some((warning) => warning.includes("was skipped")) ||
      fitModel.elements.some(({ type, z }) => type === 'reflectingMirror' && !isBehindSource(z, number(fitModel.source.z, 0)));
    const residual = goals.map((field) => {
      const value = output[field];
      if (!Number.isFinite(value) || unavailable || (field.startsWith("waist") && !(value > 0 && targets[field] > 0))) return Infinity;
      const proportion = field.startsWith('waist');
      const scale = Math.max(Math.abs(targets[field]), proportion ? 0.001 : 1);
      return (value - targets[field]) / scale;
    });
    const score = Math.sqrt(residual.reduce((sum, error) => sum + error * error, 0) / Math.max(1, goals.length));
    const valid = Number.isFinite(score);
    const positionError = valid ? Math.max(0, ...positions.map((field) => Math.abs(output[field] - targets[field]))) : Infinity;
    const areaOverlap = valid ? waistAreaOverlap(output, targets, radii) : null;
    const next = { model: fitModel, output, score, values, positionError, areaOverlap, residual };
    if (better(next, best)) best = next;
    return next;
  }

  const initial = adjustable.map(({ id, field, min, max }) => {
    const owner = id === "source" ? model.source : model.elements.find((element) => element.id === id);
    return clamp((owner[field] - min) / (max - min), 0, 1);
  });
  const first = candidate(initial);
  if (goals.length && dimensions) {
    // Sample one-dimensional branches and joint starting points before local refinement.
    const seeds = [first];
    const divisions = Math.min(16, Math.max(2, Math.floor(128 / dimensions)));
    for (let axis = 0; axis < dimensions; axis++) {
      for (let division = 0; division <= divisions; division++) {
        const values = [...initial];
        values[axis] = division / divisions;
        seeds.push(candidate(values));
      }
    }
    let randomState = 19937;
    for (let index = 0; index < Math.min(64, 8 * dimensions); index++) {
      seeds.push(candidate(initial.map(() => {
        randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
        return randomState / 2 ** 32;
      })));
    }
    const starts = [first, best, ...seeds.sort((a, b) => a.score - b.score)];
    const tried = [];
    const tries = Math.min(10, Math.max(3, Math.floor(40 / dimensions)));
    for (const start of starts) {
      if (tried.length >= tries || (best.score < 1e-10 && meetsTargets(best))) break;
      if (!Number.isFinite(start.score) || tried.some((values) => values.every((value, i) =>
        Math.abs(value - start.values[i]) < 0.15))) continue;
      tried.push(start.values);
      let refined = boundedLeastSquares(start, candidate, ({ residual }) => residual, 55);
      if (!radii.length || (refined.score < 1e-10 && meetsTargets(refined))) continue;
      // Price positional error increasingly heavily while maximizing area overlap.
      for (const weight of positions.length ? [1, 100, 10000] : [1]) {
        refined = boundedLeastSquares(refined, candidate, (fit) => [
          ...positions.map((field) => Number.isFinite(fit.score) ? (fit.output[field] - targets[field]) * weight : Infinity),
          fit.areaOverlap === null ? Infinity : 1 - fit.areaOverlap,
        ], 35);
      }
    }
  }
  const { model: fitted, output, score, areaOverlap, positionError } = best;
  return { model: fitted, output, score, iterations, achieved: meetsTargets(best), areaOverlap, positionError };
}
