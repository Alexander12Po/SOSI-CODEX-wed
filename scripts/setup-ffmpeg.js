// Se ejecuta en `npm install` (postinstall) para dejar listo un ffmpeg válido. Nunca rompe el build.
import { ensureFfmpeg } from '../lib/ffmpeg.js';

ensureFfmpeg()
  .then((bin) => console.log('[setup] ffmpeg OK:', bin))
  .catch((e) => console.warn('[setup] ffmpeg:', e.message))
  .finally(() => process.exit(0));
