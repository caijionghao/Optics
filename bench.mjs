import { collectionDetector, surfaceSag } from './physics.mjs';
import { axisPrescription, focalLength, hasFocalLength, mirrorModel, mirrorProjection } from './prescription.mjs';
import { DEFAULT_REGION_OPACITY, isMediumChange, regionColor } from './medium.mjs';

const svgNS = 'http://www.w3.org/2000/svg';
const colors = {
  grid: 'var(--bench-grid)',
  axis: 'var(--bench-axis)',
  muted: 'var(--bench-muted)',
  cyan: 'var(--bench-cyan)',
  mint: 'var(--bench-mint)',
  violet: 'var(--bench-violet)',
  glass: 'var(--bench-glass)',
  teal: 'var(--bench-teal)',
  amber: 'var(--bench-amber)',
};
const opticNames = {
  thinLens: 'Thin lens',
  planoConvex: 'Plano-convex',
  biConvex: 'Bi-convex',
  asphere: 'Asphere',
  lens: 'Custom lens',
  window: 'Window',
  mirror: 'Curved mirror',
  steeringMirror: 'Steering mirror',
  reflectingMirror: 'Reflecting mirror',
  apertureStop: 'Aperture stop',
  boundary: 'Boundary',
  gradient: 'Gradient',
};
let nextBenchId = 0;

const finite = value => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const coordinate = value => Number(value.toFixed(2));
const escapeText = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function formatTick(value, step) {
  let decimals = clamp(Math.ceil(-Math.log10(step)), 0, 7);
  const scaledStep = step * 10 ** decimals;
  if (Math.abs(scaledStep - Math.round(scaledStep)) > 1e-7) decimals++;
  const number = Math.abs(value) < step / 100 ? 0 : value;
  return String(Number(number.toFixed(decimals))).replace('-', '−');
}

function ticksBetween(min, max, desired) {
  const rough = (max - min) / desired;
  if (!finite(rough) || rough <= 0) return { values: [], step: 1 };

  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find(candidate => candidate * power >= rough) ?? 10) * power;
  const values = [];
  for (let index = Math.ceil(min / step); index <= Math.floor(max / step) && values.length < 50; index++) {
    values.push(index * step);
  }
  return { values, step };
}

function pathThrough(points) {
  if (points.length === 0) return '';
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${coordinate(x)} ${coordinate(y)}`).join(' ');
}

function line(x1, y1, x2, y2, attributes) {
  return `<line x1="${coordinate(x1)}" y1="${coordinate(y1)}" x2="${coordinate(x2)}" y2="${coordinate(y2)}" ${attributes}/>`;
}

function defaultView({ system, mode, result, travelRanges = [] }) {
  const sourceZ = finite(system?.source?.z) ? system.source.z : 0;
  let minZ = sourceZ;
  let maxZ = Math.max(sourceZ + 1, finite(system?.endZ) ? system.endZ : sourceZ + 500);
  let maxY = .1;

  for (const element of system?.elements ?? []) {
    if (!finite(element.z) || (mode !== 'ray' && ['reflectingMirror', 'apertureStop'].includes(element.type))) continue;
    minZ = Math.min(minZ, element.z);
    const length = element.type === 'gradient' ? element.gradientLength : element.thickness;
    maxZ = Math.max(maxZ, element.z + (finite(length) ? Math.max(0, length) : 0));
  }
  for (const { min, max } of travelRanges) {
    minZ = Math.min(minZ, min);
    maxZ = Math.max(maxZ, max);
  }
  if (mode === 'ray') {
    minZ = Math.min(minZ, result?.left ?? minZ);
    const sourceHeight = Math.abs(system?.source?.y ?? 0);
    maxY = Math.max(maxY, sourceHeight, ...((system?.elements ?? []).map(({ diameter }) => (diameter ?? 0) * .35)));
    for (const ray of [...(result?.rays ?? []), ...(result?.raysY ?? [])]) {
      if (!ray.collected) continue;
      for (const point of ray.points) {
        if (!finite(point.z) || !finite(point.y)) continue;
        minZ = Math.min(minZ, point.z);
        maxZ = Math.max(maxZ, point.z);
        maxY = Math.max(maxY, Math.abs(point.y));
      }
    }
  } else {
    for (const sample of result?.samples ?? []) {
      if (!finite(sample.z)) continue;
      minZ = Math.min(minZ, sample.z);
      maxZ = Math.max(maxZ, sample.z);
      if (finite(sample.wx)) maxY = Math.max(maxY, sample.wx);
      if (system?.source?.elliptical && finite(sample.wy)) maxY = Math.max(maxY, sample.wy);
    }
  }

  const padding = (maxZ - minZ) * .045;
  return { zMin: minZ - padding, zMax: maxZ + padding, yMin: -maxY * 1.22, yMax: maxY * 1.22 };
}

function makeScales(view, width, height) {
  const left = width < 470 ? 44 : 52;
  const top = 19;
  const right = width - 18;
  const bottom = height - 46;
  const x = z => left + (z - view.zMin) / (view.zMax - view.zMin) * (right - left);
  const y = radius => bottom - (radius - view.yMin) / (view.yMax - view.yMin) * (bottom - top);
  const toZ = pixel => view.zMin + (pixel - left) / (right - left) * (view.zMax - view.zMin);
  const toY = pixel => view.yMin + (bottom - pixel) / (bottom - top) * (view.yMax - view.yMin);
  return { left, right, top, bottom, x, y, toZ, toY };
}

function gridMarkup(view, scales, mode) {
  const { left, right, top, bottom, x, y } = scales;
  const vertical = ticksBetween(view.zMin, view.zMax, (right - left) / 84);
  const horizontal = ticksBetween(view.yMin, view.yMax, (bottom - top) / 48);
  const grid = [];
  const labels = [];
  for (const z of vertical.values) {
    grid.push(line(x(z), top, x(z), bottom, `stroke="${colors.grid}" opacity=".72"`));
    labels.push(`<text x="${x(z)}" y="${bottom + 17}" text-anchor="middle">${formatTick(z, vertical.step)}</text>`);
  }
  for (const h of horizontal.values) {
    const onAxis = Math.abs(h) < horizontal.step / 100;
    grid.push(line(left, y(h), right, y(h), onAxis
      ? `stroke="${colors.axis}" stroke-dasharray="4 5"`
      : `stroke="${colors.grid}" opacity=".72"`));
    labels.push(`<text x="${left - 9}" y="${y(h) + 3.5}" text-anchor="end">${formatTick(h, horizontal.step)}</text>`);
  }
  labels.push(`<text x="${(left + right) / 2}" y="${bottom + 37}" text-anchor="middle">${mode === 'ray' ? 'Axial position z (mm)' : 'Propagation distance z (mm)'}</text>`);
  labels.push(`<text transform="translate(11 ${(top + bottom) / 2}) rotate(-90)" text-anchor="middle">${mode === 'ray' ? 'Ray height (mm)' : 'Beam radius (mm)'}</text>`);
  return {
    grid: grid.join(''),
    labels: `<g class="bench-axis-label">${labels.join('')}</g>`,
  };
}

function gaussianMarkup(system, samples, scales) {
  const branches = new Map();
  for (const sample of samples) {
    const branch = sample.branch ?? 0;
    if (!branches.has(branch)) branches.set(branch, []);
    branches.get(branch).push(sample);
  }

  function envelope(key, paint, dashed) {
    let output = '';
    for (const [branch, points] of branches) {
      const upper = [];
      const lower = [];
      for (const point of points) {
        if (!finite(point.z) || !finite(point[key])) continue;
        upper.push([scales.x(point.z), scales.y(point[key])]);
        lower.push([scales.x(point.z), scales.y(-point[key])]);
      }
      if (upper.length < 2) continue;
      if (!dashed) {
        output += `<path d="${pathThrough([...upper, ...lower.slice().reverse()])}Z" fill="${paint}" opacity="${branch ? .075 : .105}"/>`;
      }
      const pattern = dashed ? ' stroke-dasharray="5 4"' : '';
      output += `<path d="${pathThrough(upper)} ${pathThrough(lower)}" stroke="${paint}" stroke-width="${dashed ? 1.25 : 1.8}" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${branch ? .65 : .94}"${pattern}/>`;
    }
    return output;
  }

  return envelope('wx', colors.cyan, false)
    + (system.source?.elliptical ? envelope('wy', colors.mint, true) : '');
}

function rayMarkup(rays, scales, axisY = false) {
  return [...rays].sort((a, b) => Number(a.collected) - Number(b.collected)).map(ray => {
    const blocked = ray.status === 'blocked';
    const color = ray.collected ? (axisY ? colors.mint : colors.cyan) : blocked ? colors.amber : colors.muted;
    const points = ray.points.filter(point => finite(point.z) && finite(point.y))
      .map(point => [scales.x(point.z), scales.y(point.y)]);
    const pattern = ray.collected ? '' : ' stroke-dasharray="3 5"';
    return `<path class="${ray.collected ? 'bench-ray-collected' : 'bench-ray-uncollected'}${ray.reflected ? ' bench-ray-reflected' : ''}${ray.launchedBackward ? ' bench-ray-backward' : ''}${blocked ? ' bench-ray-blocked' : ''}" d="${pathThrough(points)}"
      fill="none" stroke="${color}" stroke-width="${ray.collected ? '1.25' : '1'}" opacity="${ray.collected ? '.84' : blocked ? '.65' : '.33'}"${pattern}/>`;
  }).join('');
}

function sourceMarkup(system, mode, scales) {
  const { source } = system;
  if (!finite(source?.z)) return '';
  const x = scales.x(source.z);
  const y = scales.y(mode === 'ray' && finite(source.y) ? source.y : 0);
  return `<g><circle cx="${x}" cy="${y}" r="8" fill="${colors.cyan}" opacity=".13"/>
    <circle cx="${x}" cy="${y}" r="3.3" fill="${colors.cyan}"/><title>Source</title></g>`;
}

function detectorMarkup(detector, scales) {
  if (!detector) return '';
  const { left, right, top, bottom, x, y } = scales;
  const position = x(detector.z);
  if (position < left || position > right) return '';
  const high = clamp(y(detector.diameter / 2), top, bottom);
  const low = clamp(y(-detector.diameter / 2), top, bottom);
  return `<g class="bench-detector" role="button" tabindex="0" aria-label="Edit detector">
    <rect class="bench-detector-hit" x="${position - 8}" y="${top}" width="16" height="${bottom - top}" fill="transparent"/>
    ${line(position, top, position, bottom, 'stroke="var(--bench-cyan)" opacity=".55" stroke-dasharray="3 4"')}
    ${line(position, high, position, low, 'stroke="var(--bench-cyan)" stroke-width="4" stroke-linecap="round"')}
    <text class="bench-annotation" x="${clamp(position - 8, left + 10, right - 43)}" y="${top + 17}" fill="var(--bench-cyan)" text-anchor="end">Detector</text>
    <title>Detector Ø ${formatTick(detector.diameter, .01)} mm at z = ${formatTick(detector.z, .01)} mm. Drag to move.</title></g>`;
}

function focusMarkup(system, mode, output, scales, outputY) {
  const { x, y, left, right, top, bottom } = scales;
  const { waist = true, rayleigh = true } = system.display ?? {};
  if (!output || (!waist && (mode === 'ray' || !rayleigh))) return '';
  const rayMarker = (out, prefix = '') => ({ z: out.focusZ, h: out.focusY,
    text: `${prefix}${out.virtual ? 'Virtual focus' : 'Best focus'}`, coneNA: out.focusConeNA });
  const markers = mode === 'ray'
    ? [rayMarker(output, outputY ? 'X ' : '')]
    : [{ z: output.positionX, h: 0, text: system.source?.elliptical ? 'X waist' : 'Beam waist', virtual: output.virtualX, rayleigh: output.rayleighX }];
  if (mode === 'ray' && outputY) {
    markers.push(rayMarker(outputY, 'Y '));
  }
  if (mode === 'gaussian' && system.source?.elliptical) {
    markers.push({ z: output.positionY, h: 0, text: 'Y waist', virtual: output.virtualY, rayleigh: output.rayleighY });
  }
  const visible = markers.filter(marker => finite(marker.z) && finite(marker.h)
    && x(marker.z) >= left && x(marker.z) <= right);
  return visible.map((marker, index) => {
    const cx = x(marker.z);
    const cy = y(marker.h);
    const color = index ? colors.mint : colors.violet;
    const previousX = index ? x(visible[index - 1].z) : null;
    const labelY = bottom - (previousX !== null && Math.abs(cx - previousX) < 190 ? 24 : 9);
    const rayleighText = rayleigh && finite(marker.rayleigh) ? `zᵣ = ${formatTick(marker.rayleigh, .01)} mm` : '';
    const markerText = `${marker.virtual ? 'Virtual ' : ''}${marker.text}`;
    const text = [waist ? markerText : '', rayleighText].filter(Boolean).join(' · ');
    if (!text) return '';
    const halfWidth = Math.min((right - left) / 2, text.length * 3);
    const glyph = waist ? `${line(cx, top, cx, bottom, `stroke="${color}" opacity=".62" stroke-dasharray="4 4"`)}
      <circle cx="${cx}" cy="${cy}" r="4.3" fill="var(--bench-focus-bg)" stroke="${color}" stroke-width="1.5"/>` : '';
    return `<g class="bench-focus-marker">${glyph}
      <text class="bench-annotation" x="${clamp(cx, left + halfWidth, right - halfWidth)}" y="${labelY}" fill="${color}" text-anchor="middle">${text}</text>
      <title>${markerText} at ${formatTick(marker.z, .01)} mm${rayleighText ? ` · ${rayleighText}` : ''}${finite(marker.coneNA) ? ` · Focus cone NA ${formatTick(marker.coneNA, .00001)}` : ''}</title></g>`;
  }).join('');
}

function apertureStopMarkup(cx, cy, gap, top, bottom, selected) {
  const color = selected ? colors.amber : colors.muted;
  const blades = [[top, Math.min(bottom, cy - gap)], [Math.max(top, cy + gap), bottom]];
  return `<g class="bench-aperture-stop">${blades.map(([start, end]) => end > start
    ? line(cx, start, cx, end, `stroke="${color}" stroke-width="5" opacity=".8"`) : '').join('')}
    ${[cy - gap, cy + gap].filter((rim) => rim >= top && rim <= bottom)
      .map((rim) => line(cx - 5, rim, cx + 5, rim, `stroke="${color}" stroke-width="2"`)).join('')}</g>`;
}

function opticShape(element, cx, cy, halfHeight, selected, pxPerMm, physicalScale, mediumColor) {
  const edge = selected ? 'var(--bench-glass-selected)' : colors.glass;
  const aperture = finite(element.diameter) ? Math.max(.001, element.diameter / 2) : 12.5;
  const sagScale = physicalScale ? pxPerMm : clamp(pxPerMm, 1.1, 3.7);

  function surface(index, offset, fallback) {
    return Array.from({ length: 17 }, (_, point) => {
      const fraction = point / 8 - 1;
      const sag = surfaceSag(element, index, fraction * aperture);
      const effectiveSag = finite(sag) ? sag * sagScale : fallback * fraction ** 2;
      const displacement = physicalScale ? effectiveSag : clamp(effectiveSag, -14, 14);
      return [cx + offset + displacement, cy + fraction * halfHeight];
    });
  }

  switch (element.type) {
    case 'boundary':
    case 'gradient':
      return line(cx, cy - halfHeight, cx, cy + halfHeight, `class="bench-medium-edge" stroke="${mediumColor}" stroke-width="${selected ? 3 : 2}" stroke-dasharray="5 4"`);
    case 'mirror':
    case 'steeringMirror':
    case 'reflectingMirror': {
      if (mirrorModel(element.type, physicalScale ? 'ray' : 'gaussian') === 'reflecting') {
        const angle = element.type === 'reflectingMirror' ? 0 : (element.incidenceDeg ?? 0) * Math.PI / 180;
        const sine = Math.sin(angle);
        const cosine = Math.cos(angle);
        const points = Array.from({ length: 25 }, (_, i) => {
          const height = aperture * (i / 12 - 1);
          const sag = surfaceSag(element, 1, height);
          const depth = finite(sag) ? sag : 0;
          return [cx + pxPerMm * (depth * cosine - height * sine), cy - halfHeight / aperture * (depth * sine + height * cosine)];
        });
        const path = pathThrough(points);
        return `<path class="bench-mirror-reflector" d="${path}" fill="none" stroke="var(--bench-mirror)" stroke-width="5"/>
          <path d="${path}" fill="none" stroke="var(--bench-violet)" stroke-width="1.5"/>`;
      }
      const front = surface(1, -3, 4);
      const back = surface(1, 3, 4);
      return `<path class="bench-mirror-equivalent" d="${pathThrough([...front, ...back.reverse()])}Z"
        fill="var(--bench-mirror)" fill-opacity=".55" stroke="var(--bench-violet)" stroke-width="1.5" stroke-dasharray="3 2"/>`;
    }
    case 'thinLens': {
      const path = pathThrough([[cx, cy - halfHeight], [cx, cy + halfHeight]]);
      return `<path d="${path}" stroke="${edge}" stroke-width="2"/><path d="M${cx - 4} ${cy - halfHeight + 5}L${cx} ${cy - halfHeight}L${cx + 4} ${cy - halfHeight + 5}M${cx - 4} ${cy + halfHeight - 5}L${cx} ${cy + halfHeight}L${cx + 4} ${cy + halfHeight - 5}" stroke="${edge}" fill="none" stroke-width="1.35"/>`;
    }
    default: {
      const thickness = finite(element.thickness) ? Math.max(0, element.thickness) : 1;
      const visualWidth = physicalScale ? thickness * pxPerMm : clamp(thickness * pxPerMm, 8, 24);
      const frontOffset = physicalScale ? 0 : -visualWidth / 2;
      const front = surface(1, frontOffset, 3);
      const back = surface(2, frontOffset + visualWidth, -3);
      const path = pathThrough([...front, ...back.reverse()]);
      return `<path d="${path}Z" fill="${selected ? 'var(--bench-glass-fill-selected)' : 'var(--bench-glass-fill)'}" fill-opacity="${selected ? '.70' : '.63'}" stroke="${edge}" stroke-width="${selected ? 1.5 : 1.15}"/>`;
    }
  }
}

function focalAnnotation(system, element) {
  if (!hasFocalLength(element)) return '';
  const value = (axis) => {
    const f = focalLength(system, element, axis);
    return f === Infinity ? '∞' : finite(f) ? `${formatTick(f, .1)} mm` : '—';
  };
  return system.source?.elliptical ? `fₓ = ${value('X')} · fᵧ = ${value('Y')}` : `f = ${value('X')}`;
}

function regionMarkup(system, regions, scales, clipId) {
  if (system.display?.regions === false || !regions?.length) return '';
  const { x, left, right, top, bottom } = scales;
  const changes = system.elements.filter(({ type }) => isMediumChange(type)).sort((a, b) => a.z - b.z);
  const styles = new Map(changes.map((element, index) => [element.id, {
    color: regionColor(element, index), opacity: element.opacity ?? system.mediumOpacity ?? DEFAULT_REGION_OPACITY,
  }]));
  return regions.map((region, index) => {
    const x1 = clamp(x(region.start), left, right);
    const x2 = clamp(x(region.end), left, right);
    if (x2 <= x1) return '';
    const { color, opacity } = styles.get(region.id) ?? {};
    if (!opacity) return '';
    let fill = color;
    let definition = '';
    let title = `Index n = ${formatTick(region.n ?? 0, .0001)}`;
    if (region.profile) {
      const min = Math.min(...region.profile);
      const max = Math.max(...region.profile);
      const id = `${clipId}-medium-${index}`;
      const stops = Array.from({ length: 17 }, (_, i) => {
        const n = region.profile[Math.round(i / 16 * (region.profile.length - 1))];
        const shade = max > min ? .56 + .44 * (n - min) / (max - min) : 1;
        return `<stop offset="${i / 16}" stop-color="${color}" stop-opacity="${shade}"/>`;
      }).join('');
      definition = `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x(region.start)}" x2="${x(region.end)}" y1="0" y2="0">${stops}</linearGradient>`;
      fill = `url(#${id})`;
      title = `Index gradient n = ${formatTick(min, .0001)} to ${formatTick(max, .0001)}`;
    }
    return `${definition}<rect class="bench-medium-region" x="${x1}" y="${top}" width="${x2 - x1}" height="${bottom - top}"
      fill="${fill}" fill-opacity="${opacity}"><title>${title}</title></rect>`;
  }).join('');
}

function travelRangeMarkup(system, ranges, scales) {
  if (!ranges?.length) return '';
  const { x, left, right, top, bottom } = scales;
  const slot = Math.min(20, (bottom - top - 48) / ranges.length);
  return ranges.map(({ id, min, max }, index) => {
    const start = clamp(x(min), left, right);
    const end = clamp(x(max), left, right);
    if (end <= start) return '';
    const y = bottom - 30 - slot * (index + 1);
    const height = Math.max(0.5, slot - Math.min(4, slot / 3));
    const optic = system.elements.find((element) => element.id === id);
    const name = optic?.name ?? opticNames[optic?.type] ?? 'Optic';
    const title = `${name} travel: ${min} to ${max} mm`;
    const text = slot >= 15 && end - start >= name.length * 5.7 + 10
      ? `<text class="bench-annotation" x="${(start + end) / 2}" y="${y + height / 2}" text-anchor="middle" dominant-baseline="central" fill="${colors.amber}">${escapeText(name)}</text>` : '';
    return `<g class="bench-travel-range" data-range-optic="${escapeText(id)}" data-min="${min}" data-max="${max}">
      <rect x="${start}" y="${y}" width="${end - start}" height="${height}" fill="${colors.amber}" fill-opacity=".19"/>
      ${line(start, y, start, y + height, `stroke="${colors.amber}"`)}${line(end, y, end, y + height, `stroke="${colors.amber}"`)}
      ${text}<title>${escapeText(title)}</title></g>`;
  }).join('');
}

function opticsMarkup(system, selectedId, view, scales, mode, movableIds) {
  const elements = (system.elements ?? []).filter(({ type }) => mode === 'ray' || !['reflectingMirror', 'apertureStop'].includes(type));
  const { names = true, focalLengths = true } = system.display ?? {};
  const { x, y, left, right, top, bottom } = scales;
  const cy = y(0);
  const pxPerMm = (right - left) / (view.zMax - view.zMin);
  const height = bottom - top;
  const physicalScale = mode === 'ray';
  const mediumColors = new Map(elements.filter(({ type }) => isMediumChange(type)).sort((a, b) => a.z - b.z)
    .map((element, index) => [element.id, regionColor(element, index)]));
  const visible = elements
    .filter(element => finite(element.z) && x(element.z) >= left - 12 && x(element.z) <= right + 12)
    .map(element => ({
      element,
      cx: x(element.z),
      name: String(element.name || opticNames[element.type] || 'Optic'),
      mirror: mirrorModel(element.type, mode),
      focus: mirrorModel(element.type, mode) === 'reflecting' ? '' : focalAnnotation(system, element),
      selected: element.id === selectedId,
      movable: movableIds?.has(element.id),
    }));
  const labelPositions = [];
  const drawLabels = new Set();
  const labelOrder = ({ movable, selected }) => movable ? 2 : selected ? 1 : 0;
  for (const item of [...visible].sort((a, b) => labelOrder(b) - labelOrder(a))) {
    const halfWidth = Math.max(names ? item.name.length : 0,
      ...(focalLengths ? item.focus.split(' · ').map((part) => part.length) : [])) * 2.85 + 4;
    const start = item.cx - halfWidth;
    const end = item.cx + halfWidth;
    if (start >= left && end <= right && !labelPositions.some(([from, to]) => start < to && end > from)) {
      labelPositions.push([start, end]);
      drawLabels.add(item.element.id);
    }
  }

  return visible.map(({ element, cx, name, focus, mirror, selected, movable }) => {
    const aperture = finite(element.diameter) && element.diameter > 0 ? element.diameter : 25;
    const diameter = mirror === 'steering' ? aperture * mirrorProjection(element) : aperture;
    const mediumColor = mediumColors.get(element.id);
    const stop = element.type === 'apertureStop';
    const extent = mediumColor ? Math.max(Math.abs(top - cy), Math.abs(bottom - cy))
      : physicalScale ? cy - y(diameter / 2)
      : clamp(Math.sqrt(diameter) * 9.5, 24, height * .32);
    const yOptic = system.source?.elliptical && !mediumColor && !stop ? axisPrescription(element, 'Y') : null;
    const yDiameter = yOptic?.diameter ?? diameter;
    const yExtent = physicalScale ? cy - y(yDiameter / 2) : clamp(Math.sqrt(yDiameter) * 9.5, 24, height * .32);
    const yShape = yOptic ? `<g class="bench-y-optic">${opticShape(yOptic, cx, cy, yExtent, false, pxPerMm, physicalScale)}</g>` : '';
    const mirrorWidth = mirror === 'reflecting' && element.type !== 'reflectingMirror'
      ? diameter * pxPerMm * Math.abs(Math.sin((element.incidenceDeg ?? 0) * Math.PI / 180)) : 0;
    const hitWidth = physicalScale ? 30 + mirrorWidth + (element.thickness ?? 0) * pxPerMm : 30;
    const hitLeft = cx - (30 + mirrorWidth) / 2;
    const hitLimit = Math.max(Math.abs(top - cy), Math.abs(bottom - cy));
    const hitHalfHeight = stop ? hitLimit : clamp(Math.max(extent, yOptic ? yExtent : 0) + 4, 12, hitLimit);
    const mirrorLabel = mirror ? (mirror === 'reflecting' ? ' · Reflecting surface' : ' · Forward lens equivalent') : '';
    const title = `${name} at ${formatTick(element.z, .01)} mm${focus ? `, ${focus}` : ''}${movable ? ' · Movable in fit' : ''}${mirrorLabel}`;
    const focalLines = focalLengths && focus ? focus.split(' · ') : [];
    const focalText = focalLines.map((label, index) => `<text class="bench-annotation bench-focal" x="${cx}" y="${top + (names ? 31 : 17) + 12 * index}" text-anchor="middle">${escapeText(label)}</text>`).join('');
    const labelColor = movable ? colors.amber : selected ? 'var(--bench-annotation-selected)' : colors.muted;
    const nameText = names ? `<text class="bench-annotation bench-element-name" x="${cx}" y="${top + 17}" text-anchor="middle" fill="${labelColor}">${escapeText(name)}</text>` : '';
    const annotation = drawLabels.has(element.id) ? nameText + focalText : '';
    const guide = selected ? line(cx, top + 23 + focalLines.length * 12, cx, bottom, 'stroke="var(--bench-guide)" opacity=".35" stroke-dasharray="3 5"') : '';
    const highlightTop = Math.max(top + 1, cy - hitHalfHeight);
    const highlightBottom = Math.min(bottom - 1, cy + hitHalfHeight);
    const highlight = movable && highlightBottom > highlightTop ? `<rect class="bench-fit-highlight"
      x="${hitLeft}" y="${highlightTop}" width="${hitWidth}" height="${highlightBottom - highlightTop}"
      rx="5" fill="${colors.amber}" fill-opacity="${physicalScale ? 0 : .12}" stroke="${colors.amber}" stroke-width="1.5" stroke-dasharray="4 3"/>` : '';
    const shape = stop ? apertureStopMarkup(cx, cy, extent, top, bottom, selected)
      : opticShape(element, cx, cy, extent, selected, pxPerMm, physicalScale, mediumColor);
    return `<g class="bench-optic" tabindex="0" role="button" aria-label="${escapeText(title)}" aria-pressed="${selected}" data-optic-id="${escapeText(element.id)}">
      <title>${escapeText(title)}</title>
      ${guide}${highlight}${shape}${yShape}
      <rect class="bench-hit" x="${hitLeft}" y="${cy - hitHalfHeight}" width="${hitWidth}" height="${2 * hitHalfHeight}" rx="4" fill="transparent"/>
      ${annotation}</g>`;
  }).join('');

}

/**
 * Draws the meridional plot. The host owns the model and simulation results.
 * Pointer callbacks report axial positions in mm.
 */
export function createBench(container, { onSelect, onSelectDetector, onMoveDetector, onMove, onMoveEnd } = {}) {
  const svg = document.createElementNS(svgNS, 'svg');
  const clipId = `optics-plot-${++nextBenchId}`;
  svg.setAttribute('class', 'optics-plot-svg');
  svg.setAttribute('role', 'group');
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-label', 'Interactive optical bench. Scroll to zoom, drag empty space to pan, or drag an optic or detector to move it.');
  Object.assign(svg.style, {
    display: 'block',
    width: '100%',
    height: '100%',
    touchAction: 'none',
    userSelect: 'none',
    cursor: 'grab',
  });
  container.append(svg);

  let width = 800;
  let height = 380;
  let state = { system: {}, mode: 'gaussian', result: null, selectedId: null };
  let viewOverride = null;
  let drag = null;

  function draw() {
    const focusedOptic = document.activeElement?.getAttribute('data-optic-id');
    const focusedDetector = svg.contains(document.activeElement) && document.activeElement.matches('.bench-detector');
    const view = viewOverride ?? drag?.view ?? defaultView(state);
    const scales = makeScales(view, width, height);
    const { left, right, top, bottom } = scales;
    const { system, mode, result, selectedId, movableIds, travelRanges } = state;
    const { grid, labels } = gridMarkup(view, scales, mode);
    const optics = opticsMarkup(system, selectedId, view, scales, mode, movableIds);
    const data = mode === 'ray'
      ? rayMarkup(result?.rays ?? [], scales) + rayMarkup(result?.raysY ?? [], scales, true)
      : gaussianMarkup(system, result?.samples ?? [], scales);

    svg.innerHTML = `<defs><clipPath id="${clipId}"><rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}"/></clipPath></defs>
      <style>
        .bench-axis-label { font: 10px ui-monospace, monospace; fill: ${colors.muted}; }
        .bench-annotation { font: 600 10.5px system-ui, sans-serif; paint-order: stroke; stroke: var(--bench-bg); stroke-width: 4px; stroke-linejoin: round; }
        .bench-focal { fill: ${colors.cyan}; }
        .bench-y-optic [stroke] { stroke: ${colors.mint}; stroke-dasharray: 4 3; }
        .bench-y-optic [fill]:not([fill="none"]) { fill-opacity: .18; }
        .bench-optic { cursor: ew-resize; outline: none; }
        .bench-optic:hover .bench-hit, .bench-optic:focus-visible .bench-hit { fill: var(--bench-hit); stroke: var(--bench-hit-edge); }
        .bench-detector { cursor: ew-resize; }
        .bench-detector:hover .bench-detector-hit, .bench-detector:focus-visible .bench-detector-hit { fill: var(--bench-hit); stroke: var(--bench-hit-edge); }
      </style>
      <rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="${colors.grid}"/>
      <g clip-path="url(#${clipId})">
        ${regionMarkup(system, result?.regions, scales, clipId)}${grid}${travelRangeMarkup(system, travelRanges, scales)}
        ${data}${focusMarkup(system, mode, result?.output, scales, result?.outputY)}
        ${sourceMarkup(system, mode, scales)}${optics}${detectorMarkup(mode === 'ray' && collectionDetector(system), scales)}
      </g>${labels}`;
    if (focusedOptic !== null && focusedOptic !== undefined) {
      Array.from(svg.querySelectorAll('[data-optic-id]'))
        .find(node => node.getAttribute('data-optic-id') === focusedOptic)?.focus({ preventScroll: true });
    } else if (focusedDetector) {
      svg.querySelector('.bench-detector')?.focus({ preventScroll: true });
    }
  }

  function resize() {
    const box = container.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    width = Math.max(180, Math.round(box.width));
    height = Math.max(160, Math.round(box.height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    draw();
  }

  function zoom(factor, point) {
    if (!finite(factor) || factor <= 0) return;
    const base = defaultView(state);
    const view = viewOverride ?? base;
    const { left, right, top, bottom, toZ, toY } = makeScales(view, width, height);
    const z = toZ(clamp(point?.x ?? (left + right) / 2, left, right));
    const y = toY(clamp(point?.y ?? (top + bottom) / 2, top, bottom));
    const span = view.zMax - view.zMin;
    const baseSpan = base.zMax - base.zMin;
    const scale = clamp(span / factor, baseSpan / 100, baseSpan * 20) / span;
    viewOverride = {
      zMin: z + (view.zMin - z) * scale,
      zMax: z + (view.zMax - z) * scale,
      yMin: y + (view.yMin - y) * scale,
      yMax: y + (view.yMax - y) * scale,
    };
    draw();
  }

  function reset() {
    viewOverride = null;
    draw();
  }

  function eventPoint(event) {
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    return point.matrixTransform(svg.getScreenCTM().inverse());
  }

  function opticFromTarget(target) {
    const id = target.closest('[data-optic-id]')?.getAttribute('data-optic-id');
    return state.system.elements?.find(element => String(element.id) === id);
  }

  svg.addEventListener('wheel', event => {
    event.preventDefault();
    zoom(Math.exp(clamp(-event.deltaY, -200, 200) * .002), eventPoint(event));
  }, { passive: false });

  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    const detector = !!event.target.closest('.bench-detector');
    const element = opticFromTarget(event.target);
    const view = viewOverride ?? defaultView(state);
    const point = eventPoint(event);
    const startZ = detector ? collectionDetector(state.system).z : element?.z;
    drag = {
      element, detector,
      pointerId: event.pointerId,
      start: point,
      startZ,
      view,
      lastZ: startZ,
      moved: false,
    };
    svg.setPointerCapture(event.pointerId);
    svg.style.cursor = element || detector ? 'ew-resize' : 'grabbing';
    if (element) onSelect?.(element.id);
  });

  svg.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = eventPoint(event);
    if (!drag.moved && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 3) return;
    drag.moved = true;
    const { toZ, toY } = makeScales(drag.view, width, height);
    const dz = toZ(point.x) - toZ(drag.start.x);
    if (drag.element || drag.detector) {
      const step = event.shiftKey ? 1 : .1;
      const z = coordinate(Math.round((drag.startZ + dz) / step) * step);
      if (z !== drag.lastZ) {
        drag.lastZ = z;
        if (drag.detector) onMoveDetector?.(z);
        else onMove?.(drag.element.id, z);
      }
    } else {
      const dy = toY(point.y) - toY(drag.start.y);
      viewOverride = {
        zMin: drag.view.zMin - dz,
        zMax: drag.view.zMax - dz,
        yMin: drag.view.yMin - dy,
        yMax: drag.view.yMax - dy,
      };
      draw();
    }
  });

  function endDrag(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const finished = drag;
    drag = null;
    svg.style.cursor = 'grab';
    if (finished.detector) {
      if (finished.moved) draw();
      else if (event.type === 'pointerup') onSelectDetector?.();
    } else if (finished.element && finished.moved) {
      viewOverride ??= finished.view;
      onMoveEnd?.(finished.element.id, finished.lastZ);
    }
  }

  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('lostpointercapture', endDrag);
  svg.addEventListener('keydown', event => {
    const element = opticFromTarget(event.target);
    const detector = event.target.closest('.bench-detector');
    if (detector && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      onSelectDetector?.();
    } else if (element && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      onSelect?.(element.id);
    } else if ((element || detector) && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      const startZ = detector ? collectionDetector(state.system).z : element.z;
      const z = coordinate(startZ + direction * (event.shiftKey ? 5 : .5));
      if (detector) onMoveDetector?.(z);
      else {
        onSelect?.(element.id);
        onMove?.(element.id, z);
        onMoveEnd?.(element.id, z);
      }
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoom(1.25);
    } else if (event.key === '-') {
      event.preventDefault();
      zoom(.8);
    } else if (event.key === 'Home') {
      event.preventDefault();
      reset();
    }
  });

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  return {
    update(nextState) {
      if (state.mode !== nextState.mode) viewOverride = null;
      state = nextState;
      draw();
    },
    zoom,
    reset,
    resize,
    dispose() {
      observer.disconnect();
      svg.remove();
    },
  };
}
