import { createCavityView } from './cavity-view.mjs';
import { createBench } from './bench.mjs';
import { createCollectionView } from './collection-view.mjs';
import { DEFAULT_WAIST_AREA_OVERLAP, FIT_POSITION_TOLERANCE_MM, collectionDetector, fitSystem, simulateGaussian, traceCollection3D } from './physics.mjs';
import { catalog, defaultProject, lightSpeed, numericField, readProject, rearReflectorPosition } from './project.mjs';
import { axisFields, flipLens, focalLength, hasFocalLength, isBehindSource, materialIndex, materials, mirrorModel, radiiForFocus, refractiveTypes } from './prescription.mjs';
import { axialProfile, DEFAULT_INDEX_EXPRESSION, isMediumChange, regionColor, validRegionColor } from './medium.mjs';
import { icon } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const cavity = createCavityView($('cavity-design'));
const inspectorTabs = ['source', 'element', 'fit', 'environment', 'display', 'detector'];
const state = {
  system: defaultProject(),
  mode: 'gaussian',
  view: 'bench',
  tab: 'source',
  selectedId: null,
  spectrum: 'wavelength',
  targets: { waistX: '', waistY: '', positionX: '', positionY: '',
    overlap: String(100 * DEFAULT_WAIST_AREA_OVERLAP) },
  variables: [],
  fitMessage: null,
  fitRun: null,
  expandedOptics: new Set(),
  result: null,
  compareLensId: null,
};
const availableInMode = (type) => state.mode === 'ray' || !catalog[type].rayOnly;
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
  ['mode-gaussian', 'wave', 'Gaussian beam'], ['mode-ray', 'rays', 'Ray tracing'], ['mode-cavity', 'target', 'Cavity design'],
  ['zoom-out', 'minus'], ['zoom-in', 'plus'], ['zoom-reset', 'frame', 'Reset view'],
  ['tab-source', 'source', 'Source'], ['tab-element', 'lens', 'Element'], ['tab-fit', 'target', 'Fit'],
  ['tab-environment', 'globe', 'Environment'], ['tab-display', 'sliders', 'Display'],
  ['tab-detector', 'target', 'Detector'],
  ['add-optic', 'plus', 'Add optic'], ['close-catalog', 'close'],
];

for (const args of staticButtons) setButton(...args);
for (const [id, glyph] of [
  ['results-icon', 'target'], ['optics-icon', 'layers'], ['inspector-icon', 'sliders'],
  ['catalog-icon', 'layers'],
]) $(id).innerHTML = icon(glyph, 17);

$('chart-hint').innerHTML = `${icon('move', 13)} Drag optics or pan · Scroll to zoom`;

const bench = createBench($('bench'), {
  onSelect: selectOptic,
  onSelectDetector() {
    setTab('detector');
    $('inspector-content').querySelector('[data-source="detectorZ"]').focus();
  },
  onMoveDetector(z) {
    const { source } = state.system;
    const position = Math.max(Number(z.toFixed(2)), Number((source.z + .01).toFixed(2)));
    if (!Number.isFinite(position) || position <= source.z || position === collectionDetector(state.system).z) return;
    source.detectorZ = position;
    state.system.endZ = Math.max(state.system.endZ, position);
    clearFit();
    if (state.tab !== 'detector') {
      setTab('detector');
    } else {
      const field = $('inspector-content').querySelector('[data-source="detectorZ"]');
      field.value = position;
      field.removeAttribute('aria-invalid');
      redraw();
    }
  },
  onMove(id, z) {
    const element = state.system.elements.find((optic) => optic.id === id);
    if (!element || !Number.isFinite(z)) return;
    let position = Number(z.toFixed(2));
    if (element.type === 'reflectingMirror' && !isBehindSource(position, state.system.source.z)) {
      position = Number((state.system.source.z - 0.01).toFixed(2));
      if (!isBehindSource(position, state.system.source.z)) return;
    }
    if (position === element.z) return;
    element.z = position;
    clearFit();
    redraw();
    renderOpticList();
    const field = $('inspector-content').querySelector('[data-element="z"], [data-region="z"]');
    if (state.selectedId === id && field && field !== document.activeElement) field.value = element.z;
  },
  onMoveEnd(id) {
    if (id === state.selectedId && ['element', 'environment'].includes(state.tab)) renderInspector();
  },
});

const collectionView = createCollectionView($('collection-3d'));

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
    const rayleigh = out.rayleighX;
    const angle = rayleigh > 0 ? 1000 * waist / rayleigh : null;
    metrics = [
      metric(elliptical ? 'X waist radius' : 'Waist radius', Number.isFinite(waist) ? waist * 1000 : null, 'µm'),
      metric(elliptical ? 'X waist position' : 'Waist position', out.positionX, 'mm', 3, out.virtualX ? ' · virtual' : ''),
      ...(elliptical ? [
        metric('Y waist radius', Number.isFinite(out.waistY) ? out.waistY * 1000 : null, 'µm'),
        metric('Y waist position', out.positionY, 'mm', 3, out.virtualY ? ' · virtual' : ''),
        metric('X Rayleigh range', rayleigh, 'mm'),
        metric('Y Rayleigh range', out.rayleighY, 'mm'),
      ] : [
        metric('Rayleigh range', rayleigh, 'mm'),
        metric('Half divergence', angle, 'mrad'),
      ]),
    ];
    $('results-context').textContent = Number.isFinite(out.n) ? `Output medium n = ${fmt(out.n, 6)}` : '';
  } else {
    metrics = [
      metric('Collection efficiency', Number.isFinite(out.collectionEfficiency) ? out.collectionEfficiency * 100 : null, '%', 4),
      metric('Forward contribution', Number.isFinite(out.frontEfficiency) ? out.frontEfficiency * 100 : null, '%', 4),
      metric('Rear contribution', Number.isFinite(out.rearEfficiency) ? out.rearEfficiency * 100 : null, '%', 4),
      metric('Collected solid angle', Number.isFinite(out.collectionEfficiency) ? out.collectionEfficiency * 4 * Math.PI : null, 'sr', 5),
    ];
    const detector = result.detector;
    $('results-context').textContent = detector ? `Detector Ø ${fmt(detector.diameter)} mm at z = ${fmt(detector.z)} mm` : '';
    $('na-results').innerHTML = [
      metric('Best focus position', out.focusZ, 'mm', 3, out.virtual ? ' · virtual' : ''),
      metric('Focus cone NA', out.focusConeNA, '', 5),
      metric('Image-side NA (chief ray)', out.na, '', 5),
      metric('RMS spot radius', Number.isFinite(out.rms) ? out.rms * 1000 : null, 'µm'),
    ].join('');
  }
  $('na-details').hidden = gaussian;
  $('results').innerHTML = metrics.join('');
  const warnings = result.warnings ?? [];
  $('warnings').hidden = !warnings.length;
  $('warnings').innerHTML = warnings.map((warning) => `<li>${safe(warning)}</li>`).join('');
}

function redraw() {
  $('vacuum-wavelength').textContent = `Vacuum λ = ${fmt(state.system.source.wavelengthNm, 5)} nm`;
  let result;
  try {
    result = state.mode === 'gaussian' ? simulateGaussian(state.system) : traceCollection3D(state.system);
  } catch (error) {
    console.error(error);
    result = { samples: [], rays: [], output: {}, warnings: ['This optical prescription could not be calculated. Check the source, media, and element geometry.'] };
  }
  state.result = result;
  renderResults(result);
  renderAberrations();
  updateBenchPlot();
  collectionView.update({ system: state.system, result });
}

function updateBenchPlot() {
  const movable = state.tab === 'fit' ? state.variables.filter(({ id }) => id !== 'source') : [];
  const movableIds = new Set(movable.map(({ id }) => id));
  const travelRanges = state.mode === 'ray' ? movable.map(({ id, field, min, max }) => ({ id,
    min: fitBound(field, min), max: fitBound(field, max),
  })).filter(({ min, max }) => Number.isFinite(min) && Number.isFinite(max) && min < max) : [];
  const viewSystem = state.mode === 'ray' ? { ...state.system, source: { ...state.system.source, elliptical: false } } : state.system;
  bench.update({ system: viewSystem, result: state.result, mode: state.mode, selectedId: state.selectedId, movableIds, travelRanges });
  renderBenchLegend(movableIds.size > 0, travelRanges.length > 0);
}

function canFlip(element) {
  return !!element && refractiveTypes.includes(element.type) && element.type !== 'window';
}

function aberrationPlot(series, axis) {
  const values = series.flatMap(({ fan }) => fan);
  if (!values.length) return '<p class="help">A finite focus is needed to plot the ray fan.</p>';
  const extent = Math.max(.001, ...values.map(({ transverse }) => Math.abs(1000 * transverse)));
  const x = (pupil) => 326 + 255 * Math.max(-1, Math.min(1, pupil));
  const y = (error) => 92 - 67 * error * 1000 / extent;
  const dots = series.map(({ fan, style }) => fan.map(({ pupil, transverse }) =>
    `<circle class="${style}" cx="${x(pupil).toFixed(2)}" cy="${y(transverse).toFixed(2)}" r="3"><title>Pupil ${fmt(pupil, 4)} · ${fmt(1000 * transverse, 5)} µm</title></circle>`).join('')).join('');
  return `<svg class="aberration-chart" viewBox="0 0 612 207" role="img" aria-label="${axis} transverse ray fan at best focus">
    <path d="M71 25H581V159H71Z M71 92H581 M326 25V159" fill="none" class="aberration-grid"/>
    <text x="64" y="29" text-anchor="end">${fmt(extent, 3)}</text><text x="64" y="96" text-anchor="end">0</text>
    <text x="64" y="163" text-anchor="end">−${fmt(extent, 3)}</text>
    <text x="71" y="177" text-anchor="middle">−1</text><text x="326" y="177" text-anchor="middle">0</text><text x="581" y="177" text-anchor="middle">1</text>
    <text x="326" y="197" text-anchor="middle">Normalized pupil height</text>
    <text transform="translate(13 92) rotate(-90)" text-anchor="middle">Transverse error (µm)</text>
    ${dots}</svg>`;
}

function renderAberrations() {
  const panel = $('aberration-panel');
  panel.hidden = state.mode !== 'ray';
  if (panel.hidden || !panel.open) return;
  const result = state.result;
  const lens = state.system.elements.find(({ id }) => id === state.selectedId);
  const eligible = canFlip(lens);
  const compare = eligible && state.compareLensId === lens.id;
  const alternate = compare ? traceCollection3D({ ...state.system,
    elements: state.system.elements.map((element) => element === lens ? flipLens(element) : element),
  }) : null;
  const flipped = alternate;
  const row = (label, fan, output, style) => {
    const peak = fan.length ? Math.max(...fan.map(({ transverse }) => Math.abs(transverse))) : null;
    const length = (value) => Number.isFinite(value) ? `${fmt(value * 1000, 5)} µm` : '—';
    return `<tr><th scope="row"><i class="aberration-dot ${style}"></i>${label}</th><td>${length(fan.length ? output?.rms : null)}</td><td>${length(peak)}</td>
      <td>${fan.length && Number.isFinite(output?.focusZ) ? `${fmt(output.focusZ, 5)} mm` : '—'}</td></tr>`;
  };
  $('aberration-content').innerHTML = `<div class="fields">
    <p class="help">Transverse error is measured from the spot centroid at each orientation’s best RMS focus. Pupil height is measured at the last optic and divided by its clear radius.</p>
    ${eligible ? `<div><button class="button" data-action="compare-flipped" aria-pressed="${compare}">${compare ? 'Hide flipped comparison' : `Compare flipped ${safe(catalog[lens.type].name.toLowerCase())}`}</button></div>`
      : '<p class="help">Select a lens to compare its two orientations.</p>'}
    <section class="aberration-axis" aria-label="Meridional section">
      ${aberrationPlot([{ fan: result?.fan ?? [], style: 'fan-current' }, { fan: flipped?.fan ?? [], style: 'fan-flipped' }], 'Meridional')}
      <table class="aberration-table"><thead><tr><th>Orientation</th><th>RMS radius</th><th>Peak error</th><th>Focus z</th></tr></thead>
      <tbody>${row('Current', result?.fan ?? [], result?.output, 'fan-current')}
      ${compare ? row('Flipped', flipped?.fan ?? [], flipped?.output, 'fan-flipped') : ''}</tbody></table>
    </section></div>`;
}

function updateModeHeader() {
  const gaussian = state.mode === 'gaussian';
  $('mode-gaussian').setAttribute('aria-pressed', gaussian);
  $('mode-ray').setAttribute('aria-pressed', !gaussian);
  $('chart-title').textContent = gaussian ? 'Beam propagation' : 'Geometric ray trace';
  $('chart-icon').innerHTML = icon(gaussian ? 'wave' : 'rays', 17);
  $('results-title').textContent = gaussian ? 'Beam output' : 'Collection analysis';
  $('tab-fit').querySelector('span').textContent = gaussian ? 'Fit' : 'Optimization';
  $('tab-detector').hidden = gaussian;
  $('tab-detector').parentElement.classList.toggle('has-detector', !gaussian);
  setView(gaussian ? 'bench' : state.view);
  $('footer-model').textContent = gaussian ? 'Paraxial Gaussian model' : '3D axisymmetric ray tracing';
}

function setView(view) {
  const ray = state.mode === 'ray';
  const show3D = ray && view === '3d';
  state.view = show3D ? '3d' : 'bench';
  $('chart-views').hidden = !ray;
  $('view-bench').setAttribute('aria-pressed', !show3D);
  $('view-3d').setAttribute('aria-pressed', show3D);
  $('bench').hidden = show3D;
  $('collection-3d').hidden = !show3D;
  $('chart-hint').innerHTML = show3D
    ? `${icon('move', 13)} Drag to orbit · Shift-drag to pan · Scroll to zoom`
    : `${icon('move', 13)} ${ray ? 'Drag optics or detector' : 'Drag optics'} · Scroll to zoom`;
  if (show3D) collectionView.draw();
}

function renderBenchLegend(hasMovableOptics, hasTravelRanges) {
  const gaussian = state.mode === 'gaussian';
  const dual = gaussian && state.system.source.elliptical;
  const first = gaussian ? (dual ? 'X envelope' : 'Beam envelope') : (dual ? 'X rays' : 'Traced rays');
  const legend = [['', first]];
  if (dual) legend.push([gaussian ? 'axis-y' : 'axis-y-ray', gaussian ? 'Y envelope' : 'Y rays']);
  if (state.system.display.waist) legend.push(['violet', gaussian ? 'Waist' : 'Best focus']);
  legend.push(['optic', 'Optical element']);
  if (!gaussian && state.result?.detector) legend.push(['detector', 'Detector']);
  if (!gaussian && state.result?.rays?.some((ray) => !ray.collected)) legend.push(['uncollected', 'Uncollected']);
  if (!gaussian && (state.result?.output?.blockedByStops || state.result?.outputY?.blockedByStops)) legend.push(['stop-blocked', 'Blocked by stop']);
  if (state.system.elements.some(({ type }) => mirrorModel(type, state.mode) === 'steering')) legend.push(['mirror', 'Steering mirror']);
  if (!gaussian && state.system.elements.some(({ type }) => mirrorModel(type, state.mode) === 'reflecting')) legend.push(['reflecting', 'Reflecting mirror']);
  if (state.system.display.regions && state.result?.regions?.some(({ id }) =>
    (state.system.elements.find((element) => element.id === id)?.opacity ?? state.system.mediumOpacity) > 0)) legend.push(['medium', 'Index region']);
  if (hasMovableOptics) legend.push(['movable', gaussian ? 'Movable in fit' : 'Movable optic']);
  if (hasTravelRanges) legend.push(['travel', 'Travel range']);
  $('legend').innerHTML = legend.map(([style, label]) => `<span class="legend-item"><i class="legend-line ${style}"></i>${label}</span>`).join('');
}

function setMode(mode) {
  const isCavity = mode === 'cavity';
  const wasCavity = !$('cavity-design').hidden;
  $('cavity-design').hidden = !isCavity;
  $('single-pass').hidden = isCavity;
  $('mode-cavity').setAttribute('aria-pressed', isCavity);
  if (isCavity) {
    clearFit();
    $('mode-gaussian').setAttribute('aria-pressed', false);
    $('mode-ray').setAttribute('aria-pressed', false);
    $('footer-model').textContent = 'Two-axis paraxial resonator';
    cavity.render();
    return;
  }
  if (state.mode === mode && !wasCavity) return;
  state.mode = mode;
  state.variables = [];
  if (mode === 'gaussian' && state.tab === 'detector') state.tab = 'source';
  const selected = state.system.elements.find(({ id }) => id === state.selectedId);
  if (selected && !availableInMode(selected.type)) {
    state.selectedId = null;
    if (state.tab === 'element') state.tab = 'source';
  }
  clearFit();
  if (state.tab === 'fit') addVariable(true);
  updateModeHeader();
  renderOpticList();
  renderInspector();
  redraw();
  bench.reset();
}

function setTab(tab) {
  if (tab === 'detector') {
    if (state.mode !== 'ray') return;
    state.selectedId = null;
    renderOpticList();
  }
  if (tab === 'fit' && state.tab !== 'fit' && !state.variables.length) addVariable(true);
  state.tab = tab;
  renderInspector();
  redraw();
}

function selectOptic(id) {
  const element = state.system.elements.find((optic) => optic.id === id);
  if (!element || !availableInMode(element.type)) return;
  state.selectedId = id;
  setTab(isMediumChange(element.type) ? 'environment' : 'element');
  renderOpticList();
}

function clearFit() {
  const run = state.fitRun;
  state.fitRun = null;
  run?.cancel();
  state.fitMessage = null;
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
  const purple = isMediumChange(type) || mirrorModel(type) ? ' purple' : '';
  return `<span class="optic-symbol${purple}">${icon(entry.icon, 17)}</span>`;
}

function environmentChanges() {
  return state.system.elements.filter(({ type }) => isMediumChange(type)).sort((a, b) => a.z - b.z);
}

function renderOpticList() {
  const elements = state.system.elements.filter(({ type }) => !isMediumChange(type) && availableInMode(type)).sort((a, b) => a.z - b.z);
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
  a4Rear: ['Rear A₄', 'mm⁻³'],
  a6Rear: ['Rear A₆', 'mm⁻⁵'],
  nEnd: ['Downstream index', ''],
  gradientLength: ['Ramp length', 'mm'],
  incidenceDeg: ['Angle of incidence', '°'],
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
    return inspectorHeading('source', 'Point source', 'Isotropic emission') + `<div class="fields">
      <div class="field-grid">${definition}${wavelength}${sourceZ}${inputField('y', source.y, 'source')}
      ${inputField('rayCount', source.rayCount, 'source', { label: 'Ray resolution' })}</div>
      <p class="help">Ray tracing uses circular optics and the X prescription.</p></div>`;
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

function renderDetector() {
  const { source } = state.system;
  return inspectorHeading('target', 'Detector', 'Circular collecting area') + `<div class="fields">
    <div class="field-grid">
      ${inputField('detectorZ', source.detectorZ ?? '', 'source', { label: 'Detector position', unit: 'mm', extra: 'placeholder="Plot end"' })}
      ${inputField('detectorDiameter', source.detectorDiameter, 'source', { label: 'Clear diameter', unit: 'mm', extra: 'min="0.001"' })}
    </div>
    <p class="help">Set the axial position after the source and in a gap between optics. Leave it blank to follow the plot end.</p>
  </div>`;
}

function focalSummary(element) {
  if (element.type === 'reflectingMirror') return 'Front-facing collector';
  if (mirrorModel(element.type, state.mode) === 'reflecting') return `Reflecting surface · tilt ${fmt(element.incidenceDeg)}°`;
  if (!hasFocalLength(element)) return '';
  const label = (axis) => {
    const f = focalLength(state.system, element, axis);
    return f === Infinity ? '∞' : Number.isFinite(f) ? `${fmt(f, 2)} mm` : '—';
  };
  return state.mode === 'gaussian' && state.system.source.elliptical
    ? `fₓ = ${label('X')} · fᵧ = ${label('Y')}` : `f = ${label('X')}`;
}

function ensureSecondAxis(element) {
  if (mirrorModel(element.type) || element.type === 'apertureStop') return;
  for (const key of axisFields) {
    if (Number.isFinite(element[key])) element[key + 'Y'] ??= element[key];
  }
}

function renderElement() {
  const element = state.system.elements.find((optic) => optic.id === state.selectedId && !isMediumChange(optic.type) && availableInMode(optic.type));
  if (!element) return '<p class="help">Select an optic in the bench or element list to edit its prescription.</p>';
  const type = catalog[element.type];
  const dual = state.mode === 'gaussian' && state.system.source.elliptical;
  const axes = dual ? ['X', 'Y'] : ['X'];
  const heading = inspectorHeading(type.icon, type.name, type.description);
  const position = inputField('z', element.z, 'element');
  const remove = `<div><button class="button" data-remove="${element.id}">${icon('trash', 14)} Delete element</button></div>`;
  if (element.type === 'apertureStop') {
    return heading + `<div class="fields"><div class="field-grid">${position}${inputField('diameter', element.diameter, 'element')}</div>
      <p class="help">Rays outside the clear opening stop at this plane. Try a stop near an image or pupil plane to compare clipping and collection.</p>${remove}</div>`;
  }
  const mirror = mirrorModel(element.type, state.mode);
  if (mirror) {
    const reflecting = mirror === 'reflecting';
    const rearReflector = element.type === 'reflectingMirror';
    const focus = (axis) => {
      const length = focalLength(state.system, element, axis);
      return inputField('efl' + axis, fieldValue(length), 'element', {
        label: state.mode === 'ray' ? 'Equivalent focal length' : axis === 'X' ? 'Tangential focal length' : 'Sagittal focal length', unit: 'mm',
        extra: `${length === Infinity ? 'placeholder="∞"' : ''}${axis === 'Y' && !dual ? ' readonly' : ''}`,
      });
    };
    return inspectorHeading(type.icon, type.name, rearReflector ? type.description : reflecting ? 'Physical reflecting surface' : 'Forward thin-lens equivalent') + `<div class="fields"><div class="field-grid">${position}
      ${rearReflector ? '' : inputField('incidenceDeg', element.incidenceDeg, 'element', { label: reflecting ? 'Surface tilt' : 'Angle of incidence', extra: 'min="-89.9" max="89.9"' })}
      ${inputField('r1', element.r1, 'element', { label: 'Curvature radius', unit: 'mm' })}
      ${inputField('diameter', element.diameter, 'element')}${reflecting ? '' : focus('X') + (state.mode === 'gaussian' ? focus('Y') : '')}
      ${dual && element.r1Y != null ? inputField('r1Y', element.r1Y, 'element', { label: 'Sagittal curvature radius', unit: 'mm' }) : ''}
      ${dual && element.diameterY != null ? inputField('diameterY', element.diameterY, 'element', { label: 'Sagittal clear diameter', unit: 'mm' }) : ''}</div>
      <p class="help">${rearReflector ? 'Keep the mirror behind the source and use a positive curvature radius. The concave face returns rear-emitted rays toward +z.' : reflecting ? 'Tilt is measured from the bench axis to the surface normal. For a concave reflector, use a positive radius when illuminated from the right and a negative radius when illuminated from the left.' : 'The bench follows the unfolded path. A negative radius gives a concave mirror. X is tangential and Y is sagittal. Enable both axes in Source to see the astigmatism.'}</p>${remove}</div>`;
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
  const shapeKeys = Object.keys(type.defaults)
    .filter((key) => ['r1', 'r2', 'k1', 'k2', 'a4', 'a6'].includes(key) && element.type !== 'window');
  if (element.type === 'asphere') shapeKeys.push('a4Rear', 'a6Rear');
  const shapeFields = shapeKeys.map(axisInput).join('');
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
    ${state.mode === 'ray' && canFlip(element) ? '<div><button class="button" data-action="flip-lens">Flip lens front to back</button></div>' : ''}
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

function renderEnvironmentList(changes) {
  return changes.map((element, index) => {
    const color = regionColor(element, index);
    const type = catalog[element.type];
    const selected = state.selectedId === element.id;
    const description = element.type === 'boundary' ? `n = ${fmt(element.nEnd, 6)}` :
      element.indexProfile === 'custom' ? 'Custom n(z)' : `Linear to n = ${fmt(element.nEnd, 6)}`;
    return `<button class="optic-link environment-link${selected ? ' active' : ''}" data-select="${element.id}" aria-pressed="${selected}">
      <i class="medium-swatch" style="background:${color}"></i>
        <span><strong>${type.name}</strong><small>${description}</small></span><span class="optic-position">${fmt(element.z, 3)} mm</span>
    </button>`;
  }).join('');
}

function renderEnvironment() {
  const changes = environmentChanges();
  const selected = changes.findIndex(({ id }) => id === state.selectedId);
  const element = changes[selected];
  const gradient = element?.type === 'gradient';
  const custom = gradient && element.indexProfile === 'custom';
  const editor = element ? `<div class="fields environment-editor">
    <h4>${catalog[element.type].name}</h4>
    <div class="field-grid">${inputField('z', element.z, 'region')}
      ${inputField('color', regionColor(element, selected), 'region', { label: 'Region color', type: 'color' })}
      ${inputField('opacity', element.opacity == null ? '' : fmt(100 * element.opacity), 'region',
        { label: 'Region opacity', unit: '%', extra: 'min="0" max="100" placeholder="Default"' })}
      ${gradient ? inputField('gradientLength', element.gradientLength, 'region') : ''}
      ${custom ? '' : inputField('nEnd', element.nEnd, 'region')}
    </div>
    ${gradient ? dropdown('Refractive index control', 'index-profile', [['linear', 'Linear ramp'], ['custom', 'Advanced · custom function']], custom ? 'custom' : 'linear') : ''}
    ${custom ? `${inputField('indexExpression', element.indexExpression, 'region', { label: 'Refractive index n(z)', type: 'text', extra: 'maxlength="200" spellcheck="false" aria-describedby="index-help"' })}
      <p class="help" id="index-help">Use z in mm, u from 0 to 1 across the gradient, and n0 for the upstream index. Use +, −, *, /, ^, parentheses, sqrt, abs, sin, cos, tan, exp, log, pi and e.</p>` : ''}
    <div><button class="button" data-remove="${element.id}">${icon('trash', 14)} Delete index change</button></div>
  </div>` : '';
  return inspectorHeading('globe', 'Environment', 'Axial refractive index and region shading') + `<div class="fields">
    <div class="field-grid">
      ${inputField('mediumN', state.system.mediumN, 'medium')}
      ${inputField('endZ', state.system.endZ, 'medium')}
      ${inputField('mediumOpacity', Number((100 * state.system.mediumOpacity).toPrecision(8)), 'medium',
        { label: 'Default region opacity', unit: '%', extra: 'min="0" max="100"' })}
    </div>
    <div class="environment-list" id="environment-list">${renderEnvironmentList(changes)}</div>
    <div><button class="button" data-action="media-catalog">${icon('plus', 14)} Add index change</button></div>${editor}
  </div>`;
}

function renderDisplay() {
  const options = [['names', 'Element and boundary names'], ['focalLengths', 'Element focal lengths'],
    ['waist', state.mode === 'gaussian' ? 'Beam waist markers' : 'Ray focus markers'],
    ...(state.mode === 'gaussian' ? [['rayleigh', 'Rayleigh range labels']] : []), ['regions', 'Shaded index regions']];
  return inspectorHeading('sliders', 'Bench display', 'Choose what appears on the optical bench') + `<div class="fields">
    ${options.map(([key, label]) => `<label class="display-option"><input type="checkbox" data-display="${key}"${state.system.display[key] ? ' checked' : ''}>${label}</label>`).join('')}
  </div>`;
}

function fitOptions() {
  const gaussian = state.mode === 'gaussian';
  const sources = gaussian
    ? [['z', 'Launch position'], ['waistX', 'Waist X radius'], ['waistPositionX', 'Waist X position'],
      ...(state.system.source.elliptical ? [['waistY', 'Waist Y radius'], ['waistPositionY', 'Waist Y position']] : [])]
    : [];
  return [
    ...sources.map(([field, label]) => ({ id: 'source', field, label: `Source · ${label}` })),
    ...state.system.elements.filter(({ type }) => availableInMode(type) && (gaussian || !isMediumChange(type)))
      .sort((a, b) => a.z - b.z).map((optic) => {
        const medium = isMediumChange(optic.type);
        return { id: optic.id, field: 'z', medium,
          label: `${medium ? 'Environment · ' : ''}${optic.name || catalog[optic.type].name} · ${fmt(optic.z, 3)} mm` };
      }),
  ];
}

function defaultBounds({ id, field }) {
  const owner = id === 'source' ? state.system.source : state.system.elements.find((optic) => optic.id === id);
  const value = owner[field];
  if (field === 'waistX' || field === 'waistY') return { min: value * 250, max: value * 4000 };
  if (field === 'halfAngleDeg') return { min: Math.max(0.001, value - 5), max: Math.min(89, value + 5) };
  if (field === 'y') return { min: value - 5, max: value + 5 };
  if (owner.type === 'reflectingMirror') {
    const sourceZ = state.system.source.z;
    const gap = Math.min(0.01, (sourceZ - value) / 2);
    return { min: Math.round(value - 60), max: Math.min(Math.round(value + 60), sourceZ - gap) };
  }
  return { min: Math.round(value - 60), max: Math.round(value + 60) };
}

function addVariable(preferSelected = false) {
  const options = fitOptions().filter((option) => !state.variables.some((variable) => variable.id === option.id && variable.field === option.field));
  const optics = options.filter(({ id, medium }) => id !== 'source' && !medium);
  const preferred = preferSelected ? options.find(({ id }) => id === state.selectedId) ?? optics.at(-1) : null;
  const option = preferred ?? optics[0] ?? options.find(({ medium }) => medium) ?? options[0];
  if (option) state.variables.push({ id: option.id, field: option.field, ...defaultBounds(option) });
}

function targetFields() {
  const elliptical = state.system.source.elliptical;
  return [
    ['waistX', elliptical ? 'X waist radius' : 'Waist radius', 'µm'],
    ['positionX', elliptical ? 'X waist position' : 'Waist position', 'mm'],
    ...(elliptical ? [['waistY', 'Y waist radius', 'µm'], ['positionY', 'Y waist position', 'mm']] : []),
  ];
}

function renderFit() {
  const options = fitOptions();
  const { fitMessage } = state;
  const gaussian = state.mode === 'gaussian';
  const adjustments = state.variables.map((variable, index) => {
    const unit = fieldSpec[variable.field]?.[1] ?? '';
    const available = options.filter(({ id, field }) => !state.variables.some((other) =>
      other !== variable && other.id === id && other.field === field));
    const medium = options.find(({ id }) => id === variable.id)?.medium;
    const label = variable.id === 'source' ? 'Source setting' : medium ? 'Movable index change' : 'Movable optic';
    return `<div class="fit-variable">
      <div class="fit-variable-top">${dropdown(label, `fit-owner-${index}`, available.map(({ id, field, label }) => [`${id}:${field}`, label]), `${variable.id}:${variable.field}`)}
      <button class="icon-button" aria-label="Remove adjustment" data-remove-variable="${index}">${icon('close', 14)}</button></div>
      <div class="field-grid">${inputField('min', variable.min, 'bound', { label: 'Minimum', unit, extra: `data-index="${index}"` })}
      ${inputField('max', variable.max, 'bound', { label: 'Maximum', unit, extra: `data-index="${index}"` })}</div>
    </div>`;
  }).join('');
  const heading = gaussian ? inspectorHeading('target', 'Fit to targets', 'Bounded position and source optimization')
    : inspectorHeading('target', 'Collection optimization', 'Maximize the fraction of light reaching the detector');
  const targets = gaussian ? `<div class="field-grid">${targetFields().map(([key, label, unit]) => inputField(key, state.targets[key], 'target',
    { label, unit, extra: 'placeholder="Optional"' })).join('')}</div>
    ${inputField('overlap', state.targets.overlap, 'target', { label: 'Minimum waist area overlap', unit: '%', extra: 'min="0" max="100" aria-describedby="fit-area-help"' })}
    <p class="help" id="fit-area-help">Area overlap is the shared waist area divided by the combined area. Each entered waist position must match within ${FIT_POSITION_TOLERANCE_MM * 1000} µm.</p>` : '';
  return heading + `<div class="fields">${targets}
    <fieldset class="fit-adjustments"><legend>${gaussian ? 'Fitting adjustments' : 'Movable optics'}</legend>
      ${adjustments || '<p class="help">Add an adjustment and set its travel bounds.</p>'}
      <div><button class="button" data-action="add-variable"${state.variables.length >= options.length ? ' disabled' : ''}>${icon('plus', 14)} ${gaussian ? 'Add adjustment' : 'Add movable optic'}</button></div>
    </fieldset>
    <div class="fit-actions">
      <button class="button primary" data-action="run-fit"${state.fitRun ? ' disabled' : ''}>${icon('target', 14)} ${gaussian
        ? (state.fitRun ? 'Fitting…' : 'Run fit') : (state.fitRun ? 'Optimizing…' : 'Run optimization')}</button>
    </div>
    ${state.fitRun?.onPage ? '<p class="fit-status" role="status">The background worker was unavailable. Running the calculation on this page.</p>' : ''}
    ${fitMessage ? `<div class="fit-status${fitMessage.error ? ' fit-error' : ''}" role="${fitMessage.error ? 'alert' : 'status'}">
      <strong>${safe(fitMessage.text)}</strong>${fitMessage.details?.length ? `<ul>${fitMessage.details.map((line) => `<li>${safe(line)}</li>`).join('')}</ul>` : ''}
    </div>` : ''}
  </div>`;
}

function renderInspector() {
  for (const tab of inspectorTabs) $('tab-' + tab).setAttribute('aria-pressed', tab === state.tab);
  const render = { source: renderSource, element: renderElement, fit: renderFit, environment: renderEnvironment, display: renderDisplay, detector: renderDetector };
  $('inspector-content').innerHTML = render[state.tab]();
}

function refresh() {
  updateModeHeader();
  renderInspector();
  renderOpticList();
  redraw();
}

const catalogDialog = $('optic-catalog');

function openCatalog(mediaOnly = false) {
  const entries = Object.entries(catalog).filter(([type, entry]) => !entry.legacy && availableInMode(type) && isMediumChange(type) === mediaOnly);
  $('catalog-title').textContent = mediaOnly ? 'Add index change' : 'Add optical element';
  $('catalog-items').innerHTML = entries.map(([type, entry]) => `<button class="catalog-choice" data-add="${type}">
    ${opticIcon(type)}<span><strong>${entry.name}</strong><small>${entry.description}</small></span></button>`).join('');
  catalogDialog.showModal();
}

function addOptic(type) {
  const entry = catalog[type];
  if (!entry || entry.legacy || !availableInMode(type)) return;
  if (state.system.elements.length >= 200) {
    showToast('A bench can hold up to 200 optical elements.');
    return;
  }
  const { elements, source, endZ } = state.system;
  const last = elements.filter(({ type }) => availableInMode(type))
    .reduce((edge, optic) => Math.max(edge, optic.z + (optic.thickness ?? optic.gradientLength ?? 0)), source.z);
  const z = type === 'reflectingMirror' ? rearReflectorPosition(elements, source.z)
    : last + Math.max(5, Math.min(45, (endZ - source.z) / 8));
  if (z + (entry.defaults.thickness ?? entry.defaults.gradientLength ?? 0) >= endZ) {
    state.system.endZ = z + (entry.defaults.thickness ?? entry.defaults.gradientLength ?? 0) + 60;
  }
  const id = 'optic-' + (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const element = { type, z, id, ...entry.defaults };
  if (isMediumChange(type)) element.color = regionColor(element, environmentChanges().length);
  if (refractiveTypes.includes(type)) {
    const material = type === 'window' ? 'uvfs' : 'nbk7';
    if (materialIndex({ material }, source.wavelengthNm) !== null) element.material = material;
  }
  if (source.elliptical) ensureSecondAxis(element);
  elements.push(element);
  state.selectedId = id;
  state.tab = isMediumChange(type) ? 'environment' : 'element';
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
  if (key === 'mediumOpacity' || key === 'opacity') value /= 100;
  if (key === 'detectorZ' && field.value === '' && !field.validity.badInput) {
    owner.detectorZ = null;
    field.removeAttribute('aria-invalid');
    clearFit();
    redraw();
    return;
  }
  if (key === 'opacity' && field.value === '' && !field.validity.badInput) {
    delete owner.opacity;
    field.removeAttribute('aria-invalid');
    redraw();
    return;
  }
  if (!numericField(key, value)) {
    invalid(field, 'Enter a finite value within the permitted range.');
    return;
  }
  if ((key === 'endZ' && value <= state.system.source.z) ||
    (group === 'source' && key === 'z' && value >= state.system.endZ)) {
    invalid(field, 'The launch position must be before the plot end.');
    return;
  }
  const { source, endZ } = state.system;
  if ((key === 'detectorZ' && value <= source.z) ||
    (key === 'endZ' && source.detectorZ != null && value < source.detectorZ)) {
    return invalid(field, key === 'detectorZ' ? 'The detector must be after the source.' : 'The plot end must reach the detector.');
  }
  if (group === 'source' && key === 'z' && value >= collectionDetector(state.system).z) {
    return invalid(field, 'The source must stay before the detector.');
  }
  if (key === 'z' && group === 'source' && state.system.elements.some(({ type, z }) =>
    type === 'reflectingMirror' && !isBehindSource(z, value))) {
    return invalid(field, 'The launch position must stay in front of every reflecting mirror.');
  }
  if (group === 'element' && owner.type === 'reflectingMirror') {
    if (key === 'z' && !isBehindSource(value, state.system.source.z)) {
      return invalid(field, 'The reflecting mirror must stay behind the source.');
    }
    if ((key === 'r1' || key === 'r1Y') && value <= 0) {
      return invalid(field, 'Use a positive curvature radius for a front-facing reflector.');
    }
  }
  if (key.startsWith('efl')) {
    const axis = key.at(-1);
    const prescription = radiiForFocus(state.system, owner, axis, value);
    if (!prescription) return invalid(field, 'This focal length cannot be reached with the current material and surface constraints.');
    for (const [radius, setting] of Object.entries(prescription)) owner[radius + (axis === 'Y' ? 'Y' : '')] = setting;
  } else owner[key] = value;
  const extendsPlot = key === 'detectorZ' && value > endZ;
  if (extendsPlot) state.system.endZ = value;
  field.removeAttribute('aria-invalid');
  if (key === 'mediumOpacity' || key === 'opacity') {
    redraw();
    return;
  }
  clearFit();
  if (state.tab === 'fit') renderInspector();
  if (group === 'element') {
    if (mirrorModel(owner.type) === 'steering' && key === 'eflY' && !document.querySelector('[data-element="r1Y"]')) renderInspector();
    else syncElementFields(owner);
  }
  if (group === 'region') $('environment-list').innerHTML = renderEnvironmentList(environmentChanges());
  if (['element', 'region'].includes(group) || key === 'wavelengthNm' || key === 'mediumN') renderOpticList();
  redraw();
  if (key === 'endZ' || extendsPlot) bench.reset();
}

function upstreamIndex(element) {
  const region = (state.result?.regions ?? []).findLast(({ id, start, n }) =>
    id !== element.id && start <= element.z && Number.isFinite(n));
  return region?.n ?? state.system.mediumN;
}

function setIndexProfile(field, element, indexProfile, indexExpression) {
  const candidate = { ...element, indexProfile, indexExpression };
  try {
    axialProfile(candidate, element.z, element.z + element.gradientLength, upstreamIndex(element));
  } catch (error) {
    invalid(field, error.message);
    if (field.tagName === 'SELECT') field.value = element.indexProfile ?? 'linear';
    return;
  }
  Object.assign(element, { indexProfile, indexExpression });
  clearFit();
  renderOpticList();
  redraw();
  renderInspector();
}

function convertFitUnit(key, value) {
  return ['waistX', 'waistY'].includes(key) ? value * 1e-3 : value;
}

function fitBound(field, value) {
  return value === '' ? NaN : convertFitUnit(field, Number(value));
}

function dismissFitResult() {
  const wasFitting = state.fitRun !== null;
  clearFit();
  if (wasFitting) {
    const run = $('inspector-content').querySelector('[data-action="run-fit"]');
    run.disabled = false;
    run.innerHTML = `${icon('target', 14)} ${state.mode === 'ray' ? 'Run optimization' : 'Run fit'}`;
  }
  $('inspector-content').querySelector('.fit-status')?.remove();
}

function fitFailure(message) {
  state.fitMessage = { text: message, error: true };
  renderInspector();
}

function runFit() {
  const gaussian = state.mode === 'gaussian';
  const targets = {};
  const labels = gaussian ? targetFields() : [];
  for (const [key] of labels) {
    if (state.targets[key] === '') continue;
    const value = convertFitUnit(key, Number(state.targets[key]));
    if (!Number.isFinite(value) || (key.startsWith('waist') && value <= 0)) {
      return fitFailure('Enter finite targets and a positive waist radius.');
    }
    targets[key] = value;
  }
  if (gaussian && !Object.keys(targets).length) return fitFailure('Enter at least one target.');
  const minimumAreaOverlap = Number(state.targets.overlap) / 100;
  if (gaussian && (state.targets.overlap === '' || !Number.isFinite(minimumAreaOverlap) || minimumAreaOverlap < 0 || minimumAreaOverlap > 1)) {
    return fitFailure('Enter a minimum waist area overlap between 0% and 100%.');
  }
  const variables = state.variables.map(({ id, field, min, max }) => ({
    id, field,
    min: fitBound(field, min),
    max: fitBound(field, max),
  }));
  if (!variables.length || variables.some(({ id, field, min, max }) => !numericField(field, min)
    || !numericField(field, max) || min >= max || (id === 'source' && field === 'z' && max >= collectionDetector(state.system).z))) {
    return fitFailure(gaussian ? 'Each adjustment needs valid minimum and maximum bounds. The source must stay before the plot end.' : 'Choose at least one movable optic with valid minimum and maximum positions.');
  }
  if (new Set(variables.map(({ id, field }) => `${id}:${field}`)).size !== variables.length) {
    return fitFailure('Choose a different parameter for each adjustment.');
  }
  clearFit();
  let worker;
  let fallbackTimer;
  const run = {
    onPage: false,
    cancel() {
      worker?.terminate();
      clearTimeout(fallbackTimer);
    },
  };
  state.fitRun = run;
  const finish = (fit, error) => {
    if (state.fitRun !== run) return;
    clearFit();
    if (!gaussian) {
      if (error || !fit?.achieved) {
        state.fitMessage = { text: error ? 'Collection optimization failed.' : 'No feasible layout found within these travel bounds.',
          details: [typeof error === 'string' ? error : fit?.reason].filter(Boolean), error: true };
      } else {
        const details = [`Starting efficiency ${Number.isFinite(fit.baseline) ? fmt(fit.baseline * 100, 5) + '%' : 'unavailable'}`,
          `Best sampled efficiency ${fmt(fit.output.collectionEfficiency * 100, 5)}%`];
        state.fitMessage = { text: fit.changed ? 'Best positions within bounds applied to the bench.' : 'Optimization complete. The current positions are best among those sampled.', details };
        if (fit.changed) {
          for (const { id } of variables) {
            state.system.elements.find((element) => element.id === id).z = fit.model.elements.find((element) => element.id === id).z;
          }
          renderOpticList();
          redraw();
        }
      }
      if (state.tab === 'fit') renderInspector();
      return;
    }
    if (error) state.fitMessage = { text: 'Fitting failed for this prescription.', details: [error], error: true };
    else {
      const details = [];
      if (Number.isFinite(fit.score)) {
        if (fit.areaOverlap !== null) details.push(`Waist area overlap ${fmt(100 * fit.areaOverlap, 4)}% (minimum ${fmt(100 * minimumAreaOverlap, 4)}%)`);
        if (Object.hasOwn(targets, 'positionX') || Object.hasOwn(targets, 'positionY')) {
          details.push(`Largest waist position error ${fmt(fit.positionError * 1000, 4)} µm`);
        }
        for (const [key, label, unit] of labels) {
          if (!Object.hasOwn(targets, key)) continue;
          const value = fit.output[key] * (key.startsWith('waist') ? 1000 : 1);
          details.push(`${label} ${fmt(value, 5)}${unit ? ` ${unit}` : ''}`);
        }
        if (gaussian) {
          for (const axis of ['X', 'Y']) {
            const radius = targets['waist' + axis];
            if (!Number.isFinite(radius) && !Object.hasOwn(targets, 'position' + axis)) continue;
            const axisLabel = state.system.source.elliptical ? `${axis} ` : '';
            const targetRange = Math.PI * radius ** 2 * fit.output.n / (state.system.source.wavelengthNm * 1e-6);
            const target = Number.isFinite(targetRange) ? ` (target ${fmt(targetRange, 5)} mm)` : '';
            details.push(`${axisLabel}Rayleigh range ${fmt(fit.output['rayleigh' + axis], 5)} mm${target}`);
          }
        }
      }
      const failure = 'The selected fitting adjustments cannot achieve the target waist within the specified limits.';
      state.fitMessage = { text: fit.achieved ? 'Fit applied to the optical bench.' : failure, details, error: !fit.achieved };
      if (fit.achieved) {
        for (const { id, field } of variables) {
          const current = id === 'source' ? state.system.source : state.system.elements.find((element) => element.id === id);
          const fitted = id === 'source' ? fit.model.source : fit.model.elements.find((element) => element.id === id);
          current[field] = fitted[field];
        }
        renderOpticList();
        redraw();
        bench.reset();
      }
    }
    if (state.tab === 'fit' || fit?.achieved) renderInspector();
  };
  const options = gaussian ? { mode: state.mode, targets, variables, minimumAreaOverlap } : { mode: state.mode, variables };
  const request = { system: state.system, options };
  const runOnPage = (reason) => {
    if (state.fitRun !== run || run.onPage) return;
    run.onPage = true;
    worker?.terminate();
    worker = null;
    console.warn('Fit worker unavailable. Running the calculation on this page.', reason);
    if (state.tab === 'fit') renderInspector();
    fallbackTimer = setTimeout(() => {
      if (state.fitRun !== run) return;
      let fit;
      try {
        fit = fitSystem(request.system, request.options);
      } catch (error) {
        finish(null, error?.message || 'The calculation failed.');
        return;
      }
      finish(fit);
    }, 0);
  };
  try {
    worker = new Worker(new URL('./fit-worker.mjs', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (!run.onPage) finish(data.fit, data.error);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      runOnPage(event.message || 'The background worker could not load.');
    };
    worker.onmessageerror = () => runOnPage('The background worker response could not be read.');
    worker.postMessage(request);
  } catch (error) {
    runOnPage(error);
  }
  if (!run.onPage) renderInspector();
}

function exportProject() {
  const isCavity = !$('cavity-design').hidden;
  const project = isCavity ? {format:'optics-cavity', version:1, cavity:cavity.model()} : { format: 'optics-workbench', version: 1, system: state.system };
  const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = isCavity ? 'optics-cavity.json' : 'optics-project.json';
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
    const project = JSON.parse(await file.text());
    if (project?.format === 'optics-cavity' && project.version === 1) {
      cavity.load(project.cavity);
      setMode('cavity');
      showToast('Cavity opened.');
      return;
    }
    const system = readProject(project);
    if (!$('cavity-design').hidden) setMode('gaussian');
    state.system = system;
    if (state.system.source.elliptical) state.system.elements.forEach(ensureSecondAxis);
    state.expandedOptics.clear();
    state.compareLensId = null;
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
  if (data.display) {
    state.system.display[data.display] = target.checked;
    redraw();

  } else if (data.region === 'color' || data.region === 'indexExpression' || data.action === 'index-profile') {
    const element = state.system.elements.find(({ id }) => id === state.selectedId);
    if (!element) return;
    if (data.region === 'color') {
      if (!validRegionColor(target.value)) return;
      element.color = target.value;
      $('environment-list').innerHTML = renderEnvironmentList(environmentChanges());
      redraw();
    } else {
      const profile = data.action === 'index-profile' ? target.value : 'custom';
      const expression = data.region === 'indexExpression' ? target.value.trim() : element.indexExpression ?? DEFAULT_INDEX_EXPRESSION;
      setIndexProfile(target, element, profile, expression);
    }
  } else if (data.source || data.element || data.medium || data.region) {
    const group = ['source', 'element', 'medium', 'region'].find((name) => data[name]);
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
    redraw();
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
    if (state.mode === 'ray') updateBenchPlot();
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
  if (clicked.dataset.select) selectOptic(clicked.dataset.select);
  if (clicked.dataset.action === 'media-catalog') openCatalog(true);
  if (clicked.dataset.action === 'flip-lens') {
    const index = state.system.elements.findIndex(({ id }) => id === state.selectedId);
    const element = state.system.elements[index];
    if (canFlip(element)) {
      state.system.elements[index] = flipLens(element);
      clearFit();
      refresh();
    }
  }
  if (clicked.dataset.removeVariable !== undefined) {
    state.variables.splice(Number(clicked.dataset.removeVariable), 1);
    clearFit();
    renderInspector();
    redraw();
  }
  if (clicked.dataset.action === 'add-variable') {
    addVariable();
    clearFit();
    renderInspector();
    redraw();
  }
  if (clicked.dataset.action === 'run-fit') runFit();
});

$('aberration-panel').addEventListener('toggle', renderAberrations);
$('aberration-content').addEventListener('click', (event) => {
  if (!event.target.closest('[data-action="compare-flipped"]')) return;
  state.compareLensId = state.compareLensId === state.selectedId ? null : state.selectedId;
  renderAberrations();
  $('aberration-content').querySelector('[data-action="compare-flipped"]')?.focus();
});

document.addEventListener('keydown', (event) => {
  if (!$('cavity-design').hidden || event.key !== 'Delete' || event.repeat || event.defaultPrevented || !state.selectedId || catalogDialog.open) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  event.preventDefault();
  removeOptic(state.selectedId);
});

$('catalog-items').addEventListener('click', (event) => {
  const button = event.target.closest('[data-add]');
  if (button) addOptic(button.dataset.add);
});

for (const tab of inspectorTabs) $('tab-' + tab).onclick = () => setTab(tab);
$('mode-gaussian').onclick = () => setMode('gaussian');
$('mode-cavity').onclick = () => setMode('cavity');
$('mode-ray').onclick = () => setMode('ray');
$('open-project').onclick = () => $('project-file').click();
$('save-project').onclick = exportProject;
$('view-bench').onclick = () => setView('bench');
$('view-3d').onclick = () => setView('3d');
const currentView = () => state.view === '3d' ? collectionView : bench;
$('zoom-out').onclick = () => currentView().zoom(0.8);
$('zoom-in').onclick = () => currentView().zoom(1.25);
$('zoom-reset').onclick = () => currentView().reset();
$('add-optic').onclick = () => openCatalog();
$('close-catalog').onclick = () => catalogDialog.close();
catalogDialog.addEventListener('click', ({ target }) => { if (target === catalogDialog) catalogDialog.close(); });

refresh();
