import { createBench } from './bench.mjs';
import { simulateGaussian, traceRays } from './physics.mjs';
import { catalog, defaultProject, lightSpeed, numericField, readProject } from './project.mjs';
import { axisFields, focalLength, hasFocalLength, materialIndex, materials, radiiForFocus, refractiveTypes } from './prescription.mjs';
import { icon } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const state = {
  system: defaultProject(),
  mode: 'gaussian',
  tab: 'source',
  selectedId: null,
  spectrum: 'wavelength',
  targets: { waistX: '', waistY: '', positionX: '', positionY: '', focusZ: '', na: '', focusZY: '', naY: '' },
  variables: [],
  candidate: null,
  fitMessage: '',
  fitWorker: null,
  expandedOptics: new Set(),
};
const numberFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 3, useGrouping: false });

function fmt(value, digits = 3) {
  if (!Number.isFinite(value)) return '—';
  if (value !== 0 && (Math.abs(value) < 10 ** -digits || Math.abs(value) >= 1e6)) {
    return value.toExponential(2);
  }
  return digits === 3 ? numberFormat.format(value)
    : new Intl.NumberFormat('en', { maximumFractionDigits: digits, useGrouping: false }).format(value);
}

function safe(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function setButton(id, glyph, label) {
  const button = $(id);
  button.innerHTML = icon(glyph) + (label ? `<span>${label}</span>` : '');
  if (label && (id === 'open-project' || id === 'save-project')) button.setAttribute('aria-label', label);
}

const staticButtons = [
  ['open-project', 'open', 'Open project'], ['save-project', 'save', 'Export project'],
  ['mode-gaussian', 'wave', 'Gaussian beam'], ['mode-ray', 'rays', 'Ray tracing'],
  ['zoom-out', 'minus'], ['zoom-in', 'plus'], ['zoom-reset', 'frame', 'Reset view'],
  ['tab-source', 'source', 'Source'], ['tab-element', 'lens', 'Element'], ['tab-fit', 'target', 'Fit'],
  ['add-optic', 'plus', 'Add optic'], ['close-catalog', 'close'],
];

for (const args of staticButtons) setButton(...args);
for (const [id, glyph] of [
  ['results-icon', 'target'], ['optics-icon', 'layers'], ['inspector-icon', 'sliders'],
  ['medium-icon', 'globe'], ['catalog-icon', 'layers'],
]) $(id).innerHTML = icon(glyph, 17);

$('chart-hint').innerHTML = `${icon('move', 13)} Drag optics or pan · Scroll to zoom`;

const bench = createBench($('bench'), {
  onSelect: selectOptic,
  onMove(id, z) {
    const element = state.system.elements.find((optic) => optic.id === id);
    if (!element || !Number.isFinite(z)) return;
    element.z = Number(z.toFixed(2));
    clearFit();
    redraw();
    renderOpticList();
    const field = $('inspector-content').querySelector('[data-element="z"]');
    if (state.selectedId === id && field && field !== document.activeElement) field.value = element.z;
  },
  onMoveEnd(id) {
    if (id === state.selectedId && state.tab === 'element') renderInspector();
  },
});

function showToast(message) {
  const toast = $('toast');
  clearTimeout(showToast.timer);
  toast.textContent = message;
  toast.hidden = false;
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 4300);
}

function metric(label, number, unit = '', digits = 3, suffix = '') {
  return `<div class="metric"><div class="metric-label">${label}</div><div class="metric-value">${fmt(number, digits)}${Number.isFinite(number) ? ` <small>${unit}${suffix}</small>` : ''}</div></div>`;
}

function renderResults(result) {
  const out = result.output ?? {};
  const gaussian = state.mode === 'gaussian';
  const elliptical = state.system.source.elliptical;
  let metrics;
  if (gaussian) {
    const waist = out.waistX;
    const wavelength = state.system.source.wavelengthNm * 1e-6;
    const rayleigh = Number.isFinite(waist) && out.n > 0 ? Math.PI * out.n * waist ** 2 / wavelength : null;
    const angle = rayleigh > 0 ? 1000 * waist / rayleigh : null;
    metrics = [
      metric(elliptical ? 'X waist radius' : 'Waist radius', Number.isFinite(waist) ? waist * 1000 : null, 'µm'),
      metric(elliptical ? 'X waist position' : 'Waist position', out.positionX, 'mm', 3, out.virtualX ? ' · virtual' : ''),
      ...(elliptical ? [
        metric('Y waist radius', Number.isFinite(out.waistY) ? out.waistY * 1000 : null, 'µm'),
        metric('Y waist position', out.positionY, 'mm', 3, out.virtualY ? ' · virtual' : ''),
      ] : [
        metric('Rayleigh range', rayleigh, 'mm'),
        metric('Half divergence', angle, 'mrad'),
      ]),
    ];
    $('results-context').textContent = Number.isFinite(out.n) ? `Output medium n = ${fmt(out.n, 6)}` : '';
  } else {
    metrics = [
      metric('Best focus position', out.focusZ, 'mm', 3, out.virtual ? ' · virtual' : ''),
      metric('Numerical aperture', out.na, '', 5),
      metric('RMS spot radius', Number.isFinite(out.rms) ? out.rms * 1000 : null, 'µm'),
      metric('Rays reaching output', out.transmitted, `/ ${out.total ?? state.system.source.rayCount}`, 0),
    ];
    $('results-context').textContent = Number.isFinite(out.focusY) ? `Focus height y = ${fmt(out.focusY, 5)} mm` : '';
  }
  if (!gaussian && elliptical && result.outputY) {
    const y = result.outputY;
    metrics[0] = metric('X focus position', out.focusZ, 'mm', 3, out.virtual ? ' · virtual' : '');
    metrics[1] = metric('X numerical aperture', out.na, '', 5);
    metrics[2] = metric('X RMS spot radius', Number.isFinite(out.rms) ? out.rms * 1000 : null, 'µm');
    metrics[3] = metric('X rays reaching output', out.transmitted, `/ ${out.total}`, 0);
    metrics.push(
      metric('Y focus position', y.focusZ, 'mm', 3, y.virtual ? ' · virtual' : ''),
      metric('Y numerical aperture', y.na, '', 5),
      metric('Y RMS spot radius', Number.isFinite(y.rms) ? y.rms * 1000 : null, 'µm'),
      metric('Y rays reaching output', y.transmitted, `/ ${y.total}`, 0),
    );
  }
  $('results').innerHTML = metrics.join('');
  const warnings = result.warnings ?? [];
  $('warnings').hidden = !warnings.length;
  $('warnings').innerHTML = warnings.map((warning) => `<li>${safe(warning)}</li>`).join('');
}

function redraw() {
  $('vacuum-wavelength').textContent = `Vacuum λ = ${fmt(state.system.source.wavelengthNm, 5)} nm`;
  let result;
  try {
    result = state.mode === 'gaussian' ? simulateGaussian(state.system) : traceRays(state.system);
  } catch (error) {
    console.error(error);
    result = { samples: [], rays: [], output: {}, warnings: ['This optical prescription could not be calculated. Check the source, media, and element geometry.'] };
  }
  renderResults(result);
  bench.update({ system: state.system, result, mode: state.mode, selectedId: state.selectedId });
}

function updateModeHeader() {
  const gaussian = state.mode === 'gaussian';
  $('mode-gaussian').setAttribute('aria-pressed', gaussian);
  $('mode-ray').setAttribute('aria-pressed', !gaussian);
  $('chart-title').textContent = gaussian ? 'Beam propagation' : 'Geometric ray trace';
  $('chart-icon').innerHTML = icon(gaussian ? 'wave' : 'rays', 17);
  $('results-title').textContent = gaussian ? 'Beam output' : 'Image analysis';
  $('footer-model').textContent = gaussian ? 'Paraxial Gaussian model' : '2D meridional ray model';
  const dual = state.system.source.elliptical;
  const first = gaussian ? (dual ? 'X envelope' : 'Beam envelope') : (dual ? 'X rays' : 'Traced rays');
  const legend = [['', first]];
  if (dual) legend.push(['axis-y', gaussian ? 'Y envelope' : 'Y rays']);
  legend.push(['violet', gaussian ? 'Waist' : 'Best focus'], ['optic', 'Optical element']);
  $('legend').innerHTML = legend.map(([style, label]) => `<span class="legend-item"><i class="legend-line ${style}"></i>${label}</span>`).join('');
}

function setMode(mode) {
  if (state.mode === mode) return;
  state.mode = mode;
  state.variables = [];
  clearFit();
  if (state.tab === 'fit') addVariable(true);
  updateModeHeader();
  renderInspector();
  redraw();
  bench.reset();
}

function setTab(tab) {
  if (tab === 'fit' && state.tab !== 'fit' && !state.variables.length) addVariable(true);
  state.tab = tab;
  renderInspector();
}

function selectOptic(id) {
  if (!state.system.elements.some((optic) => optic.id === id)) return;
  state.selectedId = id;
  setTab('element');
  renderOpticList();
  redraw();
}

function clearFit() {
  state.fitWorker?.terminate();
  state.fitWorker = null;
  state.candidate = null;
  state.fitMessage = '';
}

function removeOptic(id) {
  state.system.elements = state.system.elements.filter((optic) => optic.id !== id);
  state.variables = state.variables.filter((variable) => variable.id !== id);
  if (state.selectedId === id) {
    state.selectedId = null;
    if (state.tab === 'element') state.tab = 'source';
  }
  clearFit();
  refresh();
}

function opticIcon(type) {
  const entry = catalog[type];
  const purple = ['boundary', 'gradient', 'mirror'].includes(type) ? ' purple' : '';
  return `<span class="optic-symbol${purple}">${icon(entry.icon, 17)}</span>`;
}

function renderOpticList() {
  const elements = [...state.system.elements].sort((a, b) => a.z - b.z);
  $('optic-count').textContent = elements.length;
  $('optic-list').innerHTML = elements.length ? elements.map((element) => {
    const entry = catalog[element.type];
    return `<div class="optic-row${state.selectedId === element.id ? ' active' : ''}">
      <button class="optic-link" data-select="${element.id}" aria-pressed="${state.selectedId === element.id}">
        ${opticIcon(element.type)}
        <span><strong>${entry.name}</strong><small>${focalSummary(element) || entry.description}</small></span>
        <span class="optic-position">${fmt(element.z, 2)} mm</span>
      </button>
      <button class="icon-button" data-remove="${element.id}" title="Delete ${entry.name}" aria-label="Delete ${entry.name}">${icon('trash', 15)}</button>
    </div>`;
  }).join('') : '<p class="help" style="padding: 8px">Add an optic to start building your system.</p>';
}

const fieldSpec = {
  z: ['Axial position', 'mm'],
  y: ['Source height', 'mm'],
  waistX: ['Waist radius', 'µm'],
  waistY: ['Y waist radius', 'µm'],
  waistPositionX: ['Waist position', 'mm'],
  waistPositionY: ['Y waist position', 'mm'],
  wavelengthNm: ['Wavelength', 'nm'],
  frequency: ['Frequency', 'THz'],
  rayCount: ['Ray count', ''],
  halfAngleDeg: ['Launch half-angle', '°'],
  diameter: ['Clear diameter', 'mm'],
  thickness: ['Center thickness', 'mm'],
  n: ['Glass index', ''],
  r1: ['Front radius', 'mm'],
  r2: ['Rear radius', 'mm'],
  focalLength: ['Focal length', 'mm'],
  k1: ['Front conic', ''],
  k2: ['Rear conic', ''],
  a4: ['Front A₄', 'mm⁻³'],
  a6: ['Front A₆', 'mm⁻⁵'],
  nEnd: ['Downstream index', ''],
  gradientLength: ['Ramp length', 'mm'],
  mediumN: ['Background index', ''],
  endZ: ['Plot end position', 'mm'],
};

function inputField(key, value, group, { label, unit, wide = false, extra = '', type = 'number' } = {}) {
  const spec = fieldSpec[key] ?? [key, ''];
  return `<label class="field${wide ? ' field-wide' : ''}"><span class="field-label">${label ?? spec[0]}</span>
    <span class="field-box"><input type="${type}" step="any" data-${group}="${key}" value="${safe(value)}" ${extra}>
    <span class="field-unit">${unit ?? spec[1]}</span></span></label>`;
}

function dropdown(label, property, options, value) {
  return `<label class="field"><span class="field-label">${label}</span><span class="field-box"><select data-action="${property}">${options.map(([key, name]) =>
    `<option value="${safe(key)}"${key === value ? ' selected' : ''}>${safe(name)}</option>`).join('')}</select></span></label>`;
}

function inspectorHeading(glyph, title, detail) {
  return `<div class="inspector-heading"><span class="optic-symbol">${icon(glyph, 17)}</span>
    <div><h3>${title}</h3><small>${detail}</small></div></div>`;
}

function renderSource() {
  const { source } = state.system;
  const gaussian = state.mode === 'gaussian';
  const wave = state.spectrum === 'wavelength';
  const definition = dropdown('Spectral input', 'spectrum', [
    ['wavelength', 'Wavelength'], ['frequency', 'Frequency'],
  ], state.spectrum);
  const wavelength = wave ? inputField('wavelengthNm', source.wavelengthNm, 'source')
    : inputField('frequency', Number((lightSpeed / source.wavelengthNm).toPrecision(9)), 'source');
  const sourceZ = inputField('z', source.z, 'source', { label: 'Launch position' });
  const axesToggle = (label) => `<label class="toggle">${label}<input type="checkbox" data-action="elliptical"${source.elliptical ? ' checked' : ''}></label>`;
  if (!gaussian) {
    return inspectorHeading('source', 'Point source', 'Meridional fan · geometric optics') + `<div class="fields">
      <div class="field-grid">${definition}${wavelength}${sourceZ}${inputField('y', source.y, 'source')}
      ${inputField('halfAngleDeg', source.halfAngleDeg, 'source')}${inputField('rayCount', source.rayCount, 'source')}</div>
      ${axesToggle('Trace X and Y planes')}
      <p class="help">Glass presets use the vacuum wavelength to calculate refractive index.</p></div>`;
  }
  const x = source.elliptical ? 'X ' : '';
  return inspectorHeading('wave', 'Gaussian source', 'Fundamental TEM₀₀ beam') + `<div class="fields">
    <div class="field-grid">${definition}${wavelength}${sourceZ}</div>
    <hr class="separator">
    ${axesToggle('Elliptical beam')}
    <div class="field-grid">
      ${inputField('waistX', Number((source.waistX * 1000).toPrecision(9)), 'source', { label: `${x}Waist radius` })}
      ${inputField('waistPositionX', source.waistPositionX, 'source', { label: `${x}Waist position` })}
      ${source.elliptical ? inputField('waistY', Number((source.waistY * 1000).toPrecision(9)), 'source') + inputField('waistPositionY', source.waistPositionY, 'source') : ''}
    </div>
    <p class="help">Waists use the 1/e² intensity radius and absolute z positions.</p></div>`;
}

function focalSummary(element) {
  if (!hasFocalLength(element)) return '';
  const label = (axis) => {
    const f = focalLength(state.system, element, axis);
    return f === Infinity ? '∞' : Number.isFinite(f) ? `${fmt(f, 2)} mm` : '—';
  };
  return state.system.source.elliptical
    ? `fₓ = ${label('X')} · fᵧ = ${label('Y')}` : `f = ${label('X')}`;
}

function ensureSecondAxis(element) {
  for (const key of axisFields) {
    if (Number.isFinite(element[key])) element[key + 'Y'] ??= element[key];
  }
}

function renderElement() {
  const element = state.system.elements.find((optic) => optic.id === state.selectedId);
  if (!element) return '<p class="help">Select an optic in the bench or element list to edit its prescription.</p>';
  const type = catalog[element.type];
  const dual = state.system.source.elliptical;
  const axes = dual ? ['X', 'Y'] : ['X'];
  const heading = inspectorHeading(type.icon, type.name, type.description);
  const position = inputField('z', element.z, 'element');
  const remove = `<div><button class="button" data-remove="${element.id}">${icon('trash', 14)} Delete element</button></div>`;
  if (!Object.hasOwn(element, 'diameter')) {
    return heading + `<div class="fields"><div class="field-grid">${position}
      ${Object.keys(type.defaults).map((key) => inputField(key, element[key], 'element')).join('')}</div>
      <p class="help">The downstream index persists until the next index change.</p>${remove}</div>`;
  }

  const focalFields = hasFocalLength(element) ? axes.map((axis) => inputField('efl' + axis, fieldValue(focalLength(state.system, element, axis)), 'element', {
    label: dual ? `${axis} effective focal length` : 'Effective focal length',
    unit: 'mm',
    extra: focalLength(state.system, element, axis) === Infinity ? 'placeholder="∞"' : '',
  })).join('') : '';
  const axisInput = (key) => axes.map((axis) => {
    const name = key + (axis === 'Y' ? 'Y' : '');
    const [label, unit] = fieldSpec[key];
    return inputField(name, fieldValue(element[name] ?? element[key]), 'element', { label: dual ? `${axis} ${label.toLowerCase()}` : label, unit });
  }).join('');
  const isGlass = refractiveTypes.includes(element.type);
  const material = element.material ?? 'custom';
  const glassFields = isGlass ? dropdown('Material', 'optic-material', Object.entries(materials).map(([key, info]) => [key, info.label]), material)
    + inputField('n', fieldValue(materialIndex(element, state.system.source.wavelengthNm)), 'element',
      { extra: material === 'custom' ? '' : 'readonly' })
    + inputField('thickness', element.thickness, 'element') : '';
  const shapeFields = Object.keys(type.defaults)
    .filter((key) => ['r1', 'r2', 'k1', 'k2', 'a4', 'a6'].includes(key) && element.type !== 'window')
    .map(axisInput).join('');
  const hold = isGlass && hasFocalLength(element) ? dropdown('When setting focal length', 'radius-hold', [
    ['shape', 'Preserve curvature ratio'], ['front', 'Hold front radius'], ['rear', 'Hold rear radius'],
  ], element.radiusHold ?? 'shape') : '';
  return heading + `<div class="fields">
    <div class="field-grid">${focalFields}${position}</div>
    <details class="optic-more" data-optic-more="${element.id}"${state.expandedOptics.has(element.id) ? ' open' : ''}>
      <summary>More</summary>
      <div class="fields">
        <div class="field-grid">${glassFields}${axisInput('diameter')}${shapeFields}</div>
        ${hold}
        ${shapeFields ? '<p class="help">Radius 0 is planar. Positive radii have their centers toward +z.</p>' : ''}
      </div>
    </details>
    ${remove}</div>`;
}

function fieldValue(value) {
  return Number.isFinite(value) ? Number(value.toPrecision(10)) : '';
}

function syncElementFields(element) {
  for (const input of $('inspector-content').querySelectorAll('[data-element]')) {
    const key = input.dataset.element;
    const value = key.startsWith('efl') ? focalLength(state.system, element, key.at(-1))
      : key === 'n' ? materialIndex(element, state.system.source.wavelengthNm)
      : element[key] ?? element[key.replace(/Y$/, '')];
    input.value = fieldValue(value);
    if (key.startsWith('efl')) input.placeholder = value === Infinity ? '∞' : '';
    if (key === 'n') input.readOnly = (element.material ?? 'custom') !== 'custom';
  }
}

function renderMedium() {
  $('medium-content').innerHTML = `<div class="fields">
    <div class="field-grid">
      ${inputField('mediumN', state.system.mediumN, 'medium')}
      ${inputField('endZ', state.system.endZ, 'medium')}
    </div>
    <p class="help">Add an index boundary or gradient to model changes along the bench.</p>
    <div><button class="button" data-action="media-catalog">${icon('plus', 14)} Add index change</button></div>
  </div>`;
}

function fitOptions() {
  const sources = state.mode === 'gaussian'
    ? [['z', 'Launch position'], ['waistX', 'Waist X radius'], ['waistPositionX', 'Waist X position'],
      ...(state.system.source.elliptical ? [['waistY', 'Waist Y radius'], ['waistPositionY', 'Waist Y position']] : [])]
    : [['z', 'Launch position'], ['y', 'Source height'], ['halfAngleDeg', 'Launch half-angle']];
  return [
    ...sources.map(([field, label]) => ({ id: 'source', field, label: `Source · ${label}` })),
    ...[...state.system.elements].sort((a, b) => a.z - b.z).map((optic) => ({
      id: optic.id, field: 'z', label: `${catalog[optic.type].name} · ${fmt(optic.z, 1)} mm`,
    })),
  ];
}

function defaultBounds({ id, field }) {
  const owner = id === 'source' ? state.system.source : state.system.elements.find((optic) => optic.id === id);
  const value = owner[field];
  if (field === 'waistX' || field === 'waistY') return { min: value * 250, max: value * 4000 };
  if (field === 'halfAngleDeg') return { min: Math.max(0.001, value - 5), max: Math.min(89, value + 5) };
  if (field === 'y') return { min: value - 5, max: value + 5 };
  return { min: Math.round(value - 60), max: Math.round(value + 60) };
}

function addVariable(preferElement = false) {
  const options = fitOptions().filter((option) => !state.variables.some((variable) => variable.id === option.id && variable.field === option.field));
  const option = (preferElement ? options.findLast(({ id }) => id === state.selectedId) ?? options.findLast(({ id }) => id !== 'source') : null) ?? options[0];
  if (option) state.variables.push({ id: option.id, field: option.field, ...defaultBounds(option) });
}

function targetFields() {
  if (state.mode === 'ray') {
    return state.system.source.elliptical
      ? [['focusZ', 'X focus position', 'mm'], ['na', 'X numerical aperture', ''],
        ['focusZY', 'Y focus position', 'mm'], ['naY', 'Y numerical aperture', '']]
      : [['focusZ', 'Focus position', 'mm'], ['na', 'Numerical aperture', '']];
  }
  const elliptical = state.system.source.elliptical;
  return [
    ['waistX', elliptical ? 'X waist radius' : 'Waist radius', 'µm'],
    ['positionX', elliptical ? 'X waist position' : 'Waist position', 'mm'],
    ...(elliptical ? [['waistY', 'Y waist radius', 'µm'], ['positionY', 'Y waist position', 'mm']] : []),
  ];
}

function renderFit() {
  const options = fitOptions();
  const adjustments = state.variables.map((variable, index) => {
    const unit = fieldSpec[variable.field]?.[1] ?? '';
    return `<div class="fit-variable">
      <div class="fit-variable-top">${dropdown('Adjust', `fit-owner-${index}`, options.map(({ id, field, label }) => [`${id}:${field}`, label]), `${variable.id}:${variable.field}`)}
      <button class="icon-button" aria-label="Remove adjustment" data-remove-variable="${index}">${icon('close', 14)}</button></div>
      <div class="field-grid">${inputField('min', variable.min, 'bound', { label: 'Minimum', unit, extra: `data-index="${index}"` })}
      ${inputField('max', variable.max, 'bound', { label: 'Maximum', unit, extra: `data-index="${index}"` })}</div>
    </div>`;
  }).join('');
  return inspectorHeading('target', 'Fit to targets', 'Bounded position and source optimization') + `<div class="fields">
    <div class="field-grid">${targetFields().map(([key, label, unit]) => inputField(key, state.targets[key], 'target',
      { label, unit, extra: 'placeholder="Optional"' })).join('')}</div>
    <p class="help">Enter one or more targets and choose which parameters may move.</p>
    ${adjustments}
    <div class="fit-actions">
      <button class="button" data-action="add-variable"${state.variables.length >= Math.min(options.length, 6) ? ' disabled' : ''}>${icon('plus', 14)} Add adjustment</button>
      <button class="button primary" data-action="run-fit"${state.fitWorker ? ' disabled' : ''}>${icon('target', 14)} ${state.fitWorker ? 'Fitting…' : 'Run fit'}</button>
    </div>
    ${state.fitMessage ? `<div class="fit-status" role="status">${state.fitMessage}</div>` : ''}
    ${state.candidate ? '<div><button class="button" data-action="apply-fit">Apply best fit</button></div>' : ''}
  </div>`;
}

function renderInspector() {
  for (const tab of ['source', 'element', 'fit']) $('tab-' + tab).setAttribute('aria-pressed', tab === state.tab);
  const render = { source: renderSource, element: renderElement, fit: renderFit };
  $('inspector-content').innerHTML = render[state.tab]();
}

function refresh() {
  updateModeHeader();
  renderInspector();
  renderMedium();
  renderOpticList();
  redraw();
}

const catalogDialog = $('optic-catalog');

function openCatalog(mediaOnly = false) {
  const entries = Object.entries(catalog).filter(([type]) => !mediaOnly || ['boundary', 'gradient'].includes(type));
  $('catalog-items').innerHTML = entries.map(([type, entry]) => `<button class="catalog-choice" data-add="${type}">
    ${opticIcon(type)}<span><strong>${entry.name}</strong><small>${entry.description}</small></span></button>`).join('');
  catalogDialog.showModal();
}

function addOptic(type) {
  const entry = catalog[type];
  if (!entry || state.system.elements.length >= 200) {
    showToast('A bench can hold up to 200 optical elements.');
    return;
  }
  const { elements, source, endZ } = state.system;
  const last = elements.reduce((edge, optic) => Math.max(edge, optic.z + (optic.thickness ?? optic.gradientLength ?? 0)), source.z);
  const z = last + Math.max(5, Math.min(45, (endZ - source.z) / 8));
  if (z + (entry.defaults.thickness ?? entry.defaults.gradientLength ?? 0) >= endZ) {
    state.system.endZ = z + (entry.defaults.thickness ?? entry.defaults.gradientLength ?? 0) + 60;
  }
  const id = 'optic-' + (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const element = { type, z, id, ...entry.defaults };
  if (refractiveTypes.includes(type)) {
    const material = type === 'window' ? 'uvfs' : 'nbk7';
    if (materialIndex({ material }, source.wavelengthNm) !== null) element.material = material;
  }
  if (source.elliptical) ensureSecondAxis(element);
  elements.push(element);
  state.selectedId = id;
  state.tab = 'element';
  clearFit();
  catalogDialog.close();
  refresh();
  bench.reset();
}

function invalid(field, message) {
  field.setAttribute('aria-invalid', 'true');
  showToast(message);
}

function editPrescription(field, group) {
  let key = field.dataset[group];
  let value = field.valueAsNumber;
  const owner = group === 'medium' ? state.system : group === 'source' ? state.system.source
    : state.system.elements.find((optic) => optic.id === state.selectedId);
  if (!owner) return;
  if (key === 'frequency') {
    key = 'wavelengthNm';
    value = lightSpeed / value;
  }
  if (key === 'waistX' || key === 'waistY') value *= 1e-3;
  if (!numericField(key, value)) {
    invalid(field, 'Enter a finite value within the permitted range.');
    return;
  }
  if ((key === 'endZ' && value <= state.system.source.z) ||
    (group === 'source' && key === 'z' && value >= state.system.endZ)) {
    invalid(field, 'The launch position must be before the plot end.');
    return;
  }
  if (key.startsWith('efl')) {
    const axis = key.at(-1);
    const prescription = radiiForFocus(state.system, owner, axis, value);
    if (!prescription) return invalid(field, 'This focal length cannot be reached with the current material and surface constraints.');
    for (const [radius, setting] of Object.entries(prescription)) owner[radius + (axis === 'Y' ? 'Y' : '')] = setting;
  } else owner[key] = value;
  field.removeAttribute('aria-invalid');
  clearFit();
  if (state.tab === 'fit') renderInspector();
  if (group === 'element') syncElementFields(owner);
  if (group === 'element' || key === 'wavelengthNm' || key === 'mediumN') renderOpticList();
  if (group === 'medium' && state.tab === 'element') {
    const selected = state.system.elements.find((optic) => optic.id === state.selectedId);
    if (selected) syncElementFields(selected);
  }
  redraw();
  if (key === 'endZ') bench.reset();
}

function convertFitUnit(key, value) {
  return ['waistX', 'waistY'].includes(key) ? value * 1e-3 : value;
}

function dismissFitResult() {
  const wasFitting = state.fitWorker !== null;
  clearFit();
  if (wasFitting) {
    const run = $('inspector-content').querySelector('[data-action="run-fit"]');
    run.disabled = false;
    run.innerHTML = `${icon('target', 14)} Run fit`;
  }
  $('inspector-content').querySelector('.fit-status')?.remove();
  $('inspector-content').querySelector('[data-action="apply-fit"]')?.parentElement.remove();
}

function fitFailure(message) {
  state.fitMessage = safe(message);
  renderInspector();
}

function runFit() {
  const targets = {};
  const labels = targetFields();
  for (const [key] of labels) {
    if (state.targets[key] === '') continue;
    const value = convertFitUnit(key, Number(state.targets[key]));
    if (!Number.isFinite(value) || (key.startsWith('waist') && value <= 0) || (key.startsWith('na') && value <= 0)) {
      return fitFailure('Waist radius and NA targets must be positive.');
    }
    targets[key] = value;
  }
  if (!Object.keys(targets).length) return fitFailure('Enter at least one target.');
  const variables = state.variables.map(({ id, field, min, max }) => ({
    id, field,
    min: min === '' ? NaN : convertFitUnit(field, Number(min)),
    max: max === '' ? NaN : convertFitUnit(field, Number(max)),
  }));
  if (!variables.length || variables.some(({ id, field, min, max }) => !numericField(field, min)
    || !numericField(field, max) || min >= max || (id === 'source' && field === 'z' && max >= state.system.endZ))) {
    return fitFailure('Each adjustment needs valid minimum and maximum bounds. The source must stay before the plot end.');
  }
  if (new Set(variables.map(({ id, field }) => `${id}:${field}`)).size !== variables.length) {
    return fitFailure('Choose a different parameter for each adjustment.');
  }
  clearFit();
  const worker = new Worker(new URL('./fit-worker.mjs', import.meta.url), { type: 'module' });
  state.fitWorker = worker;
  const finish = (fit, error) => {
    if (state.fitWorker !== worker) return;
    clearFit();
    if (error) state.fitMessage = 'Fitting failed for this prescription.';
    else if (!Number.isFinite(fit.score)) state.fitMessage = 'No valid result was found within these bounds.';
    else {
      state.candidate = fit.model;
      const achieved = labels.filter(([key]) => Object.hasOwn(targets, key)).map(([key, label, unit]) => {
        const value = fit.output[key] * (key.startsWith('waist') ? 1000 : 1);
        return `${label} ${fmt(value, 5)} ${unit}`;
      });
      state.fitMessage = `Relative residual ${fmt(100 * fit.score, 4)}% · ${fit.iterations} evaluations<br>${achieved.join(' · ')}`;
    }
    if (state.tab === 'fit') renderInspector();
  };
  worker.onmessage = ({ data }) => finish(data.fit, data.error);
  worker.onerror = () => finish(null, true);
  worker.postMessage({ system: state.system, options: { mode: state.mode, targets, variables } });
  renderInspector();
}

function exportProject() {
  const project = { format: 'optics-workbench', version: 1, system: state.system };
  const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'optics-project.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Project exported.');
}

$('project-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 2_000_000) throw new Error('Choose a project under 2 MB.');
    state.system = readProject(JSON.parse(await file.text()));
    if (state.system.source.elliptical) state.system.elements.forEach(ensureSecondAxis);
    state.expandedOptics.clear();
    state.selectedId = null;
    state.tab = 'source';
    state.variables = [];
    clearFit();
    refresh();
    bench.reset();
    showToast('Project opened.');
  } catch (error) {
    showToast(error.message || 'This project could not be opened.');
  }
});

document.addEventListener('change', ({ target }) => {
  const data = target.dataset;
  if (data.source || data.element || data.medium) {
    const group = data.source ? 'source' : data.element ? 'element' : 'medium';
    editPrescription(target, group);
  } else if (data.action === 'spectrum') {
    state.spectrum = target.value;
    renderInspector();
  } else if (data.action === 'elliptical') {
    state.system.source.elliptical = target.checked;
    if (target.checked) state.system.elements.forEach(ensureSecondAxis);
    renderOpticList();
    state.variables = [];
    clearFit();
    updateModeHeader();
    renderInspector();
    redraw();
  } else if (data.action === 'optic-material' || data.action === 'radius-hold') {
    const element = state.system.elements.find((optic) => optic.id === state.selectedId);
    if (!element) return;
    if (data.action === 'optic-material') {
      if (target.value === 'custom') element.n = materialIndex(element, state.system.source.wavelengthNm) ?? element.n;
      element.material = target.value;
      syncElementFields(element);
      clearFit();
      renderOpticList();
      redraw();
    } else element.radiusHold = target.value;
  } else if (data.action?.startsWith('fit-owner-')) {
    const index = Number(data.action.split('-').at(-1));
    const [id, field] = target.value.split(':');
    state.variables[index] = { id, field, ...defaultBounds({ id, field }) };
    clearFit();
    renderInspector();
  }
});

$('inspector-content').addEventListener('toggle', ({ target }) => {
  const id = target.dataset?.opticMore;
  if (!id) return;
  if (target.open) state.expandedOptics.add(id);
  else state.expandedOptics.delete(id);
}, true);

document.addEventListener('input', ({ target }) => {
  const { target: key, bound, index } = target.dataset;
  if (key) {
    state.targets[key] = target.validity.badInput ? 'invalid' : target.value;
    dismissFitResult();
  } else if (bound) {
    state.variables[Number(index)][bound] = target.validity.badInput ? '' : target.value;
    dismissFitResult();
  }
});

$('optic-list').addEventListener('click', (event) => {
  const clicked = event.target.closest('button');
  if (clicked?.dataset.select) selectOptic(clicked.dataset.select);
  if (clicked?.dataset.remove) removeOptic(clicked.dataset.remove);
});

$('inspector-content').addEventListener('click', (event) => {
  const clicked = event.target.closest('button');
  if (!clicked) return;
  if (clicked.dataset.remove) removeOptic(clicked.dataset.remove);
  if (clicked.dataset.removeVariable !== undefined) {
    state.variables.splice(Number(clicked.dataset.removeVariable), 1);
    clearFit();
    renderInspector();
  }
  if (clicked.dataset.action === 'add-variable') {
    addVariable();
    clearFit();
    renderInspector();
  }
  if (clicked.dataset.action === 'run-fit') runFit();
  if (clicked.dataset.action === 'apply-fit' && state.candidate) {
    state.system = state.candidate;
    clearFit();
    refresh();
    bench.reset();
    showToast('Fitted prescription applied.');
  }
});

$('medium-content').addEventListener('click', (event) => {
  if (event.target.closest('[data-action="media-catalog"]')) openCatalog(true);
});

$('catalog-items').addEventListener('click', (event) => {
  const button = event.target.closest('[data-add]');
  if (button) addOptic(button.dataset.add);
});

for (const tab of ['source', 'element', 'fit']) $('tab-' + tab).onclick = () => setTab(tab);
$('mode-gaussian').onclick = () => setMode('gaussian');
$('mode-ray').onclick = () => setMode('ray');
$('open-project').onclick = () => $('project-file').click();
$('save-project').onclick = exportProject;
$('zoom-out').onclick = () => bench.zoom(0.8);
$('zoom-in').onclick = () => bench.zoom(1.25);
$('zoom-reset').onclick = () => bench.reset();
$('add-optic').onclick = () => openCatalog();
$('close-catalog').onclick = () => catalogDialog.close();
catalogDialog.addEventListener('click', ({ target }) => { if (target === catalogDialog) catalogDialog.close(); });

refresh();
