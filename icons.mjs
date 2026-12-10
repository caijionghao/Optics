const paths = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.5 15.6A9 9 0 0 1 8.4 3.5a9 9 0 1 0 12.1 12.1Z"/>',
  open: '<path d="M3 19h15l3-9H8l-3 9H3V5h6l2 2h7v3"/>',
  save: '<path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4"/>',
  wave: '<path d="M2 12h3l3-7 4 14 4-14 3 7h3"/>',
  rays: '<path d="m3 5 17 7-17 7M3 12h17"/><circle cx="20" cy="12" r="1"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  sliders: '<path d="M5 4v6m0 4v6M12 4v2m0 4v10m7-16v10m0 4v2M2 10h6m1-4h6m1 8h6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  frame: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  move: '<path d="M12 3v18M3 12h18m-12-6 3-3 3 3m-6 12 3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7"/>',
  lens: '<path d="M12 3c-6 4-6 14 0 18 6-4 6-14 0-18Z"/>',
  plano: '<path d="M14 3c-8 3-8 15 0 18V3Z"/>',
  window: '<rect x="9" y="3" width="6" height="18" rx="1"/><path d="m9 10 5-5m-5 14 6-6"/>',
  mirror: '<path d="M12 3c-5 4-5 14 0 18m2-16 3 2m-5 3 5 2m-5 3 5 2m-3 2 3 2"/>',
  thin: '<path d="M12 3v18m-3-15 3-3 3 3m-6 12 3 3 3-3"/>',
  boundary: '<path d="M12 3v18M5 6h2m-2 6h2m-2 6h2m10-9h2m-2 6h2"/>',
  gradient: '<path d="M4 19h16M6 16v-2m4 2v-5m4 5V8m4 8V5"/>',
  source: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2m0-12-2 2m-8 8-2 2"/>',
};
export function icon(name, size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.lens}</svg>`;
}
