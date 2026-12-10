import { icon } from './icons.mjs';

const root = document.documentElement;
const desktop = root.hasAttribute('data-desktop');
const key = 'optics-theme';
const buttons = document.querySelectorAll('[data-color-theme]');
const themeColor = document.querySelector('meta[name="theme-color"]');
let pendingSave = Promise.resolve();

function savedTheme() {
  if (desktop) return root.dataset.theme;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setTheme(theme) {
  root.dataset.theme = theme;
  themeColor.content = theme === 'night' ? '#0a1120' : '#ffffff';
  for (const button of buttons) {
    button.setAttribute('aria-pressed', button.dataset.colorTheme === theme);
  }
}

for (const button of buttons) {
  const night = button.dataset.colorTheme === 'night';
  button.innerHTML = icon(night ? 'moon' : 'sun', 14) + `<span>${night ? 'Night' : 'Normal'}</span>`;
  button.addEventListener('click', () => {
    const theme = button.dataset.colorTheme;
    setTheme(theme);
    if (desktop) {
      pendingSave = pendingSave
        .then(() => fetch('theme', { method: 'PUT', body: theme }))
        .catch(() => {});
    } else {
      try {
        localStorage.setItem(key, theme);
      } catch {
        // The current selection still works with storage disabled.
      }
    }
  });
}

setTheme(savedTheme() === 'night' ? 'night' : 'normal');
