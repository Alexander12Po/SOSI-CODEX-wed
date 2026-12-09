// Localiza un ffmpeg que tenga libwebp_anim y libopus, sin root.
// Orden: FFMPEG_PATH -> binario cacheado -> ffmpeg-static -> ffmpeg del sistema -> descarga estática.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const NEED = ['libwebp_anim', 'libopus'];
const CACHE_DIR = process.env.FFMPEG_CACHE_DIR || fileURLToPath(new URL('../.cache/ffmpeg/', import.meta.url));
const CACHED_BIN = path.join(CACHE_DIR, 'ffmpeg');

async function missingEncoders(bin) {
  try {
    const { stdout } = await run(bin, ['-hide_banner', '-encoders'], { maxBuffer: 16e6, timeout: 20000 });
    return NEED.filter((e) => !stdout.includes(e));
  } catch {
    return ['(no ejecutable)'];
  }
}

function candidates() {
  const list = [];
  if (process.env.FFMPEG_PATH) list.push(process.env.FFMPEG_PATH);
  list.push(CACHED_BIN);
  try {
    const p = require('ffmpeg-static');
    if (p) list.push(p);
  } catch {}
  list.push('ffmpeg');
  return list;
}

function downloadUrls() {
  if (process.env.FFMPEG_DOWNLOAD_URL) return [process.env.FFMPEG_DOWNLOAD_URL];
  const arm = process.arch === 'arm64';
  return [
    `https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${arm ? 'arm64' : 'amd64'}-static.tar.xz`,
    `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${arm ? 'linuxarm64' : 'linux64'}-gpl.tar.xz`,
  ];
}

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (e.name === name) return p;
  }
  return null;
}

async function download(report) {
  for (const url of downloadUrls()) {
    try {
      fs.rmSync(CACHE_DIR, { recursive: true, force: true });
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const archive = path.join(CACHE_DIR, 'dl.tar.xz');
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(archive));
      await run('tar', ['-xJf', archive, '-C', CACHE_DIR], { maxBuffer: 16e6 });
      const found = findFile(CACHE_DIR, 'ffmpeg');
      if (!found) throw new Error('el paquete no trae ffmpeg');
      const tmp = path.join(CACHE_DIR, '..', 'ffmpeg.bin');
      fs.renameSync(found, tmp);
      fs.rmSync(CACHE_DIR, { recursive: true, force: true });
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.renameSync(tmp, CACHED_BIN);
      fs.chmodSync(CACHED_BIN, 0o755);
      const miss = await missingEncoders(CACHED_BIN);
      if (!miss.length) return CACHED_BIN;
      throw new Error(`falta ${miss.join(', ')}`);
    } catch (e) {
      report.push(`descarga ${url}: ${e.message}`);
    }
  }
  return null;
}

async function resolveBin() {
  const report = [];
  for (const bin of candidates()) {
    if (path.isAbsolute(bin) && !fs.existsSync(bin)) continue;
    const miss = await missingEncoders(bin);
    if (!miss.length) {
      console.log(`[ffmpeg] usando ${bin}`);
      return bin;
    }
    report.push(`${bin}: falta ${miss.join(', ')}`);
  }
  const dl = await download(report);
  if (dl) {
    console.log(`[ffmpeg] usando ${dl}`);
    return dl;
  }
  throw new Error(`No hay ffmpeg con libwebp_anim y libopus. ${report.join(' | ')}`);
}

let resolving = null;
export function ensureFfmpeg() {
  if (!resolving) resolving = resolveBin().catch((e) => ((resolving = null), Promise.reject(e)));
  return resolving;
}

// Ejecuta ffmpeg. allowFail: devuelve stderr aunque salga con error (útil para `-i archivo` sin salida).
export async function ff(args, { allowFail = false, timeout = 120000 } = {}) {
  const bin = await ensureFfmpeg();
  try {
    return await run(bin, ['-hide_banner', '-nostdin', ...args], { maxBuffer: 32e6, timeout });
  } catch (e) {
    if (allowFail && !e.killed) return { stdout: e.stdout || '', stderr: e.stderr || '' };
    const tail = String(e.stderr || e.message).replace(/\s+/g, ' ').trim().slice(-300);
    throw new Error(e.killed ? `ffmpeg superó ${timeout / 1000}s: ${tail}` : `ffmpeg falló: ${tail}`);
  }
}
