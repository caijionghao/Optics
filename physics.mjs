import { axisPrescription, materialIndex } from './prescription.mjs';

// Distances are in millimetres. Vacuum wavelength enters the public model in nm.
const EPS = 1e-8;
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
  if (element.type === "mirror" && element.r1 == null) {
    radius = -2 * number(element.focalLength, 0);
  }
  return {
    c: radius === 0 ? 0 : 1 / radius,
    k: number(element[front ? "k1" : "k2"], front ? defaults?.k1 ?? 0 : 0),
    a4: front ? number(element.a4, 0) : 0,
    a6: front ? number(element.a6, 0) : 0,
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

function buildBench(model, axis = "X", dual = false) {
  const source = model.source ?? {};
  const z = number(source.z, 0);
  const elements = (model.elements ?? [])
    .filter((element) => Number.isFinite(element.z))
    .sort((a, b) => a.z - b.z);
  const right = Math.max(z + EPS, number(model.endZ, z + 500));
  const first = elements[0]?.z;
  const left = first < z ? first - Math.max(10, (right - z) * 0.05) : z;
  const warnings = new Set();
  const events = [];
  let n = positive(model.mediumN, 1);

  for (const original of elements) {
    const element = axisPrescription(original, axis);
    const other = dual ? axisPrescription(original, "Y") : element;
    const kind = element.type;
    const label = element.name || kind || "Optic";
    const start = element.z;
    if (start > right) {
      warnings.add(`${label} is beyond the end of the bench and was skipped.`);
      break;
    }
    const event = {
      kind, start, end: start, nLeft: n, nRight: n, label,
      radius: positive(element.diameter, 25.4) / 2,
      radiusY: positive(other.diameter, 25.4) / 2,
    };
    if (Object.hasOwn(THICK_DEFAULTS, kind)) {
      event.end += positive(element.thickness, 4);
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
    } else if (kind === "mirror") {
      event.front = surfaceParameters(element, 1);
      event.frontY = surfaceParameters(other, 1);
    } else if (kind === "thinLens") {
      event.focalLength = number(element.focalLength, 75);
      event.focalLengthY = number(other.focalLength, 75);
      if (Math.min(Math.abs(event.focalLength), Math.abs(event.focalLengthY)) < EPS) {
        warnings.add(`${label} was skipped because its focal length is zero.`);
        continue;
      }
    } else if (kind === "boundary") {
      event.nRight = positive(element.n, positive(element.nEnd, n));
    } else if (kind === "gradient") {
      event.end += positive(element.gradientLength, 50);
      event.nRight = positive(element.nEnd, positive(element.n, n));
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

function gradientIndex(event, z) {
  const fraction = clamp((z - event.start) / (event.end - event.start), 0, 1);
  return event.nLeft + (event.nRight - event.nLeft) * fraction;
}

function initialIndex(events, z, mediumN) {
  let n = positive(mediumN, 1);
  for (const event of events) {
    if (z <= event.start + EPS) break;
    if (z < event.end - EPS) {
      return event.kind === "gradient" ? gradientIndex(event, z) : event.glass;
    }
    n = event.nRight;
  }
  return n;
}

function walkBench(bench, visit, limit) {
  let direction = 1;
  let index = bench.index;
  let first = true;
  let branch = 0;
  for (let count = 0; count <= limit; count++) {
    if (index < 0 || index >= bench.events.length) {
      const bound = direction === 1 ? bench.right : bench.left;
      return { direction, bound, branch };
    }
    const event = bench.events[index];
    const inside = first && bench.z > event.start + EPS && bench.z < event.end - EPS;
    const action = visit(event, direction, branch, inside);
    if (action === "stop") return null;
    if (action === "reflect") {
      direction *= -1;
      branch++;
    }
    first = false;
    index += direction;
  }
  return null;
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
  const sample = (position, index, branch, b = 0) => {
    if (!collectSamples) return;
    samples.push({
      z: position, n: index, branch,
      wx: beamRadius({ re: qx.re + b, im: qx.im }, lambda),
      wy: beamRadius({ re: qy.re + b, im: qy.im }, lambda),
    });
  };
  sample(z, n, 0);

  function propagate(to, branch, nEnd = n) {
    const length = Math.abs(to - z);
    if (length <= EPS) {
      n = nEnd;
      return;
    }
    if (collectSamples) {
      const steps = clamp(Math.ceil(length / ((bench.right - bench.left) / 240)), 6, 240);
      for (let i = 1; i <= steps; i++) {
        const fraction = i / steps;
        const index = n + (nEnd - n) * fraction;
        sample(z + (to - z) * fraction, index, branch, reducedLength(length * fraction, n, index));
      }
    }
    const b = reducedLength(length, n, nEnd);
    qx.re += b;
    qy.re += b;
    n = nEnd;
    z = to;
  }

  function power(cx, cy) {
    qx = transformQ(qx, cx);
    qy = transformQ(qy, cy);
  }

  function refract(x, y, nextN, direction) {
    const factor = -(nextN - n) * direction;
    power(factor * x.c, factor * y.c);
    n = nextN;
  }

  function checkAperture(event) {
    if (beamRadius(qx, lambda) > event.radius || beamRadius(qy, lambda) > event.radiusY) {
      warnings.add(`${event.label} clips the 1/e² beam envelope. ABCD propagation omits diffraction.`);
    }
  }

  const traversal = walkBench(bench, (event, direction, branch, inside) => {
    const forward = direction === 1;
    const entrance = forward ? event.start : event.end;
    const exit = forward ? event.end : event.start;
    const exteriorN = forward ? event.nRight : event.nLeft;
    if (!inside) propagate(entrance, branch);

    if (event.kind === "gradient") {
      propagate(exit, branch, exteriorN);
    } else if (event.kind === "boundary") {
      n = exteriorN;
    } else {
      if (!inside) checkAperture(event);
      if (event.kind === "mirror") {
        power(2 * n * direction * event.front.c, 2 * n * direction * event.frontY.c);
        sample(z, n, branch + 1);
        return "reflect";
      }
      if (event.kind === "thinLens") {
        power(-n / event.focalLength, -n / event.focalLengthY);
      } else {
        const front = forward ? event.front : event.rear;
        const rear = forward ? event.rear : event.front;
        const frontY = forward ? event.frontY : event.rearY;
        const rearY = forward ? event.rearY : event.frontY;
        if (!inside) refract(front, frontY, event.glass, direction);
        propagate(exit, branch);
        checkAperture(event);
        refract(rear, rearY, exteriorN, direction);
      }
    }
    sample(z, n, branch);
    return undefined;
  }, Math.max(24, bench.events.length * 3));

  const output = {
    waistX: null, waistY: null, positionX: null, positionY: null,
    n, virtualX: null, virtualY: null,
  };
  if (traversal && Number.isFinite(qx.re) && Number.isFinite(qy.re)) {
    const { direction, bound, branch } = traversal;
    output.waistX = Math.sqrt(lambda * qx.im / Math.PI);
    output.waistY = Math.sqrt(lambda * qy.im / Math.PI);
    output.positionX = z - direction * n * qx.re;
    output.positionY = z - direction * n * qy.re;
    output.virtualX = bench.index >= 0 && qx.re > EPS;
    output.virtualY = bench.index >= 0 && qy.re > EPS;
    propagate(bound, branch);
  } else {
    warnings.add("The Gaussian path exceeded the reflection limit or became singular.");
  }
  return { samples, output, warnings: [...warnings] };
}

export function simulateGaussian(model) {
  return gaussian(model, true);
}

function advanceToPlane(ray, z) {
  const distance = (z - ray.z) / ray.dz;
  if (distance < -EPS || !Number.isFinite(distance)) return false;
  ray.y += ray.dy * distance;
  ray.z = z;
  return true;
}

function apertureInterval(start, component, low, high) {
  if (Math.abs(component) < EPS) return start >= low && start <= high ? [-Infinity, Infinity] : [1, 0];
  const a = (low - start) / component;
  const b = (high - start) / component;
  return [Math.min(a, b), Math.max(a, b)];
}

function surfaceIntersection(ray, vertex, surface, radius) {
  // Each sag term is bounded in absolute value by its magnitude at the rim.
  const extent = Math.abs(sag({ ...surface, a4: 0, a6: 0 }, radius))
    + Math.abs(surface.a4) * radius ** 4 + Math.abs(surface.a6) * radius ** 6 + EPS;
  const [zMin, zMax] = apertureInterval(ray.z, ray.dz, vertex - extent, vertex + extent);
  const [yMin, yMax] = apertureInterval(ray.y, ray.dy, -radius - EPS, radius + EPS);
  const start = Math.max(0, zMin, yMin);
  const end = Math.min(zMax, yMax);
  if (start > end || !Number.isFinite(end)) return null;

  const difference = (t) => {
    const y = clamp(ray.y + ray.dy * t, -radius, radius);
    return ray.z + ray.dz * t - vertex - sag(surface, y);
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
  return true;
}

function refractRay(ray, surface, fromN, toN) {
  const slope = surface ? sagSlope(surface, ray.y) : 0;
  const norm = Math.hypot(1, slope);
  const tangentZ = slope / norm;
  const tangentY = 1 / norm;
  const normalZ = 1 / norm;
  const normalY = -slope / norm;
  const normal = ray.dz * normalZ + ray.dy * normalY;
  const tangent = (ray.dz * tangentZ + ray.dy * tangentY) * fromN / toN;
  if (Math.abs(tangent) >= 1) return false;
  const newNormal = Math.sign(normal) * Math.sqrt(1 - tangent * tangent);
  ray.dz = newNormal * normalZ + tangent * tangentZ;
  ray.dy = newNormal * normalY + tangent * tangentY;
  return true;
}

function reflectRay(ray, surface) {
  const slope = sagSlope(surface, ray.y);
  const norm = Math.hypot(1, slope);
  const nz = 1 / norm;
  const ny = -slope / norm;
  const dot = ray.dz * nz + ray.dy * ny;
  ray.dz -= 2 * dot * nz;
  ray.dy -= 2 * dot * ny;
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

function traceOne(bench, angle, collectPoints) {
  const { source } = bench;
  const ray = { z: bench.z, y: number(source.y, 0), dz: Math.cos(angle), dy: Math.sin(angle) };
  let n = bench.n;
  let status = "transmitted";
  const points = [];
  const point = () => {
    if (!collectPoints) return;
    const previous = points.at(-1);
    if (!previous || Math.abs(previous.z - ray.z) > EPS || Math.abs(previous.y - ray.y) > EPS) {
      points.push({ z: ray.z, y: ray.y });
    }
  };
  point();

  const traversal = walkBench(bench, (event, direction, branch, inside) => {
    const forward = direction === 1;
    const entrance = forward ? event.start : event.end;
    const exit = forward ? event.end : event.start;
    const exteriorN = forward ? event.nRight : event.nLeft;

    function surfaceStep(vertex, surface, nextN) {
      if (!hitSurface(ray, vertex, surface, event.radius)) status = "clipped";
      point();
      if (status === "transmitted" && nextN != null) {
        if (refractRay(ray, surface, n, nextN)) n = nextN;
        else status = "tir";
      }
    }

    if (event.kind === "gradient" || event.kind === "boundary" || event.kind === "thinLens") {
      if (!inside && !advanceToPlane(ray, entrance)) {
        status = "invalid";
        return "stop";
      }
      point();
    }

    if (event.kind === "gradient") {
      const p = n * ray.dy;
      const startZ = ray.z;
      const startY = ray.y;
      const criticalN = Math.abs(p);
      const turning = exteriorN <= criticalN;
      const stopAt = turning ? startZ + (exit - startZ) * (criticalN - n) / (exteriorN - n) : exit;
      const lastN = turning ? criticalN : exteriorN;
      const steps = collectPoints ? 16 : 1;
      for (let i = 1; i <= steps; i++) {
        const fraction = i / steps;
        const index = n + (lastN - n) * fraction;
        ray.z = startZ + (stopAt - startZ) * fraction;
        ray.y = startY + gradientOffset(Math.abs(ray.z - startZ), n, index, p);
        point();
      }
      if (turning) {
        status = "tir";
        return "stop";
      }
      n = exteriorN;
      ray.dy = p / n;
      ray.dz = direction * Math.sqrt(1 - ray.dy * ray.dy);
    } else if (event.kind === "boundary") {
      if (!refractRay(ray, null, n, exteriorN)) {
        status = "tir";
        return "stop";
      }
      n = exteriorN;
    } else if (event.kind === "thinLens") {
      if (Math.abs(ray.y) > event.radius + EPS) {
        status = "clipped";
        return "stop";
      }
      const slope = ray.dy / Math.abs(ray.dz) - ray.y / event.focalLength;
      const norm = Math.hypot(1, slope);
      ray.dz = direction / norm;
      ray.dy = slope / norm;
    } else if (event.kind === "mirror") {
      surfaceStep(entrance, event.front);
      if (status !== "transmitted") return "stop";
      reflectRay(ray, event.front);
      if (ray.dz * direction >= -EPS) {
        status = "invalid";
        return "stop";
      }
      return "reflect";
    } else {
      const front = forward ? event.front : event.rear;
      const rear = forward ? event.rear : event.front;
      if (!inside) surfaceStep(entrance, front, event.glass);
      if (status !== "transmitted") return "stop";
      if (ray.dz * direction <= EPS) {
        status = "invalid";
        return "stop";
      }
      surfaceStep(exit, rear, exteriorN);
      if (status !== "transmitted") return "stop";
      if (ray.dz * direction <= EPS) {
        status = "invalid";
        return "stop";
      }
    }
    return undefined;
  }, Math.max(24, bench.events.length * 3));

  const exit = traversal && status === "transmitted" ? { ...ray, n } : null;
  if (exit) {
    if (advanceToPlane(ray, traversal.bound)) point();
  } else if (status === "transmitted") {
    status = "invalid";
  }
  return { points, status, exit, angle };
}

function focus(rays) {
  const transmitted = rays.filter((ray) => ray.exit);
  const count = transmitted.length;
  const output = {
    focusZ: null, focusY: null, na: null, rms: null, transmitted: count,
    total: rays.length, n: null, virtual: null,
  };
  if (count < 2) return output;
  const chief = transmitted.reduce((a, b) => Math.abs(a.angle) <= Math.abs(b.angle) ? a : b).exit;
  const chiefAngle = Math.atan2(chief.dy, Math.abs(chief.dz));
  const referenceZ = chief.z;
  const lines = transmitted.map(({ exit }) => {
    const slope = exit.dy / exit.dz;
    const height = exit.y + (referenceZ - exit.z) * slope;
    const angle = Math.atan2(exit.dy, Math.abs(exit.dz));
    return { slope, height, aperture: exit.n * Math.abs(Math.sin(angle - chiefAngle)) };
  });
  const mean = (key) => lines.reduce((sum, line) => sum + line[key], 0) / count;
  const meanSlope = mean("slope");
  const meanHeight = mean("height");
  const variance = lines.reduce((sum, line) => sum + (line.slope - meanSlope) ** 2, 0);
  output.n = chief.n;
  output.na = Math.max(...lines.map((line) => line.aperture));
  if (variance <= EPS * EPS) return output;
  const covariance = lines.reduce((sum, line) => sum + (line.slope - meanSlope) * (line.height - meanHeight), 0);
  const distance = -covariance / variance;
  output.focusZ = referenceZ + distance;
  output.focusY = meanHeight + meanSlope * distance;
  output.rms = Math.sqrt(lines.reduce((sum, line) => {
    const residual = line.height - meanHeight + (line.slope - meanSlope) * distance;
    return sum + residual * residual;
  }, 0) / count);
  output.virtual = transmitted.some(({ exit }) => (output.focusZ - exit.z) * exit.dz < -EPS);
  return output;
}

function trace(model, collectPoints, axis = "X") {
  const bench = buildBench(model, axis);
  const rayCount = Math.round(clamp(positive(bench.source.rayCount, 21), 3, 201));
  const maxAngle = clamp(number(bench.source.halfAngleDeg, 7), 0, 89.5) * Math.PI / 180;
  const rays = Array.from({ length: rayCount }, (_, index) => {
    const angle = maxAngle * (2 * index / (rayCount - 1) - 1);
    return traceOne(bench, angle, collectPoints);
  });
  const output = focus(rays);
  if (rays.some((ray) => ray.status === "clipped")) bench.warnings.add("Some rays miss a clear aperture.");
  if (rays.some((ray) => ray.status === "tir")) bench.warnings.add("Some rays reach total internal reflection and leave the sequential trace.");
  if (rays.some((ray) => ray.status === "invalid")) bench.warnings.add("Some rays leave the sequential bench or exceed the reflection limit.");
  if (output.transmitted >= 2 && output.focusZ == null) bench.warnings.add("Parallel rays have no finite focus.");
  return {
    rays: collectPoints ? rays.map(({ points, status }) => ({ points, status })) : [],
    output,
    warnings: [...bench.warnings],
  };
}

function traceAxes(model, collectPoints) {
  const x = trace(model, collectPoints);
  if (!model.source?.elliptical) return x;
  const y = trace(model, collectPoints, "Y");
  return {
    ...x, raysY: y.rays, outputY: y.output,
    warnings: [...x.warnings.map((message) => `X: ${message}`), ...y.warnings.map((message) => `Y: ${message}`)],
  };
}

export function traceRays(model) {
  return traceAxes(model, true);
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

export function fitSystem(model, { mode, targets = {}, variables = [] } = {}) {
  const evaluate = mode === "ray" ? traceAxes : gaussian;
  const fields = mode === "ray"
    ? ["focusZ", "na", "focusZY", "naY"]
    : ["waistX", "waistY", "positionX", "positionY"];
  const goals = fields.filter((field) => Number.isFinite(targets[field]));
  const adjustable = fitVariables(model, variables);
  let iterations = 0;
  function candidate(values) {
    iterations++;
    const fitModel = updateModel(model, adjustable, values);
    const evaluation = evaluate(fitModel, false);
    const { warnings } = evaluation;
    const output = evaluation.outputY ? {
      ...evaluation.output, focusZY: evaluation.outputY.focusZ, naY: evaluation.outputY.na,
    } : evaluation.output;
    const unavailable = warnings.some((warning) => warning.includes("was skipped"));
    const residual = goals.map((field) => {
      const value = output[field];
      if (!Number.isFinite(value) || unavailable) return Infinity;
      const proportion = field.startsWith("waist") || field === "na";
      const scale = Math.max(Math.abs(targets[field]), proportion ? 0.001 : 1);
      return (value - targets[field]) / scale;
    });
    const score = Math.sqrt(residual.reduce((sum, error) => sum + error * error, 0) / Math.max(1, goals.length));
    return { model: fitModel, output, score, values };
  }

  const initial = adjustable.map(({ id, field, min, max }) => {
    const owner = id === "source" ? model.source : model.elements.find((element) => element.id === id);
    return clamp((owner[field] - min) / (max - min), 0, 1);
  });
  let best = candidate(initial);
  if (goals.length && adjustable.length) {
    // A one-dimensional sweep seeds a bounded pattern search before shrinking the mesh.
    for (let axis = 0; axis < adjustable.length; axis++) {
      for (let division = 0; division <= 16; division++) {
        const values = [...best.values];
        values[axis] = division / 16;
        const next = candidate(values);
        if (next.score < best.score) best = next;
      }
    }
    let step = 0.125;
    for (let sweep = 0; sweep < 90 && step >= 1e-6 && best.score > 1e-7; sweep++) {
      const previous = best;
      for (let axis = 0; axis < adjustable.length; axis++) {
        for (const direction of [-1, 1]) {
          const values = [...best.values];
          values[axis] = clamp(values[axis] + step * direction, 0, 1);
          if (values[axis] === best.values[axis]) continue;
          const next = candidate(values);
          if (next.score < best.score) best = next;
        }
      }
      if (best === previous) step /= 2;
      else {
        const extrapolated = best.values.map((value, axis) => clamp(2 * value - previous.values[axis], 0, 1));
        const next = candidate(extrapolated);
        if (next.score < best.score) best = next;
      }
    }
  }
  return { model: best.model, output: best.output, score: best.score, iterations };
}
