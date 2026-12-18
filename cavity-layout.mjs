import { isCavityMirror, isCavityPlate, cavityPlate, solveCavity, readCavity } from './cavity.mjs';

const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const direction = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const along = (p, a, r) => ({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) });
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const near = (a, b) => Math.abs(a - b) < 1e-7 * Math.max(1, Math.abs(b));

function stations(model) {
  return model.elements.map((e, index) => ({ ...e, index })).filter(isCavityMirror).sort((a, b) => a.z - b.z);
}

function legLengths(model, mirrors) {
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

export function startLayout(model) {
  const mirrors = stations(model);
  const ring = model.trip === 'ring';
  if (ring ? mirrors.length < 3 : mirrors[0]?.role !== 'start' || mirrors.at(-1)?.role !== 'end')
    throw Error(ring ? 'Add at least three ring mirrors.' : 'Add both endpoint mirrors first.');
  const legs = legLengths(model, mirrors);
  if (legs.some((l) => l < 1e-6) || (ring && mirrors.at(-1).z >= model.length))
    throw Error('Separate the mirrors and leave room for every leg.');
  const saved = model.layout;
  if (Array.isArray(saved) && saved.length === mirrors.length &&
      legs.every((l, i) => near(distance(saved[i], saved[(i+1) % saved.length]), l)))
    return saved.map(({ x, y }) => ({ x, y, tilt: 0 }));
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
      if (i) heading += (i % 2 ? 1 : -1) * (180 - 2 * (mirrors[i].angle || 45)) * rad;
      points.push(along(points.at(-1), heading, length));
    }
  }
  return points.map((p) => ({ ...p, tilt: 0 }));
}

// The inward normal bisects directions to the previous and next centers.
// A standing-wave endpoint sends the ray straight back along its last leg.
export function reflectAt(points, i, ring) {
  const p = points[i];
  const before = points[i-1] ?? (ring ? points.at(-1) : points[1]);
  const next = points[i+1] ?? (ring ? points[0] : before);
  const back = direction(p, before);
  const turn = wrap(direction(p, next) - back);
  const normal = back + turn / 2 + p.tilt * rad;
  const outgoing = 2 * normal - back;
  const error = wrap(outgoing - direction(p, next));
  const length = distance(p, next);
  // Intersect the reflected chief ray with a transverse plane through
  // the next vertex. Do not extrapolate a missed ray through other optics.
  const forward = Math.cos(error) > 1e-8;
  const miss = forward ? length * Math.tan(error) : Infinity;
  const ray = along(p, outgoing, forward ? Math.min(length / Math.cos(error), 2 * length) : length);
  return { normal, angle: Math.abs(turn) / (2 * rad), outgoing, miss, ray, error };
}

export function evaluateLayout(model, points) {
  const mirrors = stations(model);
  const ring = model.trip === 'ring';
  if (points.length !== mirrors.length || points.length < (ring ? 3 : 2) ||
      points.some((p) => ![p.x, p.y, p.tilt].every(Number.isFinite) || Math.abs(p.tilt) >= 90))
    throw Error('Use finite coordinates and mirror rotations strictly between −90° and 90°.');
  const path = points.map((p, i) => ({ ...p, ...reflectAt(points, i, ring), index: mirrors[i].index }));
  const legs = legLengths(model, mirrors);
  const lengths = legs.map((_, i) => distance(points[i], points[(i+1) % points.length]));
  const result = { path, lengths };
  if (points.some((p, i) => points.slice(i+1).some((q) => distance(p, q) < 1e-6)))
    return { ...result, error: 'Separate coincident mirrors.' };
  if (path.some((p) => p.angle >= 89.999999))
    return { ...result, error: 'Move the grazing mirror away from the straight beam line.' };
  if (path.some((p) => Math.abs(p.error) > 1e-9))
    return { ...result, error: 'The ray misses a mirror center. Align the mirrors to close the path.' };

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
  return { ...result, trial, solution, error: solution.error };
}

const fmt = (v) => Number(v.toFixed(4));
const label = (v) => Number(v.toPrecision(5));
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
  const traces = [], optics = [], rays = [], labels = [];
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
    const handle = along(p, n, 43);
    if (Math.abs(m.error) > 1e-9) {
      const end = camera.map(m.ray);
      rays.push(line(p, end, 'xy-ray'), `<circle class="xy-miss" cx="${end.x}" cy="${end.y}" r="4"/>`);
    }
    const e = model.elements[m.index];
    const sag = e.type === 'flat' || e.type === 'cylinderS' ? 0 : 5 * Math.sign(e.radius);
    const tag = along(p, n + Math.PI, 30);
    labels.push(`<g class="xy-mirror${active ? ' active' : ''}" data-vertex="${i}" role="button"
        aria-label="Mirror ${m.index+1}" aria-pressed="${active}" tabindex="0">
        <circle cx="${p.x}" cy="${p.y}" r="22" fill="transparent"/>
        <path transform="translate(${p.x} ${p.y}) rotate(${n/rad})" d="M${sag} -16Q${-sag} 0 ${sag} 16"/>
        <text x="${tag.x}" y="${tag.y+5}">${m.index+1}</text></g>`);
    if (active) labels.push(`<g data-turn="${i}" class="xy-turn">${line(p,handle,'xy-normal')}
      <circle cx="${handle.x}" cy="${handle.y}" r="18" fill="transparent"/>
      <circle cx="${handle.x}" cy="${handle.y}" r="7" class="xy-knob"><title>Rotate mirror</title></circle></g>`);
  }
  return [...traces,...optics,...rays,...labels].join('');
}

export function openLayout(model, selected, apply) {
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
    <p class="help">Drag mirrors to move them. Drag the round handle to rotate the selected mirror. Coordinates are in mm, with Y pointing up.</p>
    <svg class="xy-canvas" role="group" aria-label="Mirror positions and centered beam path"></svg>
    <div class="xy-info"><strong data-status role="status"></strong>${button('align','Align mirrors')}</div>
    <div class="xy-inputs"><label class="field"><span class="field-label">Mirror</span><span class="field-box"><select>
    ${stations(model).map((e,i) => `<option value="${i}">${e.index+1}</option>`).join('')}</select></span></label>
    ${field('x','X','mm')}${field('y','Y','mm')}${field('tilt','Rotation offset','°')}</div>
    <div class="xy-readout"></div>
    <p class="help">The green band shows the enlarged tangential envelope. Orange shows the reflected direction at a rotated mirror. Miss is measured across the next beam station. The centered path assumes straight travel through lenses and plates.</p>
    <p class="help">Applying updates positions and incidence angles and clears travel bounds. Other optics follow their leg proportionally. Standing-wave end mirrors return the beam at normal incidence.</p>
    </div><div class="xy-actions">${button('cancel','Cancel')}<button class="button primary" data-xy="apply">Apply layout</button></div>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const svg = get('svg');
  const select = get('select');
  const fields = [...dialog.querySelectorAll('input')];
  const save = get('[data-xy="apply"]');
  function draw() {
    result = evaluateLayout(model, points);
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
    const axes = result.solution?.axes;
    const stable = axes?.T.stable && axes?.S.stable;
    const status = get('[data-status]');
    status.textContent = result.error || (stable ? 'Closed · Stable on both axes' : 'Closed · Unstable on ' +
      ['T','S'].filter((a) => !axes[a].stable).join(' and '));
    status.classList.toggle('xy-warning', !!result.error || !stable);
    save.disabled = !!result.error;
    const details = [`${model.trip === 'ring' ? 'Perimeter' : 'One way'} ${label(result.lengths.reduce((a,b) => a+b,0))} mm`];
    if (Math.abs(m.error) > 1e-9) {
      details.push(`Ray error ${fmt(m.error/rad)}°`, Number.isFinite(m.miss) ?
        `Miss ${label(Math.abs(m.miss))} mm` : 'Ray points away');
    } else details.push(`Incidence ${fmt(m.angle)}°`);
    if (!result.error && result.path.some((p) => !near(p.angle, Math.abs(model.elements[p.index].angle))))
      details.push('New incidence angles');
    if (!result.error) details.push(`Half traces T ${label(axes.T.trace)} · S ${label(axes.S.trace)}`);
    get('.xy-readout').textContent = details.join('   /   ');
  }
  select.addEventListener('change', () => { active = select.selectedIndex; draw(); });
  for (const input of fields) {
    input.addEventListener('input', () => { input.setCustomValidity(''); save.disabled = true; });
    input.addEventListener('change', () => {
      const key = input.dataset.axis, v = input.valueAsNumber;
      if (!Number.isFinite(v) || (key === 'tilt' ? Math.abs(v) >= 90 : Math.abs(v) > 1e9)) {
        input.setCustomValidity(key === 'tilt' ? 'Use a rotation between −90° and 90°.' : 'Enter a finite coordinate within ±10⁹ mm.');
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
    if (action === 'align') { points.forEach((p) => p.tilt = 0); draw(); }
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
    const node = event.target.closest('[data-vertex],[data-turn]');
    if (!node || drag || event.button !== 0) return;
    event.preventDefault();
    active = Number(node.dataset.vertex ?? node.dataset.turn);
    const start = locate(event);
    const p = points[active];
    drag = { id: event.pointerId, start, p: { ...p }, turn: node.dataset.turn !== undefined,
      heading: direction(camera.map(p), start) };
    svg.setPointerCapture(event.pointerId);
    draw();
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const at = locate(event);
    const { start, p, turn, heading } = drag;
    if (turn) {
      const delta = wrap(heading - direction(camera.map(p), at)) / rad;
      points[active].tilt = Math.max(-89.99, Math.min(89.99, Math.round((p.tilt + delta)*100)/100));
    } else {
      points[active].x = fmt(p.x + (at.x - start.x) / camera.scale);
      points[active].y = fmt(p.y - (at.y - start.y) / camera.scale);
    }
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
