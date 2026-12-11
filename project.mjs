import { axisFields, isBehindSource, materials } from './prescription.mjs';
import { compileIndexExpression, DEFAULT_REGION_OPACITY, isMediumChange, validRegionColor } from './medium.mjs';

export const lightSpeed = 299792.458; // wavelength [nm] × frequency [THz]
export const defaultDisplay = { names: true, focalLengths: true, waist: true, rayleigh: true, regions: true };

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
  fullCircle: false,
  rayImagePath: '',
  rayCount: 31,
  detectorZ: null,
  detectorDiameter: 10,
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
    name: 'Curved mirror', description: 'Mirror from an earlier project', icon: 'mirror', legacy: true,
    defaults: { diameter: 25.4, r1: -120, incidenceDeg: 0 },
  },
  steeringMirror: {
    name: 'Steering mirror', description: 'Lens equivalent along the unfolded path', icon: 'mirror',
    defaults: { diameter: 25.4, r1: -120, incidenceDeg: 0 },
  },
  reflectingMirror: {
    name: 'Reflecting mirror', description: 'Front-facing collector behind the source', icon: 'mirror', rayOnly: true,
    defaults: { diameter: 25.4, r1: 120 },
  },
  apertureStop: {
    name: 'Aperture stop', description: 'Centered circular opening for ray filtering', icon: 'aperture', rayOnly: true,
    defaults: { diameter: 10 },
  },
  boundary: {
    name: 'Index boundary', description: 'Planar transition to a new medium', icon: 'boundary',
    defaults: { nEnd: 1.00027 },
  },
  gradient: {
    name: 'Index gradient', description: 'Linear or custom axial index profile', icon: 'gradient',
    defaults: { nEnd: 1.04, gradientLength: 45 },
  },
};

export function rearReflectorPosition(elements, sourceZ) {
  return Math.min(sourceZ, ...elements.map(({ z }) => z)) - catalog.reflectingMirror.defaults.r1 / 2;
}

export function defaultProject() {
  return {
    source: { ...sourceDefaults },
    mediumN: 1,
    mediumOpacity: DEFAULT_REGION_OPACITY,
    display: { ...defaultDisplay },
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
  mediumOpacity: 0,
  opacity: 0,
  incidenceDeg: -89.9,
  n: 1e-6,
  nEnd: 1e-6,
  wavelengthNm: 1e-6,
  waistX: 1e-9,
  waistY: 1e-9,
  halfAngleDeg: 0.001,
  rayCount: 3,
  diameter: 0.001,
  detectorDiameter: 0.001,
  thickness: 0.001,
  gradientLength: 0.001,
};
const maxValue = { rayCount: 201, halfAngleDeg: 89, incidenceDeg: 89.9, mediumOpacity: 1, opacity: 1 };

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
    if (typeof sourceDefaults[key] === 'boolean') source[key] = raw.source[key] === true;
    else if (key === 'detectorZ' && raw.source[key] == null) source[key] = null;
    else if (key === 'rayImagePath') source[key] = typeof raw.source[key] === 'string' && /^[a-zA-Z0-9_-]{1,80}:[+-]$/.test(raw.source[key]) ? raw.source[key] : '';
    else source[key] = readValue(raw.source, key, sourceDefaults[key]);
  }
  const endZ = readValue(raw, 'endZ', 390);
  if (endZ <= source.z) throw new Error('The plot end must be beyond the source.');
  if (source.detectorZ !== null && (source.detectorZ <= source.z || source.detectorZ > endZ)) {
    throw new Error('The detector must be after the source and within the plot.');
  }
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
    if (element.type === 'asphere') {
      for (const key of ['a4Rear', 'a6Rear']) {
        if (element[key] != null || element[key + 'Y'] != null) result[key] = readValue(element, key, 0);
      }
    }
    for (const key of axisFields) {
      if (element.type !== 'apertureStop' && Object.hasOwn(result, key) && element[key + 'Y'] != null) {
        result[key + 'Y'] = readValue(element, key + 'Y', result[key]);
      }
    }
    if (element.type === 'reflectingMirror') {
      result.r1 = Math.abs(result.r1) || catalog.reflectingMirror.defaults.r1;
      if (result.r1Y != null) result.r1Y = Math.abs(result.r1Y) || result.r1;
    }
    if (Object.hasOwn(result, 'n') && Object.hasOwn(materials, element.material)) result.material = element.material;
    if (['shape', 'front', 'rear'].includes(element.radiusHold)) result.radiusHold = element.radiusHold;
    if (element.type === 'boundary' && element.n != null) result.nEnd = readValue(element, 'n', result.nEnd);
    if (isMediumChange(element.type) && validRegionColor(element.color)) result.color = element.color;
    if (isMediumChange(element.type) && element.opacity != null) result.opacity = readValue(element, 'opacity', DEFAULT_REGION_OPACITY);
    if (element.type === 'gradient' && (element.indexProfile === 'custom' || element.indexExpression != null)) {
      compileIndexExpression(element.indexExpression);
      result.indexExpression = element.indexExpression;
      if (element.indexProfile === 'custom') result.indexProfile = 'custom';
    }
    return result;
  });
  for (const element of elements) {
    if (element.type === 'reflectingMirror' && !isBehindSource(element.z, source.z)) {
      element.z = rearReflectorPosition(elements, source.z);
    }
  }
  const display = Object.fromEntries(Object.entries(defaultDisplay).map(([key, fallback]) => [key,
    typeof raw.display?.[key] === 'boolean' ? raw.display[key] : fallback]));
  return { source, elements, endZ, display, mediumN: readValue(raw, 'mediumN', 1),
    mediumOpacity: readValue(raw, 'mediumOpacity', DEFAULT_REGION_OPACITY) };
}
