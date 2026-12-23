import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PDF } from 'pdf-to-img';
import { botConfig } from '../config.js';
import Practica from '../models/Practica.js';
import { enviarBotones, enviarImagenConBotones, rapido, enlace } from '../botones.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carpeta con las imágenes: pages/1.png, pages/2.png... y el PDF en pages/material.pdf
export const CARPETA_PAGINAS = path.join(__dirname, '..', 'pages');

export function paginasDisponibles() {
    try {
        return fs.readdirSync(CARPETA_PAGINAS)
            .filter(f => f.endsWith('.png'))
            .map(f => parseInt(f.replace('.png', ''), 10))
            .filter(n => !isNaN(n))
            .sort((a, b) => a - b);
    } catch { return []; }
}

// Convierte el PDF en una imagen por página. No reprocesa páginas que ya tienen imagen.
export async function convertirPDF(rutaPDF) {
    fs.mkdirSync(CARPETA_PAGINAS, { recursive: true });
    const doc = await PDF.open(rutaPDF, { scale: 2 });
    let nuevas = 0;
    for await (const [i, imagen] of doc.enumerateImages()) {
        const destino = path.join(CARPETA_PAGINAS, `${i + 1}.png`);
        if (!fs.existsSync(destino)) {
            fs.writeFileSync(destino, Buffer.from(imagen));
            nuevas++;
        }
    }
    return { nuevas, total: doc.numPages || paginasDisponibles().length };
}

const LETRAS = ['A', 'B', 'C', 'D', 'E'];

function fechaLima() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(new Date());
}
function horaLima() {
    return parseInt(new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: 'numeric', hour12: false }).format(new Date()), 10);
}

function numeroDe(jid) {
    return String(jid || '').split('@')[0];
}

function esAdmin(numero) {
    return botConfig.admins.some(a => numeroDe(a) === numeroDe(numero));
}

export function jidDueno(p) {
    return `${p.numero}@s.whatsapp.net`;
}

// Índice de la pregunta en juego por número de dueño (memoria del proceso).
// Si el bot se reinicia, el índice se recalcula con la primera sin responder.
const preguntaEnJuego = new Map();

function indiceActual(p) {
    const idxGuardado = preguntaEnJuego.get(p.numero);
    if (idxGuardado != null && idxGuardado < p.sesionActiva.length && !p.sesionActiva[idxGuardado].respondida) {
        return idxGuardado;
    }
    return p.sesionActiva.findIndex(item => !item.respondida);
}

// --- Selección aleatoria de páginas: mezcla las disponibles, prioriza las no hechas ---
function elegirPaginas(p, cantidad) {
    const hechasSet = new Set((p.hechas || []).keys());
    const libres = paginasDisponibles().filter(n => !hechasSet.has(String(n)));
    const mezcla = libres.sort(() => Math.random() - 0.5);
    return mezcla.slice(0, cantidad);
}

// --- Envío de una pregunta con botones de respuesta ---
export async function mandarPreguntaManual(sock, p, item, idx) {
    return mandarPregunta(sock, p, item, idx);
}

// --- Envío de una pregunta con botones de respuesta (uso interno) ---
async function mandarPregunta(sock, p, item, idx) {
    const ruta = path.join(CARPETA_PAGINAS, `${item.pagina}.png`);
    if (!fs.existsSync(ruta)) {
        item.respondida = 'bien'; // imagen perdida: se marca como pasada para no trabar
        await p.save();
        return false;
    }
    const buffer = fs.readFileSync(ruta);
    const totalSesion = p.sesionActiva.length;
    const botones = LETRAS.map(letra => rapido(letra, `.practica resp ${item.pagina} ${letra}`));
    botones.push(rapido('⏭ Saltar', `.practica saltar ${item.pagina}`));
    await enviarImagenConBotones(sock, jidDueno(p), {
        titulo: `📖 Pregunta ${idx + 1}/${totalSesion} (página ${item.pagina})`,
        cuerpo: 'Toca tu respuesta:',
        pie: 'Práctica diaria • SOSI CODEX',
        botones,
        imagenBuffer: buffer
    });
    return true;
}

// --- Procesa la respuesta (o salto) de la página actual ---
async function procesarRespuesta(sock, p, pagina, valor) {
    const idx = p.sesionActiva.findIndex(it => it.pagina === pagina && !it.respondida);
    if (idx === -1) return null;

    const item = p.sesionActiva[idx];
    const correcta = (p.respuestas?.get(String(pagina)) || '').toUpperCase();

    if (valor === 'SALTO') {
        item.respondida = 'mal';
        await p.save();
        return { resultado: 'saltada', correcta };
    }

    item.respondida = correcta && valor.toUpperCase() === correcta ? 'bien' : 'mal';
    p.hechas.set(String(pagina), item.respondida);
    await p.save();

    return { resultado: item.respondida, correcta };
}

// --- Menú principal de la práctica ---
async function menuPractica(sock, from, p, msg) {
    const hechasCount = p.hechas?.size || 0;
    const bien = [...(p.hechas?.values() || [])].filter(v => v === 'bien').length;
    const mal = hechasCount - bien;
    const pendientes = (p.totalPaginas || paginasDisponibles().length) - hechasCount;

    const texto = `📚 *PRÁCTICA PSICOMÉTRICA*

📊 *Progreso:* ${hechasCount} de ${p.totalPaginas || paginasDisponibles().length}
✅ Bien: ${bien}   ❌ Mal: ${mal}
🔥 Racha: ${p.racha} día(s)
⏰ Envío diario: ${String(p.horaEnvio).padStart(2, '0')}:00 (hora Perú)
⚠️ Castigos pendientes: ${p.extrasPendientes}

Elige una opción:`;

    const botones = [
        rapido('▶️ Practicar ahora', '.practica empezar'),
        rapido('🔑 Armar clave de respuestas', '.practica clave'),
        rapido('⏰ Cambiar hora de envío', '.practica hora'),
        rapido('📊 Mi progreso', '.practica progreso')
    ];
    if (p.sesionActiva?.length) {
        botones.unshift(rapido('⏩ Continuar sesión', '.practica empezar'));
    }
    await enviarBotones(sock, from, { texto, pie: 'SOSI CODEX', botones }, msg);
}

export default {
    command: 'practica',
    description: 'Práctica psicométrica diaria con imágenes y botones',
    exec: async ({ sock, msg, from, args, sender }) => {
        const sub = (args[0] || '').toLowerCase();

        // ---- .practica resp <pagina> <letra> : llega al tocar un botón de respuesta ----
        if (sub === 'resp' || sub === 'saltar') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || !p.sesionActiva?.length) return;
            if (numeroDe(from) !== p.numero) return; // solo el dueño responde

            const pagina = parseInt(args[1], 10);
            const valor = sub === 'saltar' ? 'SALTO' : (args[2] || '').toUpperCase();
            const item = p.sesionActiva.find(it => it.pagina === pagina && !it.respondida);
            if (!item) return; // ya respondida o sesión vieja

            const res = await procesarRespuesta(sock, p, pagina, valor);

            if (res?.resultado === 'bien') {
                await sock.sendMessage(from, { text: `✅ ¡Correcto! La respuesta era ${res.correcta}.` }, { quoted: msg });
            } else if (res?.resultado === 'mal') {
                await sock.sendMessage(from, { text: `❌ Incorrecto. La respuesta correcta era *${res.correcta || '?'}*.` }, { quoted: msg });
            } else if (res?.resultado === 'saltada') {
                await sock.sendMessage(from, { text: `⏭ Saltada. La respuesta era *${res.correcta || '?'}*. Cuenta como fallo.` }, { quoted: msg });
            }

            // Siguiente pregunta de la sesión
            const p2 = await Practica.findOne({ clave: 'global' });
            const sigIdx = indiceActual(p2);
            if (sigIdx !== -1) {
                const item2 = p2.sesionActiva[sigIdx];
                await mandarPregunta(sock, p2, item2, sigIdx);
            } else {
                // Sesión terminada: calcular racha y castigos
                const fallos = p2.sesionActiva.filter(it => it.respondida === 'mal').length;
                const total = p2.sesionActiva.length;
                const hoy = fechaLima();

                if (fallos === 0 && total > 0) {
                    // Racha solo sube si el día anterior también cumplió (o es la primera)
                    const ayer = fechaAyer();
                    p2.racha = (p2.ultimoDiaCumplido === ayer || p2.racha === 0) ? p2.racha + 1 : 1;
                    p2.ultimoDiaCumplido = hoy;
                } else {
                    // Castigo: 2-5 preguntas extra mañana
                    const extra = 2 + Math.floor(Math.random() * 4); // 2..5
                    p2.extrasPendientes += extra;
                    p2.racha = 0;
                    p2.ultimoDiaCumplido = hoy; // evita doble castigo en el mismo día
                }

                p2.sesionActiva = [];
                p2.recordatoriosHoy = 0;
                p2.ultimoEnvio = hoy;
                await p2.save();

                const frase = fallos === 0
                    ? `🎉 ¡Sesión perfecta! Racha: *${p2.racha} día(s)*.`
                    : `📉 ${fallos} fallo(s) de ${total}. Mañana tendrás *${p2.extrasPendientes}* pregunta(s) extra. Racha: *${p2.racha}*.`;
                await sock.sendMessage(from, { text: `🏁 *Sesión terminada*\n\n${frase}` });
            }
            return;
        }

        // ---- .practica empezar / continuar ----
        if (sub === 'empezar' || sub === 'si') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || numeroDe(from) !== p.numero) return;
            if (!paginasDisponibles().length) {
                return sock.sendMessage(from, { text: '❌ No hay preguntas todavía. Mándame el PDF primero.' }, { quoted: msg });
            }

            if (!p.sesionActiva?.length) {
                const base = 1 + Math.floor(Math.random() * 10); // 1..10
                const cantidad = base + (p.extrasPendientes || 0);
                const paginas = elegirPaginas(p, cantidad);
                if (!paginas.length) {
                    return sock.sendMessage(from, { text: '🎉 ¡Ya practicaste todas las páginas! Mándame un PDF nuevo para empezar de cero.' }, { quoted: msg });
                }
                p.sesionActiva = paginas.map(pag => ({ pagina: pag, respondida: '' }));
                p.extrasPendientes = 0;
                p.recordatoriosHoy = 0;
                await p.save();
            }

            const p2 = await Practica.findOne({ clave: 'global' });
            const idx = indiceActual(p2);
            if (idx === -1) return; // nada pendiente
            preguntaEnJuego.set(p2.numero, idx);
            await mandarPregunta(sock, p2, p2.sesionActiva[idx], idx);
            return;
        }

        // ---- .practica clave <pagina> <letra> : armar la clave paso a paso ----
        if (sub === 'clave') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || !esAdmin(sender) || numeroDe(from) !== p.numero) {
                return sock.sendMessage(from, { text: '❌ Solo el dueño puede armar la clave.' }, { quoted: msg });
            }

            const pagina = parseInt(args[1], 10);
            const letra = (args[2] || '').toUpperCase();

            if (!pagina || !LETRAS.includes(letra)) {
                // Mostrar la imagen de la página siguiente sin clave + botones A-E
                const conClave = new Set([...(p.respuestas?.keys() || [])]);
                const pendiente = paginasDisponibles().find(n => !conClave.has(String(n)));
                if (!pendiente) {
                    return sock.sendMessage(from, { text: '✅ Ya hay clave para todas las páginas.' }, { quoted: msg });
                }
                const ruta = path.join(CARPETA_PAGINAS, `${pendiente}.png`);
                const botones = LETRAS.map(l => rapido(l, `.practica clave ${pendiente} ${l}`));
                botones.push(rapido('⏭ Página sin respuesta', `.practica clave ${pendiente} -`));
                await enviarImagenConBotones(sock, from, {
                    titulo: `🔑 Clave: página ${pendiente}`,
                    cuerpo: 'Toca la letra correcta de esta página:',
                    pie: 'Clave de respuestas • SOSI CODEX',
                    botones,
                    imagenBuffer: fs.readFileSync(ruta)
                });
                return;
            }

            // Guardar la letra elegida (o marcar sin respuesta) y avanzar
            if (letra === '-') {
                p.respuestas.set(String(pagina), '');
            } else {
                p.respuestas.set(String(pagina), letra);
            }
            await p.save();
            return sock.sendMessage(from, { text: `📝 Página ${pagina}: ${letra === '-' ? 'sin respuesta' : letra}.` });
        }

        // ---- .practica hora <0-23> ----
        if (sub === 'hora') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || numeroDe(from) !== p.numero) return;
            const h = parseInt(args[1], 10);
            if (isNaN(h) || h < 0 || h > 23) {
                const botones = [];
                for (const hh of [7, 8, 9, 18, 19, 20]) {
                    botones.push(rapido(`${hh}:00`, `.practica hora ${hh}`));
                }
                return enviarBotones(sock, from, {
                    texto: '⏰ ¿A qué hora quieres las preguntas? (hora Perú)',
                    pie: 'SOSI CODEX',
                    botones
                }, msg);
            }
            p.horaEnvio = h;
            await p.save();
            return sock.sendMessage(from, { text: `✅ Enviaré las preguntas a las ${h}:00 (hora Perú).` });
        }

        // ---- .practica progreso ----
        if (sub === 'progreso') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p) return;
            const bien = [...(p.hechas?.values() || [])].filter(v => v === 'bien').length;
            const total = p.totalPaginas || paginasDisponibles().length;
            return sock.sendMessage(from, {
                text: `📊 *Progreso*\n\n✅ ${bien} bien\n❌ ${(p.hechas?.size || 0) - bien} mal\n📚 ${p.hechas?.size || 0} de ${total} páginas\n🔥 Racha: ${p.racha} día(s)`
            }, { quoted: msg });
        }

        // ---- Sin subcomando: menú ----
        const p = await Practica.findOne({ clave: 'global' });
        if (!p || (!p.numero && !esAdmin(sender))) {
            return sock.sendMessage(from, { text: '📚 Práctica psicométrica. Envíame el PDF (documento) para empezar.' }, { quoted: msg });
        }
        await menuPractica(sock, from, p, msg);
    }
};

function fechaAyer() {
    const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(d);
}
