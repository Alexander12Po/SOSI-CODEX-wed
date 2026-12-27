import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Cultura from '../models/Cultura.js';
import { enviarBotones, rapido } from '../botones.js';
import { fechaLima, fechaAyer } from './practica.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Banco de preguntas: cultura.json en la RAÍZ del proyecto.
// Formato: [{"n":1,"pregunta":"...","respuesta":"...","opciones":{"A":"..","B":"..","C":"..","D":".."},"clave":"A"}, ...]
const RUTA_CULTURA = path.join(__dirname, '..', 'cultura.json');
const LETRAS = ['A', 'B', 'C', 'D'];
// Emoji de opción: se ve más claro que la letra sola
const EMOJI = { A: '🅰️', B: '🅱️', C: '🆎', D: '🆒' };

// Se lee una vez y se cachea; si el archivo cambia, se rele solo.
let cacheBanco = null;
export function bancoCultura() {
    try {
        const mtime = fs.statSync(RUTA_CULTURA).mtimeMs;
        if (cacheBanco && cacheBanco.mtime === mtime) return cacheBanco.lista;
        const bruto = JSON.parse(fs.readFileSync(RUTA_CULTURA, 'utf8'), (k, v) => {
            // compatibilidad: si algún día agregas opciones como lista en vez de objeto
            if (Array.isArray(v) && v.every(x => typeof x === 'string')) return v;
            return v;
        });
        const lista = (Array.isArray(bruto) ? bruto : [])
            .map(q => ({
                n: parseInt(q.n, 10),
                pregunta: String(q.pregunta || '').trim(),
                opciones: q.opciones && typeof q.opciones === 'object' ? q.opciones : {},
                clave: String(q.clave || '').trim().toUpperCase()
            }))
            .filter(q => q.n > 0 && reviverHelper(q));
        cacheBanco = { mtime, lista };
        return lista;
    } catch {
        return [];
    }
}

function reviverHelper(q) {
    return q.pregunta && LETRAS.includes(q.clave) && LETRAS.some(l => q.opciones[l]);
}

function numeroDe(jid) {
    return String(jid || '').split('@')[0].split(':')[0];
}

export function esGrupo(jid) {
    return String(jid || '').endsWith('@g.us');
}

// ── Estilo común de todos los mensajes ───────── hoja de estilo
const PIE = '🛡️ SOSI CODEX · Cultura General';
const barraProgreso = (idx, total) =>
    total > 1 ? `${'▰'.reviv(eat)}` : '';