import { surfaceSag } from './physics.mjs';
import { mirrorModel, mirrorProjection, refractiveTypes } from './prescription.mjs';

const circle = (z, radius, sag = 0) => Array.from({ length: 49 }, (_, i) => {
  const angle = 2 * Math.PI * i / 48;
  return { z: z + sag, x: radius * Math.sin(angle), y: radius * Math.cos(angle) };
});

function opticLines(element, paint) {
  const { type, z } = element;
  const mirror = mirrorModel(type, 'ray');
  const radius = (element.diameter ?? 24) / 2 * (mirror === 'steering' ? mirrorProjection(element) : 1);
  const glass = refractiveTypes.includes(type);
  const rim = (position, surface) => {
    const depth = surface ? surfaceSag(element, surface, radius) : 0;
    return circle(position, radius, Number.isFinite(depth) ? depth : 0);
  };
  if (type === 'boundary' || type === 'gradient') {
    const color = element.color ?? paint.grid;
    const lines = [{ points: rim(z), color, alpha: .55 }];
    if (type === 'gradient') lines.push({ points: rim(z + element.gradientLength), color, alpha: .55 });
    return lines;
  }
  const front = rim(z, glass || mirror === 'reflecting' ? 1 : 0);
  const color = mirror ? paint.violet : type === 'apertureStop' ? paint.muted : paint.glass;
  const lines = [{ points: front, color, alpha: .85, width: 1.4 }];
  if (glass) {
    const back = rim(z + element.thickness, 2);
    lines.push({ points: back, color, alpha: .8 });
    for (let i = 0; i < 48; i += 6) lines.push({ points: [front[i], back[i]], color, alpha: .38 });
  }
  if (glass || mirror === 'reflecting') {
    for (const azimuth of [0, Math.PI / 4, Math.PI / 2, 3 * Math.PI / 4]) {
      lines.push({ points: Array.from({ length: 25 }, (_, i) => {
        const r = radius * (i / 12 - 1);
        const depth = surfaceSag(element, 1, r);
        return { z: z + (Number.isFinite(depth) ? depth : 0), x: r * Math.sin(azimuth), y: r * Math.cos(azimuth) };
      }), color, alpha: .46 });
    }
  } else if (type === 'apertureStop') {
    lines.push({ points: circle(z, radius + 3), color, alpha: .85 });
  }
  return lines;
}

export function createCollectionView(container) {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '3D optical bench. Drag to rotate, Shift-drag to pan, scroll to zoom. Arrow keys rotate.');
  container.append(canvas);
  const context = canvas.getContext('2d');
  let state;
  let yaw = -.53;
  let pitch = .29;
  let magnification = 1;
  let panX = 0;
  let panY = 0;
  const pointers = new Map();

  function draw() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height || !state) return;
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const style = getComputedStyle(container);
    const paint = Object.fromEntries(['grid', 'cyan', 'amber', 'violet', 'glass', 'muted'].map((key) =>
      [key, style.getPropertyValue('--bench-' + key).trim()]));
    const { system, result } = state;
    const left = result.left ?? system.source.z;
    const right = system.endZ;
    const span = Math.max(1, right - left);
    const scale = Math.min((width - 32) / span, (height - 28) / (span * .64)) * magnification;
    const center = (left + right) / 2;
    const project = ({ z, y, x }) => {
      const horizontal = (z - center) * Math.cos(yaw) + x * Math.sin(yaw);
      const depth = -(z - center) * Math.sin(yaw) + x * Math.cos(yaw);
      return [width / 2 + panX + scale * horizontal,
        height / 2 + panY - scale * (y * Math.cos(pitch) - depth * Math.sin(pitch)),
        depth * Math.cos(pitch) + y * Math.sin(pitch)];
    };
    function stroke(points, color, alpha = 1, lineWidth = 1, dashed = false) {
      if (points.length < 2) return;
      context.globalAlpha = alpha;
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.setLineDash(dashed ? [3, 5] : []);
      context.beginPath();
      context.moveTo(points[0][0], points[0][1]);
      for (const [x, y] of points.slice(1)) context.lineTo(x, y);
      context.stroke();
    }
    const start = project({ z: left, y: 0, x: 0 });
    const end = project({ z: right, y: 0, x: 0 });
    stroke([start, end], paint.muted, .45, 1, true);
    const lines = system.elements.flatMap((element) => opticLines(element, paint));
    for (const ray of result.rays3D ?? []) {
      lines.push({ points: ray.points, color: ray.collected ? paint.cyan : ray.status === 'blocked' ? paint.amber : paint.muted,
        alpha: ray.collected ? .5 : .12, dashed: !ray.collected });
    }
    if (result.detector) lines.push({ points: circle(result.detector.z, result.detector.diameter / 2), color: paint.cyan, width: 2 });
    const projected = lines.map((line) => ({ ...line, points: line.points.map(project) }));
    projected.sort((a, b) => (a.points.at(-1)?.[2] ?? 0) - (b.points.at(-1)?.[2] ?? 0));
    for (const line of projected) stroke(line.points, line.color, line.alpha, line.width, line.dashed);
    const [sx, sy] = project({ z: system.source.z, y: system.source.y ?? 0, x: 0 });
    context.globalAlpha = 1;
    context.fillStyle = paint.cyan;
    context.beginPath();
    context.arc(sx, sy, 3, 0, 2 * Math.PI);
    context.fill();
    context.font = '11px ui-monospace, monospace';
    context.textBaseline = 'middle';
    const origin = project({ z: center, y: 0, x: 0 });
    const anchor = [39, height - 33];
    for (const [label, name, color] of [['z', 'z', paint.cyan], ['x', 'x', paint.violet], ['y', 'y', paint.muted]]) {
      const direction = project({ z: center, x: 0, y: 0, [name]: (name === 'z' ? center : 0) + 1 });
      const tip = anchor.map((point, index) => point + (direction[index] - origin[index]) * 22 / scale);
      stroke([anchor, tip], color, 1, 1.3);
      context.fillStyle = color;
      context.fillText(label, tip[0] + 3, tip[1]);
    }
  }

  function move(dx, dy, pan) {
    if (pan) { panX += dx; panY += dy; }
    else { yaw += dx * .009; pitch = Math.max(-1.5, Math.min(1.5, pitch + dy * .009)); }
    draw();
  }
  function zoom(factor) {
    magnification = Math.max(.18, Math.min(30, magnification * factor));
    draw();
  }
  function reset() {
    yaw = -.53;
    pitch = .29;
    magnification = 1;
    panX = 0;
    panY = 0;
    draw();
  }
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 2) return;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, pan: event.shiftKey || event.button === 2 });
  });
  canvas.addEventListener('pointermove', (event) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    const other = [...pointers.values()].find((item) => item !== pointer);
    if (other) {
      const previous = Math.hypot(pointer.x - other.x, pointer.y - other.y);
      const distance = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      if (previous > 1 && distance > 1) magnification = Math.max(.18, Math.min(30, magnification * distance / previous));
      move(dx / 2, dy / 2, true);
    } else move(dx, dy, pointer.pan || event.shiftKey);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  });
  canvas.addEventListener('lostpointercapture', (event) => pointers.delete(event.pointerId));
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoom(Math.exp(-Math.max(-160, Math.min(160, event.deltaY)) * .003));
  }, { passive: false });
  canvas.addEventListener('keydown', (event) => {
    const directions = { ArrowLeft: [-14, 0], ArrowRight: [14, 0], ArrowUp: [0, -14], ArrowDown: [0, 14] };
    if (!Object.hasOwn(directions, event.key)) return;
    event.preventDefault();
    move(...directions[event.key], event.shiftKey);
  });
  new ResizeObserver(draw).observe(container);
  new MutationObserver(draw).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return { update(next) { state = next; draw(); }, draw, zoom, reset };
}
