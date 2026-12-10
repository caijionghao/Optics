export const materials = {
  custom: { label: 'Custom index' },
  nbk7: { label: 'N-BK7 (Schott)', range: [300, 2500], b: [1.03961212, .231792344, 1.01046945], c: [.00600069867, .0200179144, 103.560653] },
  uvfs: { label: 'UV fused silica (UVFS)', range: [210, 6700], b: [.6961663, .4079426, .8974794], c: [.0684043 ** 2, .1162414 ** 2, 9.896161 ** 2] },
  nsf11: { label: 'N-SF11 (Schott)', range: [370, 2500], b: [1.73759695, .313747346, 1.89878101], c: [.013188707, .0623068142, 155.23629] },
  caf2: { label: 'Calcium fluoride (CaF₂)', range: [230, 9700], b: [.5675888, .4710914, 3.8484723], c: [.050263605 ** 2, .1003909 ** 2, 34.649040 ** 2] },
};

export const axisFields = ['diameter', 'r1', 'r2', 'k1', 'k2', 'a4', 'a6', 'focalLength'];
export const refractiveTypes = ['lens', 'planoConvex', 'biConvex', 'asphere', 'window'];

export function materialIndex(element, wavelengthNm) {
  const material = materials[element.material];
  if (!material?.range) return element.n ?? 1.5168;
  if (wavelengthNm < material.range[0] || wavelengthNm > material.range[1]) return null;
  const square = (wavelengthNm * 1e-3) ** 2;
  const n2 = material.b.reduce((sum, b, i) => sum + b * square / (square - material.c[i]), 1);
  return n2 > 0 && Number.isFinite(n2) ? Math.sqrt(n2) : null;
}

export function axisPrescription(element, axis) {
  if (axis !== 'Y') return element;
  const copy = { ...element };
  for (const field of axisFields) {
    if (Number.isFinite(element[field + 'Y'])) copy[field] = element[field + 'Y'];
  }
  return copy;
}

export function hasFocalLength(element) {
  return ['thinLens', 'mirror'].includes(element.type) ||
    (refractiveTypes.includes(element.type) && element.type !== 'window');
}

function ambientIndex(system, element) {
  const regions = system.elements.filter(({ type }) => type === 'boundary' || type === 'gradient')
    .sort((a, b) => a.z - b.z);
  let index = system.mediumN;
  for (const region of regions) {
    const end = region.z + (region.type === 'gradient' ? region.gradientLength : 0);
    if (end > element.z) break;
    index = region.nEnd;
  }
  return index;
}

function lensParameters(system, element, axis) {
  const prescription = axisPrescription(element, axis);
  const glass = materialIndex(element, system.source.wavelengthNm);
  const ambient = ambientIndex(system, element);
  const delta = glass - ambient;
  const first = prescription.r1 ? delta / prescription.r1 : 0;
  const second = prescription.r2 ? -delta / prescription.r2 : 0;
  return { glass, ambient, delta, first, second, reducedThickness: element.thickness / glass };
}

export function focalLength(system, element, axis = 'X') {
  const prescription = axisPrescription(element, axis);
  if (element.type === 'thinLens') return prescription.focalLength;
  if (element.type === 'mirror') return prescription.r1 ? -prescription.r1 / 2 : Infinity;
  if (!hasFocalLength(element)) return null;
  const { glass, ambient, first, second, reducedThickness } = lensParameters(system, element, axis);
  if (glass === null) return null;
  const power = first + second - reducedThickness * first * second;
  return Math.abs(power) < 1e-14 ? Infinity : ambient / power;
}

function adjustPower(held, target, reducedThickness) {
  const denominator = 1 - reducedThickness * held;
  return Math.abs(denominator) < 1e-12 ? NaN : (target - held) / denominator;
}

export function radiiForFocus(system, element, axis, focus) {
  if (!Number.isFinite(focus) || focus === 0 || !hasFocalLength(element)) return null;
  if (element.type === 'thinLens') return { focalLength: focus };
  if (element.type === 'mirror') return { r1: -2 * focus };
  const { glass, ambient, delta, first, second, reducedThickness } = lensParameters(system, element, axis);
  if (glass === null || Math.abs(delta) < 1e-12) return null;
  const target = ambient / focus;
  const held = element.radiusHold ?? 'shape';
  let p1 = first;
  let p2 = second;
  if (held === 'front') p2 = adjustPower(first, target, reducedThickness);
  else if (held === 'rear') p1 = adjustPower(second, target, reducedThickness);
  else if (!first && !second) p1 = target;
  else {
    // Scale both curvatures while keeping their ratio. Use the root
    // continuous with the thin-lens limit to avoid an unnecessarily steep lens.
    const sum = first + second;
    const product = reducedThickness * first * second;
    const discriminant = sum ** 2 - 4 * product * target;
    if (discriminant < 0) return null;
    const divisor = sum + (Math.sign(sum) || 1) * Math.sqrt(discriminant);
    if (Math.abs(divisor) < 1e-16) return null;
    const scale = 2 * target / divisor;
    p1 *= scale;
    p2 *= scale;
  }
  const r1 = p1 === 0 ? 0 : delta / p1;
  const r2 = p2 === 0 ? 0 : -delta / p2;
  return Number.isFinite(r1) && Number.isFinite(r2) ? { r1, r2 } : null;
}
