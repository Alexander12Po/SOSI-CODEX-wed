// .s2 -> video (pie de foto o respondido) a sticker con sonido nativo de WhatsApp.
// Formato de plugin: { command, cost, exec({ sock, msg, from, args, sender, body }) } -> false = no cobra créditos.
import {
  downloadMediaMessage,
  generateWAMessageFromContent,
  normalizeMessageContent,
  prepareWAMessageMedia,
} from '@whiskeysockets/baileys';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ff } from '../lib/ffmpeg.js';
import { registerSoundSticker } from '../lib/patchBaileys.js'; // también aplica el parche al importarse

const MAX_SECONDS = Number(process.env.S2_MAX_SECONDS) || 5;
const MAX_VIDEO_BYTES = (Number(process.env.S2_MAX_MB) || 25) * 1e6;
const MAX_WEBP = 1_000_000;
const PACK = process.env.STICKER_PACK || 'Sound Sticker';
const AUTHOR = process.env.STICKER_AUTHOR || 'Zen Bot';

// De más a menos calidad hasta que el WebP quepa en ~1 MB.
const LADDER = [
  { fps: 12, q: 50 },
  { fps: 10, q: 40 },
  { fps: 8, q: 30 },
  { fps: 8, q: 20 },
  { fps: 6, q: 15 },
];

/* ---------- utilidades ---------- */

function pickVideo(msg) {
  const m = normalizeMessageContent(msg.message);
  if (m?.videoMessage) return msg;
  const ctx = m?.extendedTextMessage?.contextInfo;
  const quoted = ctx?.quotedMessage;
  if (normalizeMessageContent(quoted)?.videoMessage) {
    return {
      key: { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
      message: quoted,
    };
  }
  return null;
}

const parseDuration = (info) => {
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
  return d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
};

// Evita cuelgues silenciosos: si una etapa no responde, falla con su nombre.
const withTimeout = (promise, ms, stage) => {
  let id;
  const timer = new Promise((_, reject) => {
    id = setTimeout(() => reject(new Error(`Se agotó el tiempo en: ${stage}`)), ms);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(id));
};
const STEP_MS = 60_000;

// Cola: una conversión a la vez (Render tiene poca CPU/RAM).
let chain = Promise.resolve();
const enqueue = (fn) => {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
};

/* ---------- EXIF de sticker (Node puro, sin webpmux) ---------- */

function withExif(webp) {
  const json = Buffer.from(
    JSON.stringify({
      'sticker-pack-id': `s2-${Date.now()}`,
      'sticker-pack-name': PACK,
      'sticker-pack-publisher': AUTHOR,
      emojis: [],
    }),
    'utf8',
  );
  const head = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16,
    0x00, 0x00, 0x00,
  ]);
  const exif = Buffer.concat([head, json]);
  exif.writeUIntLE(json.length, 14, 4);

  // Se necesita un WebP extendido (VP8X); el animado de libwebp_anim siempre lo es.
  if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 12, 16) !== 'VP8X') return webp;
  const out = Buffer.from(webp);
  out[20] |= 0x08; // flag EXIF en VP8X
  const chunkHead = Buffer.alloc(8);
  chunkHead.write('EXIF', 0, 'ascii');
  chunkHead.writeUInt32LE(exif.length, 4);
  const pad = exif.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  const res = Buffer.concat([out, chunkHead, exif, pad]);
  res.writeUInt32LE(res.length - 8, 4); // tamaño RIFF
  return res;
}

/* ---------- conversión ---------- */

async function makeWebp(input, out, t, log) {
  for (const { fps, q } of LADDER) {
    const t1 = Date.now();
    await ff([
      '-y', '-i', input, '-t', String(t), '-an',
      '-vf',
      `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease:flags=bilinear,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0`,
      '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', String(q),
      '-compression_level', '2', '-loop', '0', '-f', 'webp', out,
    ]);
    const buf = await fs.readFile(out);
    log(`webp fps=${fps} q=${q}: ${Math.round(buf.length / 1024)} KB en ${((Date.now() - t1) / 1000).toFixed(1)}s`);
    if (buf.length <= MAX_WEBP - 2048) return buf; // margen para el EXIF
  }
  throw new Error('El video es demasiado pesado para un sticker (>1 MB). Prueba con uno más corto.');
}

// Opus en dos pasadas: estéreo 64k -> mono 32k (en una sola pasada WhatsApp falla al reproducir).
async function makeOpus(input, dir, t) {
  const p1 = path.join(dir, 'a1.ogg');
  const p2 = path.join(dir, 'a2.ogg');
  const ta = Math.max(0.5, t - 0.1).toFixed(2); // un poco menos que el video por el padding de Opus
  await ff(['-y', '-i', input, '-vn', '-t', ta, '-c:a', 'libopus', '-b:a', '64k', '-ac', '2', '-ar', '48000', p1]);
  await ff(['-y', '-i', p1, '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', p2]);
  const buf = await fs.readFile(p2);
  const { stderr } = await ff(['-i', p2], { allowFail: true, timeout: 30000 });
  return { buf, seconds: Math.max(1, Math.ceil(parseDuration(stderr))) };
}

/* ---------- envío ---------- */

async function sendSoundSticker(sock, jid, webp, ogg, seconds, quoted, log) {
  const upload = (content) => prepareWAMessageMedia(content, { upload: sock.waUploadToServer });
  const { stickerMessage } = await withTimeout(
    upload({ sticker: webp, mimetype: 'image/webp', isAnimated: true }),
    STEP_MS,
    'subida del sticker',
  );
  log('sticker subido');
  const { audioMessage } = await withTimeout(
    upload({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds, ptt: false }),
    STEP_MS,
    'subida del audio',
  );
  log('audio subido');

  registerSoundSticker(stickerMessage, audioMessage);
  const full = generateWAMessageFromContent(jid, { stickerMessage }, { quoted, userJid: sock.user.id });
  await withTimeout(sock.relayMessage(jid, full.message, { messageId: full.key.id }), STEP_MS, 'envío del mensaje');
}

/* ---------- comando ---------- */

async function exec({ sock, msg, from: jid }) {
  const src = pickVideo(msg);
  if (!src) {
    await sock.sendMessage(
      jid,
      { text: 'Envía un video con *.s2* de pie de foto o responde a un video con *.s2*' },
      { quoted: msg },
    );
    return false;
  }
  const react = (text) => sock.sendMessage(jid, { react: { text, key: msg.key } }).catch(() => {});

  return enqueue(async () => {
    const t0 = Date.now();
    const log = (...a) => console.log('[s2]', `${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
    log('inicio');
    react('⏳'); // sin await: no debe bloquear el trabajo
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 's2-'));
    try {
      const size = Number(normalizeMessageContent(src.message).videoMessage.fileLength || 0);
      if (size > MAX_VIDEO_BYTES) throw new Error(`El video pesa demasiado (máx. ${MAX_VIDEO_BYTES / 1e6} MB).`);

      const video = await withTimeout(
        downloadMediaMessage(src, 'buffer', {}, { logger: sock.logger, reuploadRequest: sock.updateMediaMessage }),
        STEP_MS,
        'descarga del video',
      );
      const input = path.join(dir, 'in.mp4');
      await fs.writeFile(input, video);
      log(`video descargado: ${Math.round(video.length / 1024)} KB`);

      const { stderr } = await ff(['-i', input], { allowFail: true, timeout: 30000 });
      const hasAudio = /Stream #\d+:\d+.*Audio:/.test(stderr);
      const t = Math.min(parseDuration(stderr) || MAX_SECONDS, MAX_SECONDS);

      log(`duración usada ${t}s, audio: ${hasAudio}`);
      const webp = withExif(await makeWebp(input, path.join(dir, 'out.webp'), t, log));

      if (!hasAudio) {
        await withTimeout(sock.sendMessage(jid, { sticker: webp }, { quoted: msg }), STEP_MS, 'envío del sticker'); // sin audio: sticker animado normal
      } else {
        const { buf, seconds } = await makeOpus(input, dir, t);
        log(`opus listo: ${Math.round(buf.length / 1024)} KB, ${seconds}s`);
        await sendSoundSticker(sock, jid, webp, buf, seconds, msg, log);
      }
      log('enviado');
      react('✅');
      return true;
    } catch (e) {
      console.error('[s2]', e);
      react('❌');
      await sock.sendMessage(jid, { text: `❌ ${e.message}` }, { quoted: msg }).catch(() => {});
      return false;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}

export default { command: ['s2'], cost: 2, exec };
