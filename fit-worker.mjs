import { fitSystem } from './physics.mjs';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ fit: fitSystem(data.system, data.options) });
  } catch (error) {
    self.postMessage({ error: error.message || 'Fit failed.' });
  }
};
