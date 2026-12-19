import { createCavityBench } from './cavity-bench.mjs';
import { isCavityMirror, isCavityPlate, cavityPlate, solveCavity, readCavity, stations, legLengths, startLayout, reflectAt, layoutError } from './cavity.mjs';

export { startLayout, reflectAt } from './cavity.mjs';

const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const direction = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const along = (p, a, r) => ({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) });
export function evaluateLayout(model, points) {
  const mirrors = stations(model);
  const ring = model.trip === 'ring';
  if (points.length !== mirrors.length || points.length < (ring ? 3 : 2) ||
      points.some((p) => ![p.x, p.y].every(Number.isFinite)))
    throw Error('Use finite mirror coordinates.');
  const path = points.map((p, i) => ({ ...p, ...reflectAt(points, i, ring), index: mirrors[i].index }));
  const legs = legLengths(model, mirrors);
  const lengths = legs.map((_, i) => distance(points[i], points[(i+1) % points.length]));
  const result = { path, lengths };
  const error = layoutError(points, mirrors, ring);
  // Coincident centers and grazing rays have no well-defined optical power.
  // Other geometric failures can still have a useful unfolded matrix.
  if (error && (lengths.some((l) => l < 1e-6) || path.some((p) => p.angle >= 89.999999)))
    return { ...result, error };

  const length = lengths.reduce((s, l) => s + l, 0);
  // The coordinate origin may sit partway along the ring return leg.
  let z = ring ? mirrors[0].z * lengths.at(-1) / legs.at(-1) : 0;
  const elements = model.elements.map((e) => ({ ...e }));
  for (const [i, p] of path.entries()) {
    elements[p.index].z = !ring && i === path.length - 1 ? length : z;
    elements[p.index].angle = p.angle;
    z += lengths[i] ?? 0;
  }
  // Carry each transmitting optic at the same fractional station on its
  // leg. Physical thickness and focal length remain unchanged.
  for (const e of elements) {
    if (isCavityMirror(e)) continue;
    let i = mirrors.findLastIndex((m) => m.z <= e.z);
    if (i === -1) i = mirrors.length - 1;
    if (!ring && i === mirrors.length - 1) {
      e.z = length;
      continue;
    }
    const offset = e.z - mirrors[i].z + (e.z < mirrors[i].z ? model.length : 0);
    e.z = elements[mirrors[i].index].z + offset * lengths[i] / legs[i];
    if (ring && e.z >= length) e.z -= length;
  }
  const trial = readCavity({ ...model, elements, length, layout: points.map(({ x, y }) => ({ x, y })) });
  const solution = solveCavity(trial, true, NaN, { benchOnly: true });
  return { ...result, trial, solution, error: error || solution.geometry.error || solution.error };
}

const fmt = (v) => Number(v.toFixed(4));

// Keep the same two independent readouts on the bench, in design previews
// and while dragging in 2D. Only the first check governs path acceptance.
export function cavityChecks(solution, geometryError = solution?.geometry?.error) {
  const row = (key, state, title, detail) => {
    const shape = {
      error: '<path d="M7 2h10l5 5v10l-5 5H7l-5-5V7Z M9 9l6 6m0-6-6 6"/>',
      warning: '<path d="M12 2 1 21h22Z M12 9v5m0 3v.2"/>',
      neutral: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
      ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    }[state];
    return `<div class="c-check c-${state}" data-check="${key}">
      <svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>
      <div><strong>${title}</strong> ${detail}</div></div>`;
  };
  const geometry = geometryError ? row('geometry', 'error', 'Geometry error', geometryError)
    : row('geometry', 'ok', 'Geometry', '2D path and bench agree.');
  if (!solution?.traceAvailable)
    return geometry + row('stability', 'neutral', 'Stability', 'Not evaluated. ' +
      (solution?.opticalError || 'A complete round trip is required.'));
  const axes = ['T','S'];
  const failed = axes.filter((a) => !solution.axes[a].matrixStable);
  const traces = axes.map((a) => {
    const trace = solution.axes[a].trace;
    // Keep near-boundary values on the right side of ±1 when rounding.
    const rounded = Number(trace.toPrecision(6));
    return a + ' ' + (Math.abs(rounded) === 1 ? trace : rounded);
  }).join(' · ');
  const state = failed.length ? 'warning' : geometryError ? 'neutral' : 'ok';
  const title = failed.length ? 'Stability warning' : 'Stability';
  const axisLabel = failed.length === 2 ? 'T and S' : failed[0] === 'T' ? 'T (tangential)' : 'S (sagittal)';
  const status = failed.length ? 'Unstable on ' + axisLabel + '.'
    : geometryError ? 'Both axes inside the stable band.' : 'Stable on both axes.';
  return geometry + row('stability', state, title,
    (geometryError ? '1D only · ' : '') + status + ' <span>Half traces · ' + traces + '</span>' +
    (failed.length ? ' Adjust spacing or curvature to bring both strictly between −1 and +1.' : ''));
}
function frame(points, width, height) {
  const x = points.map((p) => p.x), y = points.map((p) => p.y);
  const midX = (Math.max(...x) + Math.min(...x)) / 2;
  const midY = (Math.max(...y) + Math.min(...y)) / 2;
  const scale = Math.min((width-124) / Math.max(1, Math.max(...x) - Math.min(...x)),
    (height-124) / Math.max(1, Math.max(...y) - Math.min(...y)));
  return { scale, map: (p) => ({ x: width/2 + scale*(p.x-midX), y: height/2 - scale*(p.y-midY) }) };
}

function scene(model, result, selected, camera) {
  const { path, lengths, trial, solution } = result;
  const points = path.map(camera.map);
  const ring = model.trip === 'ring';
  const traces = [], optics = [], labels = [];
  const peak = solution ? Math.max(...solution.axes.T.samples.map((p) => p.w), 1) : 1;
  const originalLengths = legLengths(model, stations(model));
  const origin = trial ?? model;
  const line = (p, q, cls) => `<path class="${cls}" d="M${p.x} ${p.y}L${q.x} ${q.y}"/>`;
  for (const [i, length] of lengths.entries()) {
    const p = points[i], q = points[(i+1) % points.length];
    const a = direction(p, q);
    const start = origin.elements[path[i].index].z;
    const span = trial ? length : originalLengths[i];
    const offset = (z) => z - start + (ring && z < start - 1e-8 ? origin.length : 0);
    const at = (s) => along(p, a, distance(p,q) * s / span);
    if (!result.error && solution.axes.T.stable && solution.axes.S.stable) {
      // Split the periodic last leg at the origin and use the incoming
      // and outgoing samples on the appropriate sides of each mirror.
      const samples = solution.axes.T.samples.map((s) => ({ s: offset(s.z), w: s.w }))
        .filter((v) => v.s >= -1e-8 && v.s <= span + 1e-8).sort((u,v) => u.s - v.s);
      const side = (sign) => samples.map(({ s, w }) => {
        const pos = along(at(s), a + Math.PI/2, sign * 12 * w / peak);
        return pos.x + ',' + pos.y;
      });
      traces.push(`<polygon class="xy-beam" points="${[...side(1), ...side(-1).reverse()].join(' ')}"/>`);
    }
    traces.push(line(p,q,'xy-leg'));
    const arrow = at(span * 0.32);
    traces.push(`<path class="xy-arrow" transform="translate(${arrow.x} ${arrow.y}) rotate(${a/rad})" d="M-5 -4L5 0L-5 4Z"/>`);
    for (const [j, e] of origin.elements.entries()) {
      if (isCavityMirror(e)) continue;
      const s = offset(e.z);
      if (s < 0 || s >= span) continue;
      const o = at(s);
      const plate = isCavityPlate(e);
      const w = plate ? Math.max(3, (cavityPlate(e, model.wavelength).length || 0)*distance(p,q)/span) : 5;
      optics.push(`<g transform="translate(${o.x} ${o.y}) rotate(${a/rad})"><title>Optic ${j+1}</title>
        <rect class="xy-glass" x="${plate ? 0 : -2.5}" y="-14" width="${w}" height="28" rx="2"/></g>`);
    }
  }
  for (const [i, m] of path.entries()) {
    const p = points[i], active = selected === i;
    const n = -m.normal;
    const e = model.elements[m.index];
    const sag = e.type === 'flat' || e.type === 'cylinderS' ? 0 : 5 * Math.sign(e.radius);
    const tag = along(p, n + Math.PI, 30);
    const name = e.role === 'start' ? 'Start mirror' : e.role === 'end' ? 'End mirror' : 'Steering mirror';
    labels.push(`<g class="xy-mirror${active ? ' active' : ''}" data-vertex="${i}" role="button"
        ${e.role ? `data-endpoint="${e.role}"` : ''} aria-label="${name} ${m.index+1}" aria-pressed="${active}" tabindex="0">
        <title>${m.index+1} · ${name}</title>
        <circle cx="${p.x}" cy="${p.y}" r="22" fill="transparent"/>
        <path transform="translate(${p.x} ${p.y}) rotate(${n/rad})" d="M${sag} -16Q${-sag} 0 ${sag} 16"/>
        <text x="${tag.x}" y="${tag.y+5}">${m.index+1}</text></g>`);
  }
  return [...traces,...optics,...labels].join('');
}

export function openLayout(model, selected, apply, opticsList) {
  const initial = startLayout(model);
  let points = structuredClone(initial);
  let active = Math.max(0, stations(model).findIndex((e) => e.index === selected));
  let camera, drag, result;
  const dialog = document.createElement('dialog');
  dialog.className = 'xy-editor';
  dialog.setAttribute('aria-label', '2D cavity layout');
  const button = (key, title) => `<button class="button compact" type="button" data-xy="${key}">${title}</button>`;
  const field = (key, title, unit) => `<label class="field"><span class="field-label">${title}</span>
    <span class="field-box"><input type="number" step="any" required data-axis="${key}"><span class="field-unit">${unit}</span></span></label>`;
  dialog.innerHTML = `<div class="panel-header"><h2>2D cavity layout</h2>${button('reset','Reset layout')}</div>
    <div class="xy-body">
    <p class="help">Drag mirrors or edit X and Y to update distances and incidence angles. Fix red geometry errors before applying. With a yellow stability warning, you can apply the layout and tune the optics on the bench.</p>
    <svg class="xy-canvas" role="group" aria-label="Mirror positions and centered beam path"></svg>
    <div class="c-checks" data-status role="status" aria-atomic="true"></div>
    <div class="xy-inputs"><label class="field"><span class="field-label">Mirror</span><span class="field-box"><select>
    ${stations(model).map((e,i) => `<option value="${i}">${e.index+1}${e.role === 'start' ? ' · Start' : e.role === 'end' ? ' · End' : ''}</option>`).join('')}</select></span></label>
    ${field('x','X','mm')}${field('y','Y','mm')}</div>
    <div class="xy-readout"></div>
    <details class="xy-preview"><summary>Live 1D bench and optic spacing</summary>
      <div class="xy-unfolded" inert></div><div class="optic-list cavity-list-panel"></div>
    </details>
    <p class="help">The band shows the enlarged tangential beam. Other optics follow their leg proportionally. Check aperture and mount clearance separately. Applying updates bench positions and angles and clears travel bounds.</p>
    </div><div class="xy-actions">${button('cancel','Cancel')}<button class="button primary" data-xy="apply">Apply layout</button></div>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const svg = get('svg');
  const select = get('select');
  const fields = [...dialog.querySelectorAll('input')];
  const save = get('[data-xy="apply"]');
  const preview = get('.xy-preview');
  const bench = createCavityBench({});
  get('.xy-unfolded').append(bench.svg);
  function updatePreview() {
    preview.hidden = !!result.error;
    if (!preview.open || result.error) return;
    const index = result.path[active].index;
    bench.draw(result.trial, result.solution, index, new Map());
    get('.optic-list').innerHTML = opticsList(result.trial, index, true);
  }
  preview.addEventListener('toggle', updatePreview);
  function draw() {
    result = evaluateLayout(model, points);
    updatePreview();
    const m = result.path[active];
    const width = Math.max(260, svg.clientWidth || 640), height = svg.clientHeight || 330;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    if (!drag) camera = frame(points, width, height);
    const focused = svg.contains(document.activeElement);
    svg.innerHTML = scene(model, result, active, camera);
    if (focused) svg.querySelector(`[data-vertex="${active}"]`)?.focus({ preventScroll: true });
    select.selectedIndex = active;
    for (const input of fields) {
      input.setCustomValidity('');
      input.value = fmt(points[active][input.dataset.axis]);
    }
    const geometryError = result.solution?.opticalError ? result.solution.geometry.error : result.error;
    svg.setAttribute('data-invalid', String(!!geometryError));
    get('[data-status]').innerHTML = cavityChecks(result.solution, geometryError);
    save.disabled = !!result.error;
    const details = [`Mirror ${m.index+1} incidence ${fmt(m.angle)}°`];
    if (result.trial) details.push(`${model.trip === 'ring' ? 'Perimeter' : 'One-way length'} ${fmt(result.trial.length)} mm`);
    get('.xy-readout').textContent = details.join('   /   ');
  }
  select.addEventListener('change', () => { active = select.selectedIndex; draw(); });
  for (const input of fields) {
    input.addEventListener('input', () => {
      input.setCustomValidity('');
      save.disabled = true;
      const valid = Number.isFinite(input.valueAsNumber) && Math.abs(input.valueAsNumber) <= 1e9;
      get('[data-status]').innerHTML = valid ? 'Press Enter to update the path and stability.'
        : cavityChecks(null, 'Enter a finite coordinate within ±10⁹ mm.');
    });
    input.addEventListener('change', () => {
      const key = input.dataset.axis, v = input.valueAsNumber;
      if (!Number.isFinite(v) || Math.abs(v) > 1e9) {
        input.setCustomValidity('Enter a finite coordinate within ±10⁹ mm.');
        input.reportValidity();
        return;
      }
      points[active][key] = v;
      draw();
    });
  }
  dialog.addEventListener('click', (event) => {
    const action = event.target.closest('[data-xy]')?.dataset.xy;
    if (action === 'cancel') dialog.close();
    if (action === 'reset') { points = structuredClone(initial); draw(); }
    if (action === 'apply' && !save.disabled && result.trial) {
      dialog.close();
      apply(result.trial, result.path[active].index);
    }
  });
  const locate = (event) => {
    const { left, top } = svg.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  svg.addEventListener('pointerdown', (event) => {
    const node = event.target.closest('[data-vertex]');
    if (!node || drag || event.button !== 0) return;
    event.preventDefault();
    active = Number(node.dataset.vertex);
    const start = locate(event);
    const p = points[active];
    drag = { id: event.pointerId, start, p: { ...p } };
    svg.setPointerCapture(event.pointerId);
    draw();
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const at = locate(event);
    const { start, p } = drag;
    points[active].x = fmt(p.x + (at.x - start.x) / camera.scale);
    points[active].y = fmt(p.y - (at.y - start.y) / camera.scale);
    draw();
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) svg.addEventListener(type, (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    draw();
  });
  svg.addEventListener('keydown', (event) => {
    const node = event.target.closest('[data-vertex]');
    if (!node || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter',' '].includes(event.key)) return;
    event.preventDefault();
    active = Number(node.dataset.vertex);
    const step = event.shiftKey ? 1 : 0.1;
    if (event.key === 'ArrowLeft') points[active].x -= step;
    if (event.key === 'ArrowRight') points[active].x += step;
    if (event.key === 'ArrowDown') points[active].y -= step;
    if (event.key === 'ArrowUp') points[active].y += step;
    draw();
  });
  const observer = new ResizeObserver(draw);
  dialog.addEventListener('close', () => { observer.disconnect(); dialog.remove(); });
  try {
    dialog.showModal();
    draw();
    observer.observe(svg);
  } catch (error) {
    dialog.remove();
    throw error;
  }
}
