import { returnLeg, cavityPlate, opticName, isCavityPlate, isCavityMirror } from './cavity.mjs';

const fmt = (value) => String(Number(value.toPrecision(5)));
const axisY = 76;
const margin = 30;

export function createCavityBench({ onSelect, onMove, onMoveEnd }) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'cavity-bench');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', 'Unfolded cavity bench. Drag an optic to change position or use arrow keys.');
  let layout;
  let drag;

  function draw(model, result, selected, travel, targetZ = null) {
    const focused = svg.contains(document.activeElement) ? document.activeElement.dataset.cbench : null;
    const elements = model.elements.map((optic, index) => {
      const plate = isCavityPlate(optic) ? cavityPlate(optic, model.wavelength) : null;
      return { optic, index, plate, end: optic.z + (plate?.length ?? 0) };
    });
    const domain = drag?.domain ?? [
      Math.min(0, ...elements.map((e) => e.optic.z)),
      Math.max(model.length, ...elements.map((e) => e.end)),
    ];
    const width = Math.max(220, svg.clientWidth || 660);
    const span = domain[1] - domain[0];
    const scale = (width - 2 * margin) / span;
    const x = (z) => margin + (z - domain[0]) * scale;
    layout = { domain, scale };
    svg.setAttribute('viewBox', `0 0 ${width} 142`);
    const tickCount = width < 380 ? 4 : 6;
    const labels = Array.from({ length: tickCount }, (_, index) => index / (tickCount - 1));
    const maxW = Math.max(
      1,
      ...['T', 'S'].flatMap((axis) =>
        result.axes[axis].samples.filter((p) => p.z <= model.length && Number.isFinite(p.w)).map((p) => p.w),
      ),
    );
    const envelopes = ['T', 'S']
      .map((axis) => {
        const samples = result.axes[axis].samples.filter(
          (p) => p.z >= domain[0] && p.z <= model.length && Number.isFinite(p.w),
        );
        return [1, -1]
          .map((sign) => {
            const points = samples.map(
              (p) => `${x(p.z).toFixed(2)},${(axisY + (sign * 27 * p.w) / maxW).toFixed(2)}`,
            );
            return `<polyline class="cavity-bench-beam ${axis === 'S' ? 'sagittal' : ''}" points="${points.join(' ')}"/>`;
          })
          .join('');
      })
      .join('');

    const leg = returnLeg(model);
    const returnBand = leg ? leg.spans.map(([a, b]) =>
      `<rect class="return-band" x="${x(a)}" y="46" width="${x(b)-x(a)}" height="62" rx="3">
        <title>Return from optic ${leg.last+1} to ${leg.first+1} · ${fmt(leg.length)} mm</title></rect>`
    ).join('') + `<g class="return-end" transform="translate(${x(model.length)},0)">
        <path d="M0 49V103"/><text y="38">${model.elements[leg.first].z === 0 ? '↻ '+(leg.first+1) : '↻ 0'}</text>
      </g>` : '';
    const targetLine = Number.isFinite(targetZ) && targetZ >= 0 && targetZ <= model.length
      ? `<path class="waist-target" d="M${x(targetZ)} 21V113"><title>Waist target · ${fmt(targetZ)} mm</title></path>` : '';
    svg.innerHTML = `
      ${labels
        .map((f) => {
          const z = domain[0] + f * span;
          return `<path class="cavity-bench-guide" d="M${x(z)} 27V113"/><text class="cavity-bench-tick" x="${x(z)}" y="130">${fmt(z)}</text>`;
        })
        .join('')}
      <path class="cavity-bench-axis" d="M${x(0)} ${axisY}H${x(model.length)}"/>
      ${returnBand}${envelopes}${targetLine}
      ${elements
        .map(({ optic, index, plate, end }) => {
          const position = x(optic.z);
          const length = end > optic.z ? Math.max(5, x(end) - position) : 0;
          const tilt = plate ? Math.max(-12, Math.min(12, -(plate.incidence ?? 0) / 4)) : 0;
          const mirrorSide = optic.role === 'end' ? -1 : 1;
          const shape = plate
            ? `<path class="cavity-bench-plate" d="M${tilt} -25h${Math.max(5, length)}l${-2 * tilt} 50h${-Math.max(5, length)}Z"/><path class="cavity-bench-face" d="M0 -31v62"/>`
            : isCavityMirror(optic)
              ? `<path transform="scale(${mirrorSide * Math.sign(optic.radius)},1)" d="${optic.type === 'flat' ? 'M0 -25v50' : 'M3 -25Q-8 0 3 25'}"/>`
              : '<path d="M0 -25Q-12 0 0 25Q12 0 0 -25Z"/>';
          const bounds = travel.get(index);
          const band =
            bounds && Number.isFinite(bounds.min) && bounds.max > bounds.min
              ? `<rect class="cavity-bench-range" x="${x(Math.max(domain[0], Math.min(domain[1], bounds.min)))}" y="100" width="${Math.max(0, x(Math.min(domain[1], bounds.max)) - x(Math.max(domain[0], bounds.min)))}" height="10"/>`
              : '';
          const label = optic.role ? `<rect class="cavity-end-label" x="-25" y="-73" width="50" height="21" rx="6"/>
            <text class="cavity-end-name" y="-58">${optic.role === 'start' ? 'Start' : 'End'}</text>
            <path class="c-endpoint-back" transform="scale(${mirrorSide},1)" d="M-5 -17l-5 -4M-5 -6l-5 -4M-5 5l-5 -4M-5 16l-5 -4M-5 26l-5 -4"/>` : '';
          return `${band}<g class="cavity-bench-optic" data-cbench="${index}" tabindex="0" role="button"
          ${optic.role ? `data-endpoint="${optic.role}"` : ''}
          aria-pressed="${selected === index}" aria-label="${index + 1} · ${opticName(optic)}, ${fmt(optic.z)} mm" transform="translate(${position},${axisY})">
          <title>${index + 1} · ${opticName(optic)} · ${fmt(optic.z)} mm</title>
          <rect class="cavity-bench-hit" x="-14" y="-49" width="${28 + length}" height="83" rx="6"/>
          ${label}${shape}<text x="0" y="-38">${index + 1}</text>
        </g>`;
        })
        .join('')}`;
    if (focused != null) svg.querySelector(`[data-cbench="${focused}"]`)?.focus({ preventScroll: true });
  }

  svg.addEventListener('pointerdown', (event) => {
    const optic = event.target.closest('[data-cbench]');
    if (!optic || event.button !== 0 || drag) return;
    event.preventDefault();
    const index = Number(optic.dataset.cbench);
    const z = onSelect(index);
    drag = { index, z, pointerId: event.pointerId, start: event.clientX, ...layout };
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    const delta = event.clientX - drag.start;
    if (!drag.moved && Math.abs(delta) < 3) return;
    drag.moved = true;
    const snap = event.shiftKey ? 1 : 0.1;
    const next = Math.round((drag.z + delta / drag.scale) / snap) * snap;
    onMove(drag.index, Number(next.toFixed(4)));
  });
  function endDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    const moved = drag.moved;
    drag = null;
    if (moved) onMoveEnd();
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.addEventListener(event, endDrag);
  svg.addEventListener('keydown', (event) => {
    const optic = event.target.closest('[data-cbench]');
    if (!optic || !['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    const index = Number(optic.dataset.cbench);
    const z = onSelect(index);
    if (event.key.startsWith('Arrow')) {
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      onMove(index, Number((z + direction * (event.shiftKey ? 1 : 0.1)).toFixed(4)));
      onMoveEnd();
    }
  });
  return { svg, draw };
}
