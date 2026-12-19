import { openLayout, cavityChecks } from './cavity-layout.mjs';
import {
  cavityTypes,
  cavityStations,
  returnLeg,
  suggestSpacing,
  opticName,
  cavityOptic,
  defaultCavity,
  readCavity,
  linkCavity,
  changeCavityTrip,
  isStandingOnly,
  missingEndpoints,
  standingEndpoint,
  solveCavity,
  fitCavity,
  suggestStability,
  referenceCavity,
  ringPreset,
  designMirrors,
  designWithPlateRotation,
  moveOptics,
  cavityMaterials,
  cavityPlate,
  isCavityPlate,
  isCavityMirror,
} from './cavity.mjs';
import { createCavityBench } from './cavity-bench.mjs';
import { icon } from './icons.mjs';

const axes = ['T', 'S'];
const fmt = (x) => Number(x.toPrecision(5)).toString();
const field = (label, key, value, unit = '') =>
  `<label class="field"><span class="field-label">${label}</span><span class="field-box"><input type="number" step="any" data-cfield="${key}" value="${value ?? ''}"><span class="field-unit">${unit}</span></span></label>`;
const option = (key, name, current) =>
  `<option value="${key}" ${key === current ? 'selected' : ''}>${name}</option>`;
const select = (label, key, options) =>
  `<label class="field"><span class="field-label">${label}</span><span class="field-box"><select data-cselect="${key}">${options}</select></span></label>`;
const panel = (title, body) =>
  `<section class="panel"><div class="panel-header"><h2>${title}</h2></div><div class="inspector-content fields">${body}</div></section>`;
const legend = '<div class="legend cavity-legend"><span>T · Tangential</span><span>S · Sagittal</span></div>';
const tiltPlanes = { T: 'Horizontal (T)', S: 'Vertical (S)' };

function plot(
  series,
  { xmin, xmax, ymin, ymax, xlabel, ylabel, stableBand = false, regions = [], waists = [], stations = [] },
) {
  const x = (v) => 72 + (560 * (v - xmin)) / (xmax - xmin),
    y = (v) => 195 - (164 * (v - ymin)) / (ymax - ymin);
  const ticks = Array.from({ length: 5 }, (_, i) => i / 4);
  return `<svg class="cavity-plot" viewBox="0 0 655 240" role="img" aria-label="${ylabel} against ${xlabel}">
    <text x="12" y="16">${ylabel}</text>
    ${regions.map(({ start, end, n, type }) => `<rect x="${x(start)}" y="31" width="${x(end) - x(start)}" height="164" fill="var(--bench-glass)" opacity=".18"><title>${cavityTypes[type]} · ${fmt(start)}–${fmt(end)} mm · n = ${fmt(n)}</title></rect>`).join('')}
    ${stableBand ? `<rect x="72" y="${y(1)}" width="560" height="${y(-1) - y(1)}" fill="var(--accent)" opacity=".12"/>` : ''}
    ${ticks.map((t) => `<line x1="72" x2="632" y1="${y(ymin + t * (ymax - ymin))}" y2="${y(ymin + t * (ymax - ymin))}" stroke="var(--line)"/><text x="66" y="${y(ymin + t * (ymax - ymin)) + 4}" text-anchor="end">${fmt(ymin + t * (ymax - ymin))}</text><text x="${72 + t * 560}" y="214" text-anchor="middle">${fmt(xmin + t * (xmax - xmin))}</text>`).join('')}
    ${series
      .map((points, i) => {
        let move = true;
        const d = [];
        for (const [z, v] of points) {
          if (!Number.isFinite(v)) {
            move = true;
            continue;
          }
          d.push((move ? 'M' : 'L') + x(z).toFixed(2) + ' ' + y(v).toFixed(2));
          move = false;
        }
        return `<path d="${d.join(' ')}" fill="none" stroke="var(--${i ? 'violet' : 'accent'})" stroke-width="2.3" ${i ? 'stroke-dasharray="6 3"' : ''}/>`;
      })
      .join('')}
    ${stations.map((s) => `<line x1="${x(s.z)}" x2="${x(s.z)}" y1="31" y2="195" stroke="var(--bench-axis)" stroke-dasharray="2 5" opacity=".6"><title>${opticName(s)} · ${fmt(s.z)} mm</title></line>`).join('')}
    ${waists.flatMap((list, i) => list.map((w) => `<circle cx="${x(w.z)}" cy="${y(w.w)}" r="3.5" fill="var(--panel)" stroke="var(--${i ? 'violet' : 'accent'})" stroke-width="2"><title>${axes[i]} waist · ${fmt(w.w)} µm at ${fmt(w.z)} mm</title></circle>`)).join('')}
    <text x="352" y="235" text-anchor="middle">${xlabel}</text></svg>`;
}

function mediumReadings(regions) {
  if (!regions.length) return '';
  return `<table class="aberration-table cavity-media">
    <caption>Beam radii at each material midpoint</caption>
    <thead><tr><th scope="col">Optic · span (mm)</th><th scope="col">Index n</th>
      <th scope="col">T (µm)</th><th scope="col">S (µm)</th></tr></thead>
    <tbody>${regions
      .map(
        ({ start, end, n, type, midpointRadii }) => `<tr>
      <th scope="row">${cavityTypes[type]} · ${fmt(start)}–${fmt(end)}</th>
      <td>${fmt(n)}</td><td>${fmt(midpointRadii.T)}</td><td>${fmt(midpointRadii.S)}</td></tr>`,
      )
      .join('')}
    </tbody>
  </table>`;
}

export function createCavityView(root) {
  let model = linkCavity(defaultCavity()),
    selected = 1,
    mapIndex = 2,
    probeZ = 100,
    mapMin = 100,
    mapMax = 600,
    page = 'bench',
    view = 'w',
    notice = '';
  const travel = new Map();
  const target = { z: 100, T: 200, S: null, dz: 1, dw: 2, keepPlanes: true };
  const get = (id) => root.querySelector('#' + id);
  let solution, proposal, previous, guidance = '', reference = false;
  const variables = () => [...travel].map(([index, bounds]) => ({ index, ...bounds }));

  function clearDesign() {
    reference = false;
    proposal = previous = null;
    guidance = notice = '';
  }

  function refold(next) {
    // Vertices are indexed by mirror order. A new mirror sequence needs a
    // new fold, including any parked ring that no longer has the right IDs.
    const trial = { ...next };
    delete trial.layout;
    delete trial.ringLayout;
    return linkCavity(trial);
  }

  function verified(next) {
    if (!next) return false;
    const r = solveCavity(next, false, NaN, { benchOnly: true, checkLayout: true });
    return !r.geometry.error && !r.error && axes.every((a) => r.axes[a].stable);
  }

  // The list is ordered by position, but the inspector, fit bounds and
  // stability scan refer to indices in the original prescription.
  function replaceModel(next, removed) {
    if (removed.length || next.elements.length !== model.elements.length) {
      const kept = model.elements.map((_, i) => i).filter((i) => !removed.includes(i));
      // Reinstated mirrors may precede a later addition in the saved array.
      // Keep fit bounds, selection and the scan on the corresponding optic.
      if (model.trip === 'ring' && next.trip === 'standing') {
        next.elements.forEach((e, i) => {
          if (e.role && !model.elements.some((o) => isCavityMirror(o) && o.z === e.z))
            kept.splice(i, 0, null);
        });
      }
      const shared = kept.filter((j) => j != null);
      const remap = (i) => {
        if (kept.includes(i)) return kept.indexOf(i);
        if (!shared.length || !model.elements[i]) return 0;
        const distance = (j) => Math.abs(model.elements[j].z - model.elements[i].z);
        const nearest = shared.reduce((best, j) => distance(j) < distance(best) ? j : best);
        return kept.indexOf(nearest);
      };
      selected = remap(selected);
      mapIndex = remap(mapIndex);
      const bounds = new Map(travel);
      travel.clear();
      kept.forEach((old, i) => { if (bounds.has(old)) travel.set(i, bounds.get(old)); });
    }
    model = next;
  }

  function targetLocation(layout) {
    if (target.z > layout.length) return 'outside the path';
    const rows = cavityStations(layout);
    const plate = rows.find(({o}) => isCavityPlate(o) && target.z >= o.z &&
      target.z <= o.z + cavityPlate(o, layout.wavelength).length);
    if (plate) return `inside optic ${plate.i+1}`;
    const before = rows.filter(({o}) => o.z <= target.z).at(-1) ?? rows.at(-1);
    const after = rows.find(({o}) => o.z >= target.z) ?? rows[0];
    if (!before || !after) return 'in air';
    return before.i === after.i ? `at optic ${before.i+1}` : `between optics ${before.i+1} and ${after.i+1}`;
  }

  function focusHint() {
    const axis = target.T != null ? 'T' : 'S';
    const radius = target[axis];
    if (!(radius > 0)) return 'Enter a positive waist radius on at least one axis.';
    const zr = Math.PI * radius ** 2 / model.wavelength;
    const base = `At ${fmt(model.wavelength)} nm, a ${fmt(radius)} µm ${axis} waist in air has a Rayleigh range of ${fmt(zr)} mm. `;
    if (model.trip === 'ring') return base +
      'Start with two concave mirrors and flat folds. The full return distance and incidence angles affect both axes. If the fit misses, try different spacing or allow curved folds.';
    const ends = model.elements.filter((e) => e.role);
    if (model.elements.length !== 2 || ends.length !== 2 || ends.some((e) => e.angle || !['mirror','flat'].includes(e.type)))
      return base + 'Spacing and curvature set the focus. Lenses, crystals and tilted mirrors can shift the two waists apart.';
    const g = ends.reduce((v,e) => v * (e.type === 'flat' ? 1 : 1 - model.length / e.radius), 1);
    const equal = ends.every((e) => e.type === 'mirror' && e.radius === ends[0].radius && e.radius > 0);
    const range = equal ? `For this equal pair use L below ${fmt(2*ends[0].radius)} mm, avoiding the degenerate confocal point at ${fmt(ends[0].radius)} mm. ` : '';
    return base + range + `Current g₁g₂ = ${fmt(g)}. ` + (g > 0 && g < 1 ?
      'A stable cavity may still miss the requested waist.' :
      'This spacing and curvature do not give a unique stable mode. Change the spacing or mirror radii.') +
      ' For a waist a distance d from a mirror, its required radius is d + zR²/d. At the waist use a flat mirror.';
  }

  function showDesign() {
    const invalid = solution.geometry.error || solution.opticalError;
    const unstable = !invalid && axes.some((a) => !solution.axes[a].matrixStable);
    const action = (id, name) => `<button class="button compact" data-caction="${id}">${name}</button>`;
    let message = '';
    get('c-checks').innerHTML = cavityChecks(solution);
    if (proposal) {
      const result = solveCavity(proposal, false, NaN, { benchOnly: true, checkLayout: true });
      const changes = proposal.elements.flatMap((e, i) => {
        const old = reference ? null : model.elements[i];
        const edits = [];
        if (old?.type !== e.type) edits.push(opticName(e));
        if (old?.z !== e.z) edits.push('z = ' + fmt(e.z) + ' mm');
        if (isCavityMirror(e) && e.type !== 'flat' && (old?.type !== e.type || old.radius !== e.radius))
          edits.push('R = ' + fmt(e.radius) + ' mm');
        if (isCavityMirror(e) && old?.angle !== e.angle) edits.push(fmt(e.angle) + '° incidence');
        if (isCavityPlate(e) && old?.plane !== e.plane) edits.push('Incidence plane ' + e.plane);
        if (e.type === 'lens' && old?.focal !== e.focal) edits.push('f = ' + fmt(e.focal) + ' mm');
        return edits.length ? [`${i+1} · ${edits.join(', ')}`] : [];
      });
      if (proposal.length !== model.length) {
        changes.unshift(`${proposal.trip === 'ring' ? 'Perimeter' : 'One-way length'} = ${fmt(proposal.length)} mm`);
        const rows = cavityStations(proposal);
        for (const row of rows) {
          if (row.spacing != null) changes.push(`Optic ${row.from+1} → ${row.i+1} · ${fmt(row.spacing)} mm`);
        }
      }
      const waists = axes.map((a) => a + ' ' + (result.axes[a].waists.map((w) =>
        fmt(w.w) + ' µm at ' + fmt(w.z) + ' mm').join(', ') || 'no waist on path'));
      const ready = !result.geometry.error && !result.error && axes.every((a) => result.axes[a].stable);
      message = `<strong>Preview · ${guidance}</strong><div class="c-checks">${cavityChecks(result)}</div>
        ${foldDiagram(proposal, result)}${changes.join('<br>') || 'Current settings already match.'}
        ${ready ? '<br>' + waists.join('<br>') : ''}
        <div>${ready ? action('apply', 'Apply changes') : ''} ${action('cancel', 'Cancel')}</div>`;
    } else {
      if (solution.geometry.mismatch)
        message += '<div>' + action('sync', 'Use 2D angles') + ' ' + action('layout', 'Edit 2D path') + '</div>';
      else if (solution.geometry.review)
        message += '<div>' + action('layout', 'Review rebuilt 2D path') + '</div>';
      if (unstable) {
        message += '<div>' + action('stable', travel.size ? 'Find stable positions' : 'Find stable design') + '</div>';
        message += travel.size ? 'Only checked optics move within their bounds.' :
          'Search positions and optical powers. Review changes before applying.';
      }
      if (guidance) message += '<div>' + guidance + '</div>';
      if (unstable && !travel.size && guidance)
        message += '<div>' + action('reference', 'Preview stable replacement') + '</div>';
      if (previous && !previous.removed) message += '<div>' + action('undo', 'Undo design') + '</div>';
      if (previous?.removed && page !== 'bench') message += removalNotice();
    }
    get('c-design').innerHTML = message + (proposal || page !== 'bench' ? '' : foldDiagram(model, solution));
  }

  function largestGap() {
    let edge = 0, gap = 0, position = null;
    const sorted = [...model.elements].sort((a,b) => a.z - b.z);
    for (const e of [...sorted, { z: model.length }]) {
      const end = Math.min(e.z, model.length);
      if (end - edge > gap) {
        gap = end - edge;
        position = edge + gap / 2;
      }
      edge = Math.max(edge, e.z + (isCavityPlate(e) ? cavityPlate(e, model.wavelength).length || 0 : 0));
    }
    return position;
  }

  const bench = createCavityBench({
    onSelect(index) {
      selectOptic(index);
      return model.elements[index].z;
    },
    onMove(index, z) {
      const optic = model.elements[index];
      const next = model.trip === 'ring' ? Math.max(0, Math.min(model.length, z)) : z;
      if (next === optic.z || optic.role === 'start') return;
      const trial = moveOptics(model, new Map([[index, next]]));
      if (!trial) return;
      model = !trial.layout && isCavityMirror(optic) ? linkCavity(trial) : trial;
      clearDesign();
      updatePositionFields();
      get('c-fit-result').textContent = '';
      output(false);
    },
    onMoveEnd() {
      output();
    },
  });
  const observer = new ResizeObserver(() => {
    if (solution && bench.svg.clientWidth) bench.draw(model, solution, selected, travel, page === 'waist' ? target.z : null);
  });
  observer.observe(bench.svg);

  function foldDiagram(layout, result) {
    const { points, error, mismatch } = result.geometry;
    if (!points || (error && !mismatch)) return '';
    const mirrors = cavityStations(layout).filter(({o}) => isCavityMirror(o));
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
    const scale = Math.min(196/Math.max(1,width),100/Math.max(1,height));
    const h = Math.max(50, height*scale + 40);
    const positions = points.map((p) => [25 + (p.x-Math.min(...xs))*scale, h/2 + (Math.min(...ys)+height/2-p.y)*scale]);
    return `<div class="ring-fold"><svg viewBox="0 0 250 ${h}" aria-label="2D mirror positions in optical order" role="img">
      <path d="M${positions.join(' L')}${layout.trip === 'ring' ? 'Z' : ''}" stroke="var(--accent)" stroke-width="2" fill="none"/>
      ${positions.map(([x,y],i) => `<circle cx="${x}" cy="${y}" r="5" ${mirrors[i].o.role ? `data-endpoint="${mirrors[i].o.role}"` : ''} fill="var(--endpoint, var(--violet))"/><text x="${x+8}" y="${y-6}" fill="currentColor">${mirrors[i].i+1}</text>`).join('')}</svg>
      <p class="help">${mismatch ? '2D path · Check angles' : 'Linked 2D path'}<br>Numbers match the optics list.</p></div>`;
  }

  function settings() {
    const added = model.elements.filter((o) => o.standingOnly).map((o) => o.role);
    const note = model.standingMirrors?.end ? 'Your end mirror settings are saved for standing-wave mode.'
      : added.length === 2 ? 'The added start and end mirrors are used only in standing-wave mode.'
      : added.length ? `The added ${added[0]} mirror is used only in standing-wave mode.` : '';
    return `<div class="cavity-settings-grid">
      ${field('Target vacuum wavelength', 'wavelength', model.wavelength, 'nm')}
      ${select('Round trip', 'trip', option('standing', 'Standing wave', model.trip) + option('ring', 'Ring', model.trip))}
      ${field(model.trip === 'ring' ? 'Ring perimeter' : 'One-way length', 'length', model.length, 'mm')}
      ${field('Preview launch waist', 'seed', model.seed, 'µm')}
      </div><div class="ring-choices"><strong>Preview a layout</strong>
      <button class="button compact" data-caction="triangle">3-mirror ring</button>
      <button class="button compact" data-caction="bowtie">4-mirror bow tie</button></div>
      <p class="help">The target wavelength drives the two-axis Gaussian ABCD calculation and material dispersion.
      ${model.trip === 'ring' ? 'Include the return leg in the ring perimeter.' : 'The start mirror stays at 0 mm. Moving the end mirror sets the one-way length.'} ${note}</p>
      <p class="help">Moving or adding mirrors updates the 2D path and incidence angles. Check the fold in 2D before placing mounts.</p>`;
  }

  function plateDetails(o) {
    const p = cavityPlate(o, model.wavelength);
    if (p.error) return `${cavityMaterials[o.material]} · ${p.error}`;
    const base = `${cavityMaterials[o.material]} · n(${fmt(model.wavelength)} nm) = ${fmt(p.n)}
      · ${tiltPlanes[p.plane]} · ${fmt(p.incidence)}° incidence · ${fmt(p.refraction)}° inside`;
    if (o.type === 'brewster') {
      return `${base} · ${o.cut == null ? 'Ideal cut' : 'Fixed cut'} ${fmt(p.refraction)}°
        (face normal to rod axis) · θ<sub>B</sub> ${fmt(p.brewster)}° · ${fmt(p.length)} mm in crystal`;
    }
    return `${base} · ${o.type === 'window' ? fmt(o.length) + ' mm normal thickness · ' : ''}${fmt(p.length)} mm in material`;
  }

  function removalNotice() {
    return `<div class="c-removal" role="status">Removed ${previous.removed}
      <button type="button" class="button compact" data-caction="undo">Undo removal</button></div>`;
  }

  function opticsList(layout = model, active = selected, preview = false) {
    const tag = preview ? 'div' : 'button';
    const missing = preview ? [] : missingEndpoints(layout);
    const restore = (role) => missing.includes(role)
      ? `<button type="button" class="button compact c-restore" data-endpoint="${role}" data-caction="${role}">${icon('plus', 16)} Add ${role} mirror</button>`
      : '';
    const rows = cavityStations(layout)
        .map(({ o, i, spacing, from, returning }) => {
          const relative = spacing == null ? (o.z === 0 ? 'Path origin' : 'First optic') :
            `${returning ? 'Return · ' : ''}${fmt(spacing)} mm from optic ${from + 1}`;
          const plate = isCavityPlate(o);
          const details = plate
            ? plateDetails(o)
            : o.type === 'lens'
              ? `f = ${fmt(o.focal)} mm`
              : o.type === 'flat'
                ? `${fmt(o.angle)}° incidence`
                : `R = ${fmt(o.radius)} mm · ${fmt(o.angle)}° incidence`;
          const name = opticName(o);
          const remove = `Remove optic ${i + 1} · ${name} at ${fmt(o.z)} mm`;
          const control = preview ? '' : o.role
            ? '<span class="c-required" title="Required in a standing-wave cavity">Required</span>'
            : `<button type="button" class="button quiet c-remove" data-caction="remove" data-index="${i}" aria-label="${remove}" title="${remove}">${icon('trash', 16)}<span>Remove</span></button>`;
          return `<div class="optic-row ${active === i ? 'active' : ''}" ${o.role ? `data-endpoint="${o.role}"` : ''}><${tag} class="optic-link"
        ${preview ? '' : `type="button" data-coptic="${i}" aria-pressed="${active === i}"`}>
        <span class="optic-symbol">${icon(plate ? 'window' : isCavityMirror(o) ? 'mirror' : 'lens', 17)}</span>
        <span><strong>${i + 1} · ${name}</strong><small>${details}</small><small class="c-spacing">${relative}</small></span>
        <span class="optic-position">z = ${fmt(o.z)} mm</span></${tag}>${control}</div>`;
        })
        .join('');
    const notice = !preview && page === 'bench' && previous?.removed ? removalNotice() : '';
    return notice + (restore('start') + rows + restore('end') || '<p class="help">Add an optic to start building the cavity.</p>');
  }

  function editor() {
    const e = model.elements[selected];
    const types = Object.keys(cavityTypes).filter((type) => !e?.role || isCavityMirror({ type }));
    return `${e ? `<strong ${e.role ? `data-endpoint="${e.role}"` : ''}>${selected + 1} · ${opticName(e)}</strong>` : '<p class="help">Select an optic on the bench or in the list.</p>'}
      ${
        e
          ? `${select(e.role ? 'Mirror shape' : 'Element type', 'type', types.map((type) => option(type, opticName({ type, role: e.role }), e.type)).join(''))}
      ${e.role === 'start' ? '<p class="help">Fixed at 0 mm. The beam returns at normal incidence (0°).</p>'
        : e.role === 'end' ? '<p class="help">Sets the one-way length. The beam returns at normal incidence (0°).</p>'
        : isCavityMirror(e) ? `<p class="help">${e.type === 'flat' ? 'A plane mirror redirects the beam without focusing it. ' : ''}Move mirrors in 2D to change the fold. A manually entered angle is checked against that path.</p>` : ''}
      ${isStandingOnly(e) ? '<p class="help">This mirror closes the standing-wave path. Its settings are kept separately when you switch to a ring.</p>' : ''}
      <div class="field-grid">${e.role === 'start' ? '' : field('Position', 'z', e.z, 'mm')}
      ${['mirror', 'cylinderT', 'cylinderS'].includes(e.type) ? field('Radius (+ concave)', 'radius', e.radius, 'mm') : ''}
      ${(isCavityMirror(e) && !e.role) || ['crystal', 'window'].includes(e.type) ? field('Incidence from normal', 'angle', isCavityMirror(e) ? +e.angle.toFixed(7) : e.angle, '°') : ''}
      ${e.type === 'lens' ? field('Focal length', 'focal', e.focal, 'mm') : ''}
      ${
        isCavityPlate(e)
          ? field(
              e.type === 'window' ? 'Normal thickness' : 'Internal path length',
              'opticLength',
              e.length,
              'mm',
            ) +
            (e.material === 'custom' ? field('Refractive index', 'index', e.index) : '') +
            (e.type === 'brewster' ? field('Fixed cut from normal to rod axis', 'cut', e.cut, '°') : '')
          : ''
      }</div>
      ${
        isCavityPlate(e)
          ? select(
              'Material',
              'material',
              Object.entries(cavityMaterials)
                .map(([k, label]) => option(k, label, e.material))
                .join(''),
            ) +
            select(
              'Incidence plane',
              'plane',
              Object.entries(tiltPlanes)
                .map(([k, label]) => option(k, label, e.plane))
                .join(''),
            )
          : ''
      }
      ${e.type === 'brewster' ? '<p class="help">Leave the cut blank for ideal Brewster incidence at the target wavelength. A fixed cut keeps the internal ray along the rod axis. The face normal and ray define the plane of incidence.</p>' : ''}`
          : ''
      }
      ${e && !e.role ? '<div><button class="button quiet" data-caction="remove">Remove optic</button></div>' : ''}`;
  }
  function fitFields() {
    return `<div class="field-grid">${field('Target bench position', 'target-z', target.z, 'mm')}${field('Position tolerance', 'target-dz', target.dz, 'mm')}
      ${field('T waist radius', 'target-T', target.T, 'µm')}${field('S waist radius', 'target-S', target.S, 'µm')}${field('Radius tolerance', 'target-dw', target.dw, 'µm')}</div>
      <p class="help">The dashed line marks the target. Leave one axis blank to fit only the other.</p>
      <p class="help" id="c-hint"></p>
      ${model.trip === 'standing' ? `<button class="button" data-caction="design">Calculate end mirrors</button>
      <p class="help">Keep positions fixed. Preview spherical or plane mirrors at both ends to match the requested waist.</p>` :
        `<button class="button" data-caction="design">Calculate ring mirrors</button>
        <label class="display-option"><input type="checkbox" data-keep-planes ${target.keepPlanes ? 'checked' : ''}>Keep plane mirrors flat</label>
        <p class="help">Keep all positions and angles fixed. Try spherical or plane replacements on up to four mirrors. Target position follows the unfolded circuit from zero.</p>`}
      <button class="button" data-caction="spacing">Suggest mirrors and spacing</button>
      <p class="help">Preview a redesign at the requested z. This can change the entire layout and ignores travel limits.</p>
      <strong>Fit with existing optics</strong>
      <p class="help">Check movable optics and set travel bounds in mm.</p>
      ${model.elements
        .map((o, i) => {
          const fixed = o.role === 'start';
          if (fixed) travel.delete(i);
          const v = travel.get(i);
          return `<div class="fit-variable"><label class="display-option"><input type="checkbox" data-move="${i}" ${fixed ? 'disabled' : ''} ${v ? 'checked' : ''}>${i + 1} · ${opticName(o)}${fixed ? ' · path origin' : ''}</label>
        ${v ? `<div class="field-grid">${field('Minimum', 'min-' + i, v.min, 'mm')}${field('Maximum', 'max-' + i, v.max, 'mm')}</div>` : ''}</div>`;
        })
        .join('')}
      <button class="button primary" data-caction="fit">Fit cavity waist</button><div id="c-fit-result" role="status"></div>`;
  }
  function updatePositionFields() {
    const length = root.querySelector('[data-cfield="length"]');
    const position = root.querySelector('[data-cfield="z"]');
    const angle = root.querySelector('[data-cfield="angle"]');
    if (angle && isCavityMirror(model.elements[selected]))
      angle.value = +model.elements[selected].angle.toFixed(7);
    length.value = model.length;
    if (position) {
      position.value = model.elements[selected].z;
      position.setCustomValidity('');
    }
    const scan = root.querySelector('[data-cselect="mapIndex"]');
    model.elements.forEach((optic, i) => {
      scan.options[i].textContent = `${i + 1} · ${opticName(optic)} (${fmt(optic.z)} mm)`;
    });
  }

  function selectOptic(index) {
    if (selected === index) return;
    selected = index;
    get('c-editor').innerHTML = editor();
    get('c-optics-list').innerHTML = opticsList();
    if (solution) bench.draw(model, solution, selected, travel, page === 'waist' ? target.z : null);
  }

  function output(updateMap = true) {
    const result = solveCavity(model, true, probeZ, { benchOnly: true });
    solution = result;
    showDesign();
    bench.draw(model, result, selected, travel, page === 'waist' ? target.z : null);
    const leg = returnLeg(model);
    get('c-return').hidden = !leg;
    get('c-return').innerHTML = leg ? `<span>Return · optic ${leg.last+1} → ${leg.first+1} · ${fmt(leg.length)} mm</span>
      <button class="button compact" data-caction="midpoint">Target midpoint</button>` : '';
    get('c-hint').textContent = focusHint();
    get('c-optics-list').innerHTML = opticsList();
    get('c-wavelength').textContent = `${fmt(model.wavelength)} nm`;
    const unstable = axes.filter((a) => !result.axes[a].stable);
    get('c-bench-note').textContent = unstable.length
      ? 'Launch preview on ' + unstable.join(' and ') : 'Drag an optic to move it';
    const regions = result.regions;
    const probe = result.axes.T.probe;
    get('c-probe-result').textContent = probe
      ? (probe.medium ? cavityTypes[probe.medium] + ' · ' : '') +
        'n = ' +
        fmt(probe.n) +
        ' · ' +
        axes
          .map((axis) => {
            const { w, curvature } = result.axes[axis].probe;
            const radius = Math.abs(curvature) < 1e-14 ? '∞' : fmt(1 / curvature) + ' mm';
            return axis + ' beam radius = ' + fmt(w) + ' µm, R = ' + radius;
          })
          .join(' · ')
      : 'Choose a position within the displayed path.';
    const series = axes.map((a) => result.axes[a].samples.map((p) => [p.z, p[view]]));
    const values = series
      .flat()
      .map((p) => p[1])
      .filter(Number.isFinite);
    let ymin = 0,
      ymax = 0;
    for (const value of values) {
      ymin = Math.min(ymin, value);
      ymax = Math.max(ymax, value);
    }
    get('c-propagation').innerHTML =
      `<p class="fit-status">${unstable.length
        ? `Launch preview · ${model.seed} µm waist on ${unstable.join(' and ')}. ${!result.traceAvailable ? 'The preview continues in air after the last usable optic.' : ''}`
        : 'Stable resonator on both axes'}</p>
      ${legend}${plot(series, { xmin: 0, xmax: model.length, ymin: ymin * 1.05, ymax: ymax * 1.05 || (ymin ? 0 : 1), xlabel: 'Bench position (mm)', ylabel: view === 'w' ? 'Beam radius w (µm)' : 'Wavefront curvature 1/R (mm⁻¹)', regions, stations: result.stations, waists: view === 'w' ? axes.map((a) => result.axes[a].waists) : [] })}
      <p class="help">${view === 'w' ? 'Radius is measured at 1/e² intensity.' : 'Zero curvature is a plane wavefront. Positive curvature indicates divergence.'}</p>`;
    get('c-materials').innerHTML = mediumReadings(regions);
    get('c-waists').innerHTML = axes
      .map((a) => {
        const r = result.axes[a];
        return `<div><strong>${a} · ${r.stable ? 'Cavity' : 'Preview'} waists (${r.waists.length})</strong><p class="help">${r.waists.length ? r.waists.map((w) => `${fmt(w.w)} µm at ${fmt(w.z)} mm · n = ${fmt(w.n)}`).join('<br>') : 'No waist along this path.'}</p></div>`;
      })
      .join('');
    if (!updateMap || page !== 'stability') return;
    const sweep = [[], []];
    if (mapMax > mapMin && model.elements[mapIndex])
      for (let i = 0; i <= 120; i++) {
        const z = mapMin + ((mapMax - mapMin) * i) / 120;
        const trial = moveOptics(model, new Map([[mapIndex, z]]));
        const r = trial && solveCavity(trial, false, NaN, { checkLayout: true });
        axes.forEach((a, j) => sweep[j].push([z, !r || r.error || r.geometry.error ? NaN : r.axes[a].trace]));
      }
    const traces = sweep
      .flat()
      .map((p) => Math.abs(p[1]))
      .filter(Number.isFinite);
    const limit = Math.max(1.25, ...traces) * 1.02;
    get('c-map').innerHTML =
      mapMax > mapMin && model.elements[mapIndex]
        ? legend +
          plot(sweep, {
            xmin: mapMin,
            xmax: mapMax,
            ymin: -limit,
            ymax: limit,
            xlabel: 'Scanned optic position (mm)',
            ylabel: 'Half trace (A + D)/2',
            stableBand: true,
          })
        : '<p class="help">Select an optic and enter increasing scan limits.</p>';
    get('c-trace').textContent = (result.geometry.error && result.traceAvailable ? '1D only · ' : '') + axes
      .map((a) => a + ' = ' + (!result.traceAvailable ? '—' : fmt(result.axes[a].trace)))
      .join('   ·   ');
  }
  function render() {
    const pages = { bench: 'Bench', waist: 'Waist fit', beam: 'Propagation', stability: 'Stability' };
    root.dataset.page = page;
    root.innerHTML = `<nav class="c-pages" aria-label="Cavity tools">${Object.entries(pages).map(([id,title]) =>
      `<button class="button compact" data-page="${id}" aria-pressed="${page === id}">${title}</button>`).join('')}</nav>
      <div class="cavity-settings" ${page !== 'bench' ? 'hidden' : ''}>${panel('Cavity settings', settings())}</div>
      <div class="main-column">
      <section class="panel cavity-bench-panel"><div class="panel-header"><h2>Optical bench</h2><strong id="c-wavelength"></strong><button class="button compact primary" data-caction="layout">2D layout</button></div>
        <div id="c-bench"></div><div class="cavity-bench-caption"><span>Unfolded path (mm)</span><span id="c-bench-note"></span></div><div id="c-return"></div>
        <div class="c-checks" id="c-checks" role="status" aria-atomic="true"></div><div class="fit-status" id="c-design" role="status"></div></section>
      <section class="panel cavity-list-panel" ${page === 'bench' ? '' : 'hidden'}><div class="panel-header"><h2>Optical elements</h2><div><button class="button compact" data-caction="mirror">Add plane mirror</button> <button class="button primary compact" type="button" data-caction="add">${icon('plus', 14)} Add optic</button></div></div><div class="optic-list" id="c-optics-list"></div></section>
      <div class="fields" ${page === 'beam' ? '' : 'hidden'}>${panel('Beam propagation', `<p class="help">${model.trip === 'standing' ? 'Outward pass along the bench. Stability uses the full round trip.' : 'One circuit along the unfolded ring.'}</p>` + select('Plot', 'view', option('w', 'Beam radius', view) + option('curvature', 'Wavefront curvature', view)) + '<div id="c-propagation"></div><div id="c-materials"></div>' + field('Inspect bench position', 'probeZ', probeZ, 'mm') + '<p class="help" id="c-probe-result"></p>')}
      ${panel('Waists along the path', '<div id="c-waists" class="fields"></div>')}
      </div><div ${page === 'stability' ? '' : 'hidden'}>${panel(
        'Stability map',
        select(
          'Scanned optic',
          'mapIndex',
          model.elements.map((o, i) => option(i, `${i + 1} · ${opticName(o)}`, mapIndex)).join(''),
        ) +
          '<div class="field-grid">' +
          field('Scan from', 'mapMin', mapMin, 'mm') +
          field('Scan to', 'mapMax', mapMax, 'mm') +
          '</div><div id="c-map"></div><strong id="c-trace"></strong><p class="help">Both curves must lie strictly inside the shaded band (−1 to +1). Gaps indicate an invalid layout.</p>',
      )}</div></div>
      <div class="main-column cavity-inspector" ${['bench','waist'].includes(page) ? '' : 'hidden'}><div class="cavity-editor-panel" ${page === 'bench' ? '' : 'hidden'}>${panel('Element inspector', '<div id="c-editor" class="fields">' + editor() + '</div>')}</div><div ${page === 'waist' ? '' : 'hidden'}>${panel('Cavity waist fit', fitFields())}</div></div>`;
    get('c-bench').append(bench.svg);
    updatePositionFields();
    get('c-fit-result').textContent = notice;
    output();
  }
  root.addEventListener('change', ({ target: el }) => {
    const { cfield: k, cselect: s, move } = el.dataset;
    const v = el.valueAsNumber,
      e = model.elements[selected];
    const reject = (reason) => {
      if (['length', 'z', 'opticLength'].includes(k) || (k === 'angle' && isCavityMirror(e))) {
        get('c-checks').innerHTML = cavityChecks(null, reason + ' The bench still shows the previous values.');
        get('c-design').innerHTML = '';
        proposal = null;
      }
      el.setCustomValidity(reason);
      el.reportValidity();
    };
    if (el.dataset.keepPlanes !== undefined) target.keepPlanes = el.checked;
    else if (k?.startsWith('target-')) target[k.slice(7)] = Number.isFinite(v) ? v : null;
    else if (k?.startsWith('min-') || k?.startsWith('max-')) {
      const [key, index] = k.split('-');
      travel.get(+index)[key] = Number.isFinite(v) ? v : null;
    } else if (move !== undefined) {
      const i = +move,
        z = model.elements[i].z;
      if (el.checked) travel.set(i, { min: Math.max(0, z - model.length / 5), max: z + model.length / 5 });
      else travel.delete(i);
    } else if (s === 'trip') {
      let next;
      try {
        next = linkCavity(changeCavityTrip(model, el.value), { refold: true });
      } catch (err) {
        el.value = model.trip;
        el.setCustomValidity(err.message);
        el.reportValidity();
        return;
      }
      const removed = model.elements.flatMap((o, i) => isStandingOnly(o) && next.trip === 'ring' ? [i] : []);
      replaceModel(next, removed);
      clearDesign();
      render();
      root.querySelector('[data-cselect="trip"]').focus({ preventScroll: true });
      return;
    } else if (s === 'type') {
      const next = el.value;
      if (model.trip === 'standing' && !e.role && isCavityMirror({ type: next }) &&
          (e.z <= 0 || e.z >= model.length)) {
        el.value = e.type;
        el.setCustomValidity('Move this optic between the endpoints before changing it to a cavity mirror.');
        el.reportValidity();
        return;
      }
      if (isCavityMirror(e) && isCavityMirror({ type: next })) e.type = next;
      else if (['crystal', 'brewster'].includes(e.type) && ['crystal', 'brewster'].includes(next)) e.type = next;
      else {
        model.elements[selected] = cavityOptic(next, e.z);
        if (isCavityMirror(e) || isCavityMirror(model.elements[selected])) model = refold(model);
      }
    } else if (s === 'material' || s === 'plane') e[s] = el.value;
    else if (s === 'view') view = el.value;
    else if (s === 'mapIndex') mapIndex = +el.value;
    else if (k) {
      const automaticCut = k === 'cut' && !el.validity.badInput && el.value === '';
      if (!Number.isFinite(v) && !automaticCut) {
        return reject('Enter a finite number.');
      }
      if (k === 'probeZ') probeZ = v;
      else if (k === 'mapMin') mapMin = v;
      else if (k === 'mapMax') mapMax = v;
      else {
        let trial = { ...model, elements: model.elements.map((o) => ({ ...o })) };
        if (k === 'length') {
          const end = model.elements.findIndex((o) => o.role === 'end');
          if (end === -1) trial.length = v;
          else trial = moveOptics(model, new Map([[end, v]]));
        } else if (k === 'seed' || k === 'wavelength') trial[k] = v;
        else if (k === 'z') trial = moveOptics(model, new Map([[selected, v]]));
        else trial.elements[selected][k === 'opticLength' ? 'length' : k] = automaticCut ? null : v;
        try {
          if (k === 'angle' && isCavityMirror(e) && Math.abs(v) >= 90)
            throw Error('Mirror incidence must be below 90° in magnitude.');
          if (k === 'length' && v <= 0) throw Error('Enter a positive path length.');
          if (!trial) throw Error('Keep optics inside the cavity and cavity mirrors strictly between the endpoints.');
          model = readCavity(trial);
          if (k === 'length' || (k === 'z' && isCavityMirror(e) && !model.layout)) model = linkCavity(model);
        } catch (err) {
          return reject(err.message);
        }
      }
    } else return;
    clearDesign();
    if (!k) {
      render();
      return;
    }
    get('c-fit-result').textContent = '';
    if (k.startsWith('target-')) {
      showDesign();
      get('c-hint').textContent = focusHint();
      bench.draw(model, solution, selected, travel, target.z);
      return;
    }
    if (k.startsWith('min-') || k.startsWith('max-')) return showDesign();
    updatePositionFields();
    output();
  });
  root.addEventListener('input', ({ target: el }) => el.setCustomValidity?.(''));
  root.addEventListener('click', ({ target: el }) => {
    const button = el.closest('button');
    if (button?.dataset.coptic != null) {
      const index = Number(button.dataset.coptic);
      selectOptic(index);
      get('c-optics-list').querySelector(`[data-coptic="${index}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (button?.dataset.page) {
      page = button.dataset.page;
      render();
      return;
    }
    const action = button?.dataset.caction;
    if (action === 'midpoint') {
      target.z = returnLeg(model).midpoint;
      page = 'waist';
      clearDesign();
      render();
      return;
    }
    if (!action) return;
    const invalid = root.querySelector('input:invalid');
    if (['fit', 'spacing', 'stable', 'apply', 'design', 'rotate', 'layout'].includes(action) && invalid) {
      invalid.reportValidity();
      return;
    }
    if (action === 'sync' && solution.geometry.mismatch) {
      clearDesign();
      previous = { model, selected, mapIndex };
      model = linkCavity(model);
      guidance = 'All mirror angles now follow the 2D path.';
      render();
      return;
    }
    if (['fit', 'spacing', 'stable', 'design', 'rotate'].includes(action) &&
        (solution.geometry.error || solution.opticalError)) {
      proposal = null;
      guidance = solution.geometry.error ? 'Resolve the geometry error before fitting the cavity.'
        : 'Correct the optical data before fitting the cavity.';
      showDesign();
      get('c-checks').scrollIntoView({ block: 'nearest' });
      return;
    }
    if (action === 'layout') {
      try {
        openLayout(model, selected, (trial, index) => {
          clearDesign();
          previous = { model, selected, mapIndex, bounds: new Map(travel), mapMin, mapMax };
          travel.clear();
          model = trial;
          selected = mapIndex = index;
          mapMin = 0;
          mapMax = trial.length * (trial.trip === 'standing' ? 2 : 1);
          guidance = '2D layout applied. Travel bounds cleared for the new path.';
          render();
        }, opticsList);
      } catch (err) {
        guidance = solution.geometry.error ? 'Adjust the path on the bench before opening the 2D layout.' : err.message;
        showDesign();
        get('c-checks').scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (['spacing', 'stable', 'design', 'reference', 'rotate', 'triangle', 'bowtie'].includes(action)) {
      const preset = action === 'triangle' || action === 'bowtie';
      reference = preset || action === 'reference';
      proposal = null;
      try {
        if (preset) {
          proposal = linkCavity(ringPreset(model, action));
          guidance = `Replace all optics with a ${action === 'triangle' ? 'triangular ring' : 'crossed bow tie'} · ${fmt(proposal.length)} mm perimeter. Keep wavelength and launch waist.`;
        } else if (reference) {
          proposal = referenceCavity(model);
          guidance = proposal ? 'Replace all optics with an empty-air reference cavity. Length and wavelength stay fixed.'
            : 'Use a finite physical cavity length and wavelength.';
        } else if (action === 'stable') {
          proposal = suggestStability(model, variables());
          guidance = proposal ? 'Suggested stable design' : travel.size
            ? 'No stable sample found. Widen travel or uncheck all optics to allow curvature changes.'
            : 'No repair found. Correct the path above or preview a separate reference cavity.';
        } else if (action === 'spacing') {
          proposal = suggestSpacing(model, target);
          guidance = proposal ? `Verified redesign · Target z = ${fmt(target.z)} mm ${targetLocation(proposal)}. ${targetLocation(proposal) !== targetLocation(model) ? 'Originally ' + targetLocation(model) + '. ' : ''}Travel limits are not applied.`
            : 'No verified spacing found. Try fitting one axis, changing the target position, or allowing curved folds.';
        } else if (action === 'rotate') {
          proposal = designWithPlateRotation(model, target);
          guidance = proposal ? 'Rotate the indicated plate by 90° and change mirror curvatures. Check polarization and alignment.'
            : 'No match found by rotating a single plate.';
        } else {
          proposal = designMirrors(model, target);
          guidance = proposal ? (model.trip === 'ring' ? 'Calculated ring mirrors' : 'Calculated end mirrors') : target.z > model.length
            ? 'Choose a waist position inside the cavity.'
            : model.trip === 'ring' && target.keepPlanes
              ? 'No match found at fixed spacing with plane folds. Try Suggest mirrors and spacing, or uncheck Keep plane mirrors flat.'
            : 'No calculated design passed both stability and waist checks. Try one axis, a different radius or moving optics to compensate for astigmatism.';
        }
        if (proposal && !verified(proposal)) {
          proposal = null;
          guidance = 'No candidate passed both the 2D geometry and stability checks.';
        }
      } catch (err) {
        proposal = null;
        guidance = err.message;
      }
      showDesign();
      if (action === 'design' && !proposal && !solution.error && target.z != null && target.z >= 0)
        get('c-design').insertAdjacentHTML('beforeend', '<div><button class="button compact" data-caction="spacing">Suggest mirrors and spacing</button></div>');
      if (action === 'design' && !proposal && !solution.error && target.z <= model.length &&
          model.elements.some(isCavityPlate))
        get('c-design').insertAdjacentHTML('beforeend', '<div><button class="button compact" data-caction="rotate">Try rotating a plate by 90°</button></div>');
      get('c-design').scrollIntoView({ block: 'nearest' });
      return;
    }
    if (action === 'cancel') {
      proposal = null;
      guidance = '';
      showDesign();
      return;
    }
    if (action === 'apply' && verified(proposal)) {
      previous = { model, selected, mapIndex, bounds: new Map(travel), mapMin, mapMax };
      const resized = proposal.length !== model.length;
      model = proposal;
      if (reference || resized) {
        travel.clear();
        selected = mapIndex = mapMin = 0;
        mapMax = model.length;
      }
      proposal = null;
      guidance = resized ? 'Design applied. Travel bounds cleared for the new path.' : 'Design applied.';
      notice = '';
      render();
      return;
    }
    if (action === 'undo' && previous) {
      const { removedIndex } = previous;
      if (previous.bounds) {
        travel.clear();
        previous.bounds.forEach((value, i) => travel.set(i, value));
        ({ mapMin, mapMax } = previous);
      }
      ({ model, selected, mapIndex } = previous);
      clearDesign();
      render();
      if (removedIndex != null)
        get('c-optics-list').querySelector(`[data-coptic="${removedIndex}"]`)?.focus({ preventScroll: true });
      return;
    }
    clearDesign();
    if (['add', 'mirror', 'start', 'end'].includes(action)) {
      if (['start', 'end'].includes(action) && !missingEndpoints(model).includes(action)) return;
      if (model.elements.length >= 60) {
        guidance = 'The cavity supports up to 60 optics. Remove an optic before adding another.';
        showDesign();
        return;
      }
      const gap = largestGap();
      if (action === 'mirror' && gap == null) {
        guidance = 'Leave an air gap for the new mirror.';
        showDesign();
        return;
      }
      const optic = action === 'mirror' ? cavityOptic('flat', gap) : action === 'add'
        ? cavityOptic('lens', model.length * 0.25)
        : standingEndpoint(action, model.length);
      const next = { ...model, elements: [...model.elements, optic] };
      if (isCavityMirror(optic)) {
        previous = { model, selected, mapIndex };
        model = refold(next);
        if (model.layout) guidance = 'New fold calculated. This is one possible layout. Review mirror positions and angles in 2D.';
      } else model = next;
      selected = model.elements.length - 1;
    } else if (action === 'remove') {
      const index = Number(button.dataset.index ?? selected);
      const optic = model.elements[index];
      if (!optic || optic.role) return;
      previous = { model, selected, mapIndex, bounds: new Map(travel), mapMin, mapMax,
        removedIndex: index, removed: `${opticName(optic)} at ${fmt(optic.z)} mm.` };
      const next = { ...model, elements: model.elements.filter((_, i) => i !== index) };
      replaceModel(isCavityMirror(optic) ? refold(next) : next, [index]);
      render();
      get('c-optics-list').querySelector('[data-caction="undo"]')?.focus({ preventScroll: true });
      return;
    } else if (action === 'fit') {
      try {
        const fit = fitCavity(model, variables(), target);
        if (verified(fit)) {
          previous = { model, selected, mapIndex };
          model = fit;
          notice = 'Waist fit applied to the cavity prescription.';
        } else
          notice = 'No match within these travel limits. Try Suggest mirrors and spacing for a redesign, or widen the travel bounds.';
      } catch (err) {
        notice = err.message;
      }
    }
    render();
  });
  return {
    render,
    model: () => model,
    load(raw) {
      page = 'bench';
      model = linkCavity(readCavity(raw), { keepAngles: true });
      selected = 0;
      mapIndex = Math.max(0, model.elements.length - 1);
      travel.clear();
      clearDesign();
      mapMin = 0;
      mapMax = 2 * model.length;
      render();
    },
  };
}
