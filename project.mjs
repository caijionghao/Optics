import { axisFields, materials } from './prescription.mjs';

export const lightSpeed = 299792.458; // wavelength [nm] × frequency [THz]

export const sourceDefaults = {
  z: 0,
  y: 0,
  wavelengthNm: 532,
  waistX: 0.13,
  waistY: 0.09,
  waistPositionX: 0,
  waistPositionY: 0,
  elliptical: false,
  halfAngleDeg: 8,
  rayCount: 31,
};

export const catalog = {
  planoConvex: {
    name: 'Plano-convex lens', description: 'One curved and one flat surface', icon: 'plano',
    defaults: { diameter: 25.4, thickness: 5, n: 1.517, r1: 62, r2: 0 },
  },
  biConvex: {
    name: 'Bi-convex lens', description: 'Two convex surfaces', icon: 'lens',
    defaults: { diameter: 25.4, thickness: 6, n: 1.517, r1: 95, r2: -95 },
  },
  asphere: {
    name: 'Aspheric lens', description: 'Conic and polynomial sag', icon: 'lens',
    defaults: { diameter: 25.4, thickness: 5, n: 1.517, r1: 45, r2: 0, k1: -1, k2: 0, a4: 0, a6: 0 },
  },
  lens: {
    name: 'Custom spherical lens', description: 'Independent signed surface radii', icon: 'lens',
    defaults: { diameter: 25.4, thickness: 5, n: 1.517, r1: 60, r2: -60 },
  },
  thinLens: {
    name: 'Ideal thin lens', description: 'Paraxial focal-length model', icon: 'thin',
    defaults: { diameter: 25.4, focalLength: 100 },
  },
  window: {
    name: 'Flat window', description: 'Plane-parallel optical plate', icon: 'window',
    defaults: { diameter: 25.4, thickness: 4, n: 1.46, r1: 0, r2: 0 },
  },
  mirror: {
    name: 'On-axis mirror', description: 'Flat or spherical reflector', icon: 'mirror',
    defaults: { diameter: 25.4, r1: -120 },
  },
  boundary: {
    name: 'Index boundary', description: 'Planar transition to a new medium', icon: 'boundary',
    defaults: { nEnd: 1.00027 },
  },
  gradient: {
    name: 'Index gradient', description: 'Linear axial refractive-index ramp', icon: 'gradient',
    defaults: { nEnd: 1.04, gradientLength: 45 },
  },
};

export function defaultProject() {
  return {
    source: { ...sourceDefaults },
    mediumN: 1,
    endZ: 390,
    elements: [
      { type: 'planoConvex', id: 'lens-1', z: 90, ...catalog.planoConvex.defaults },
      { type: 'window', id: 'window-1', z: 154, ...catalog.window.defaults },
      { type: 'biConvex', id: 'lens-2', z: 220, ...catalog.biConvex.defaults },
    ],
  };
}

const supportedSource = Object.keys(sourceDefaults);
const minValue = {
  mediumN: 1e-6,
  n: 1e-6,
  nEnd: 1e-6,
  wavelengthNm: 1e-6,
  waistX: 1e-9,
  waistY: 1e-9,
  halfAngleDeg: 0.001,
  rayCount: 3,
  diameter: 0.001,
  thickness: 0.001,
  gradientLength: 0.001,
};
const maxValue = { rayCount: 201, halfAngleDeg: 89 };

export function numericField(key, value) {
  if (key.endsWith('Y') && axisFields.includes(key.slice(0, -1))) key = key.slice(0, -1);
  return Number.isFinite(value)
    && value >= (minValue[key] ?? -Infinity)
    && value <= (maxValue[key] ?? Infinity)
    && (key !== 'rayCount' || Number.isInteger(value))
    && (key !== 'focalLength' || value !== 0);
}

function readValue(raw, key, fallback) {
  const value = raw[key] ?? fallback;
  if (!numericField(key, value)) throw new Error(`Invalid value for ${key}.`);
  return value;
}

export function readProject(value) {
  if (value?.format !== 'optics-workbench' || value.version !== 1) {
    throw new Error('Choose a version 1 Optics Workbench project.');
  }
  const raw = value.system;
  if (!raw?.source || !Array.isArray(raw.elements) || raw.elements.length > 200) {
    throw new Error('A project needs a source and up to 200 optical elements.');
  }
  const source = {};
  for (const key of supportedSource) {
    source[key] = key === 'elliptical'
      ? raw.source[key] === true
      : readValue(raw.source, key, sourceDefaults[key]);
  }
  const endZ = readValue(raw, 'endZ', 390);
  if (endZ <= source.z) throw new Error('The plot end must be beyond the source.');
  const ids = new Set(['source']);
  const elements = raw.elements.map((element) => {
    if (!element || !Object.hasOwn(catalog, element.type) || typeof element.id !== 'string'
      || !/^[a-zA-Z0-9_-]{1,80}$/.test(element.id) || ids.has(element.id)) {
      throw new Error('Every optical element needs a supported type and unique ID.');
    }
    ids.add(element.id);
    const result = {
      id: element.id, type: element.type, z: readValue(element, 'z', 60),
    };
    for (const [key, fallback] of Object.entries(catalog[element.type].defaults)) {
      result[key] = readValue(element, key, fallback);
    }
    for (const key of axisFields) {
      if (Object.hasOwn(result, key) && element[key + 'Y'] != null) {
        result[key + 'Y'] = readValue(element, key + 'Y', result[key]);
      }
    }
    if (Object.hasOwn(result, 'n') && Object.hasOwn(materials, element.material)) result.material = element.material;
    if (['shape', 'front', 'rear'].includes(element.radiusHold)) result.radiusHold = element.radiusHold;
    return result;
  });
  return { source, elements, endZ, mediumN: readValue(raw, 'mediumN', 1) };
}
