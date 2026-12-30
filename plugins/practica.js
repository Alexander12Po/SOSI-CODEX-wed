import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { botConfig } from '../config.js';
import Practica from '../models/Practica.js';
import { enviarBotones, enviarImagenConBotones, rapido, lista } from '../botones.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carpeta con las imágenes del libro: pages/001.png ... y las notas en indice.json
export const CARPETA_PAGINAS = path.join(__dirname, '..', 'pages');
export const RUTA_INDICE = path.join(CARPETA_PAGINAS, 'indice.json');

const LETRAS = ['A', 'B', 'C', 'D', 'E'];

export function fechaLima() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(new Date());
}
export function fechaAyer() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));
}

function numeroDe(jid) {
    return String(jid || '').split('@')[0].split(':')[0];
}

function esAdmin(numero) {
    return botConfig.admins.some(a => numeroDe(a) === numeroDe(numero));
}

export function jidDueno(p) {
    return `${p.numero}@s.whatsapp.net`;
}

// --- Material: imágenes disponibles e índice de tests ---

export function paginasDisponibles() {
    try {
        return fs.readdirSync(CARPETA_PAGINAS)
            .filter(f => /^0*\d+\.png$/i.test(f))
            .map(f => parseInt(f.replace('.png', ''), 10))
            .filter(n => !isNaN(n))
            .sort((a, b) => a - b);
    } catch { return []; }
}

function imagenDe(pagina) {
    // La misma página puede venir como 1.png o 001.png
    for (const f of [String(pagina).padStart(3, '0') + '.png', pagina + '.png']) {
        const ruta = path.join(CARPETA_PAGINAS, f);
        if (fs.existsSync(ruta)) return ruta;
    }
    return null;
}

// Normaliza indice.json: acepta claves como { "1": { paginas: "001-004", claves: "BCDAE..." } }
// y también el formato completo con pagInicio/pagFin. Devuelve null si no hay índice válido.
export function cargarIndice() {
    try {
        const bruto = JSON.parse(fs.readFileSync(RUTA_INDICE, 'utf8'));
        const tests = [];
        for (const [id, t] of Object.entries(bruto)) {
            const numero = parseInt(id, 10);
            if (isNaN(numero)) continue;

            let pagInicio, pagFin;
            if (typeof t === 'string') {
                // "001-004" directo
                const m = t.match(/(\d+)\s*-\s*(\d+)/);
                if (!m) continue;
                [pagInicio, pagFin] = [parseInt(m[1], 10), parseInt(m[2], 10)];
            } else if (t.paginas?.match?.(/(\d+)\s*-\s*(\d+)/)) {
                const m = t.paginas.match(/(\d+)\s*-\s*(\d+)/);
                [pagInicio, pagFin] = [parseInt(m[1], 10), parseInt(m[2], 10)];
            } else {
                if (!t.pagInicio || !t.pagFin) continue;
                [pagInicio, pagFin] = [t.pagInicio, t.pagFin];
            }

            // Claves: puede ser una sola letra o la tira completa del solucionario, ej. "BCD AE"
            let claves = {};
            if (typeof t.claves === 'string') {
                const limpio = t.claves.toUpperCase().replace(/[^A-E]/g, '');
                [...limpio].forEach((l, i) => { claves[String(i + 1)] = l; });
            }
            if (t.claves && typeof t.claves === 'object' && !Array.isArray(t.claves)) {
                for (const [n, l] of Object.entries(t.claves)) claves[String(n)] = String(l).toUpperCase();
            }

            tests.push({
                id: numero,
                titulo: t.titulo || `Test ${numero}`,
                paginas: t.paginas || `${pagInicio}-${pagFin}`,
                pagInicio, pagFin,
                pagExplicacion: t.pagExplicacion || pagInicio,
                claves,
                preguntaInicio: t.preguntaInicio || {}
            });
        }
        if (!tests.length) return null;
        tests.sort((a, b) => a.id - b.id);
        return tests;
    } catch { return null; }
}

// Guarda/actualiza los tests en Mongo desde indice.json (idempotente)
export async function sincronizarIndice(p) {
    const tests = cargarIndice();
    if (!tests) return null;
    p.tests = tests;
    await p.save();
    return tests.length;
}

// --- Selección de preguntas ---

// Todas las preguntas de un test: [{ testId, numero, pagina }]
// Usa preguntaInicio cuando el solucionario empieza a mitad de página.
function preguntasDe(test, p) {
    const salida = [];
    for (let pag = test.pagInicio; pag <= test.pagFin; pag++) {
        if (!imagenDe(pag)) continue;
        const inicio = test.preguntaInicio?.[String(pag)] || null;
        const fin = test.preguntaInicio?.[String(pag + 1)] || null;
        if (inicio != null && fin != null && fin <= inicio) continue;
        if (inicio != null && fin == null) {
            salida.push({ testId: test.id, numero: inicio, pagina: pag });
            continue;
        }
        // Sin bordes definidos en esta página: una imagen = una pregunta
        salida.push({ testId: test.id, numero: inicio || pag, pagina: pag });
    }
    return salida;
}

// Preguntas de un test que aún no se han respondido nunca
function pendientesDe(test, p) {
    return preguntasDe(test, p).filter(q => !p.hechas.has(`${test.id}-${q.numero}`));
}

// --- Envío de una pregunta con botones (o lista desplegable si hay muchos botones) ---
export async function mandarPreguntaManual(sock, p, item, idx, total) {
    return mandarPregunta(sock, p, item, idx, total);
}

async function mandarPregunta(sock, p, item, idx, total) {
    const ruta = imagenDe(item.pagina);
    if (!ruta) {
        item.respondida = 'bien'; // imagen perdida: se marca como pasada para no trabar
        await p.save();
        return false;
    }
    const buffer = fs.readFileSync(ruta);
    const etiqueta = `Pregunta ${item.numero} · Test ${item.testId}`;
    const id = `.practica resp ${item.testId} ${item.numero}`;

    // WhatsApp admite 3 botones rápidos cómodos; con 5 letras + Saltar son 6,
    // así que se usa lista desplegable (single_select) debajo de la imagen.
    if (LETRAS.length <= 3) {
        const botones = LETRAS.map(l => rapido(l, `${id} ${l}`));
        botones.push(rapido('⏭ Saltar', `.practica saltar ${item.testId} ${item.numero}`));
        await enviarImagenConBotones(sock, jidDueno(p), {
            titulo: `${etiqueta}${total ? ` (${idx + 1}/${total})` : ''}`,
            cuerpo: 'Toca tu respuesta:',
            pie: 'Práctica diaria • SOSI CODEX',
            botones,
            imagenBuffer: buffer
        });
    } else {
        // 5 letras + Saltar: lista desplegable (single_select) debajo de la imagen
        await enviarImagenConBotones(sock, jidDueno(p), {
            titulo: `${etiqueta}${total ? ` (${idx + 1}/${total})` : ''}`,
            cuerpo: 'Abre la lista y elige tu respuesta:',
            pie: 'Práctica diaria • SOSI CODEX',
            botones: [lista('Toca para responder', [{
                title: 'RESPUESTAS',
                rows: LETRAS.map(l => ({ title: l, rowId: `${id} ${l}` }))
                    .concat([{ title: '⏭ Saltar', rowId: `.practica saltar ${item.testId} ${item.numero}` }])
            }])],
            imagenBuffer: buffer
        });
    }
    return true;
}

// --- Procesa la respuesta (o salto). Devuelve { resultado, correcta } ---
async function procesarRespuesta(p, testId, numero, valor) {
    const item = p.sesionActiva.find(it => it.testId === testId && it.numero === numero && !it.respondida);
    if (!item) return null;

    const test = (p.tests || []).find(t => t.id === testId);
    const correcta = (test?.claves?.get?.(String(numero)) || test?.claves?.[String(numero)] || '').toUpperCase();

    if (valor === 'SALTO') {
        item.respondida = 'mal';
        p.hechas.set(`${testId}-${numero}`, 'mal');
        await p.save();
        return { resultado: 'saltada', correcta };
    }

    item.respondida = correcta && valor.toUpperCase() === correcta ? 'bien' : 'mal';
    p.hechas.set(`${testId}-${numero}`, item.respondida);
    await p.save();
    return { resultado: item.respondida, correcta };
}

// --- Sesión de test: explicación → "Ya terminé de leer" → preguntas una a una ---

async function leerTest(sock, from, p, testId, msg) {
    const test = (p.tests || []).find(t => t.id === testId);
    if (!test) {
        const disponibles = (p.tests || []).map(t => `• ${t.id}: ${t.titulo} (págs. ${t.paginas})`).join('\n') || '—';
        return sock.sendMessage(from, { text: `❌ No encontré ese test. Disponibles:\n${disponibles}` }, { quoted: msg });
    }

    const pend = pendientesDe(test, p).length;
    await sock.sendMessage(from, {
        text: `📖 *${test.titulo}* (págs. ${test.paginas})\n\nPreguntas sin responder: ${pend}\n\nTe envío la explicación. Cuando termines de leer, toca el botón.`
    }, { quoted: msg });

    // Explicación: todas las páginas de explicación del test (hasta la primera pregunta)
    const primeras = preguntasDe(test, p).map(q => q.pagina);
    if (!primeras.length) {
        return sock.sendMessage(from, { text: '❌ A ese test le faltan las imágenes de sus páginas.' }, { quoted: msg });
    }
    const primeraPregunta = Math.min(...primeras);
    for (let pag = test.pagExplicacion; pag < primeraPregunta; pag++) {
        const ruta = imagenDe(pag);
        if (ruta) {
            await sock.sendMessage(from, { image: fs.readFileSync(ruta), caption: `📖 ${test.titulo} — página ${pag}` });
        }
        // El solucionario NUNCA se envía antes de responder: solo se recorre
        // hasta la primera pregunta; el solucionario va después de las preguntas.
    }

    // Última página de explicación (o la anterior a la primera pregunta)
    const paginaBoton = Math.max(test.pagExplicacion, primeraPregunta - 1);
    const rutaBtn = imagenDe(paginaBoton);
    const botones = [rapido('✅ Ya terminé de leer', `.practica continuar ${testId}`)];
    if (rutaBtn) {
        await enviarImagenConBotones(sock, from, {
            titulo: `📖 ${test.titulo}`,
            cuerpo: '¿Terminaste de leer? Toca para empezar las preguntas.',
            pie: 'Práctica diaria • SOSI CODEX',
            botones,
            imagenBuffer: fs.readFileSync(rutaBtn)
        });
    } else {
        await enviarBotones(sock, from, { texto: `📖 ${test.titulo} — ¿terminaste de leer?`, pie: 'SOSI CODEX', botones }, msg);
    }
    p.testLeyendo = testId;
    await p.save();
}

// Empieza (o continúa) la sesión de preguntas de un test
async function continuarTest(sock, from, p, testId, msg) {
    const test = (p.tests || []).find(t => t.id === testId);
    if (!test) return;

    // Reutiliza la sesión activa si es del mismo test; si no, crea una nueva
    if (!p.sesionActiva?.length || p.sesionTipo !== 'test' || p.sesionActiva[0]?.testId !== testId) {
        const preguntas = pendientesDe(test, p);
        if (!preguntas.length) {
            return sock.sendMessage(from, { text: `🎉 ¡Ya respondiste todas las preguntas del ${test.titulo}!` }, { quoted: msg });
        }
        p.sesionActiva = preguntas.map(q => ({ ...q, respondida: '' }));
        p.sesionTipo = 'test';
        await p.save();
    }

    const p2 = await Practica.findOne({ clave: 'global' });
    const idx = p2.sesionActiva.findIndex(it => !it.respondida);
    if (idx === -1) return;
    await mandarPregunta(sock, p2, p2.sesionActiva[idx], idx, p2.sesionActiva.length);
}

// --- Menú principal ---
async function menuPractica(sock, from, p, msg) {
    const tests = p.tests || [];
    const leidos = (p.testLeidos || []).length;
    const bien = [...(p.hechas?.values() || [])].filter(v => v === 'bien').length;
    const mal = (p.hechas?.size || 0) - bien;
    const totalPreguntas = tests.reduce((n, t) => n + preguntasDe(t, p).length, 0);

    const texto = `📚 *PRÁCTICA PSICOTÉCNICA*
📖 Tests en el índice: ${tests.length}
✅ Tests leídos: ${leidos}
📊 Preguntas respondidas: ${bien + mal} de ${totalPreguntas} (✅ ${bien} · ❌ ${mal})
🔥 Racha: ${p.racha} día(s)
⏰ Reto diario: ${String(p.horaEnvio).padStart(2, '0')}:00 (hora Perú)
⚠️ Extra pendientes: ${p.extrasPendientes}

Elige una opción:`;

    // Con más de 3 botones WhatsApp los muestra mal: lista desplegable para las opciones
    const botones = [
        rapido('🎲 Reto diario', '.practica reto'),
        rapido('📖 Leer un test', '.practica leer'),
        rapido('📊 Mi progreso', '.practica progreso'),
        lista('Más opciones', [{ title: 'OPCIONES', rows: [
            { title: '⏰ Cambiar hora del reto', rowId: '.practica hora' },
            { title: '🔄 Recargar índice', rowId: '.practica recargar' },
            { title: '➡️ Continuar sesión', rowId: '.practica continuar' }
        ]}])
    ];
    await enviarBotones(sock, from, { texto, pie: 'SOSI CODEX', botones }, msg);
}

// --- Menú para elegir qué test leer (lista desplegable con todos) ---
async function menuLeerTest(sock, from, p, msg) {
    const filas = (p.tests || []).map(t => ({
        title: `${t.titulo} (págs. ${t.paginas})`,
        rowId: `.practica leer ${t.id}`
    }));
    if (!filas.length) {
        return sock.sendMessage(from, { text: '❌ No hay tests todavía. Sube indice.json junto a las imágenes.' }, { quoted: msg });
    }
    await enviarBotones(sock, from, {
        texto: '📖 ¿Qué test quieres leer?',
        pie: 'SOSI CODEX',
        botones: [lista('Toca para ver los tests', [{ title: 'TESTS', rows: filas }])]
    }, msg);
}

export default {
    command: 'practica',
    description: 'Práctica psicotécnica por tests con imágenes y botones',
    exec: async ({ sock, msg, from, args, sender }) => {
        const sub = (args[0] || '').toLowerCase();

        // ---- .practica resp <testId> <numero> <letra> (botón o lista) ----
        if (sub === 'resp' || sub === 'saltar') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || !p.sesionActiva?.length) return;
            if (numeroDe(from) !== p.numero) return; // solo el dueño responde

            const testId = parseInt(args[1], 10);
            const numero = parseInt(args[2], 10);
            const valor = sub === 'saltar' ? 'SALTO' : (args[3] || '').toUpperCase();
            if (!testId || !numero) return;

            const res = await procesarRespuesta(p, testId, numero, valor);
            if (!res) return;

            if (res.resultado === 'bien') {
                await sock.sendMessage(from, { text: `✅ ¡Correcto!` }, { quoted: msg });
            } else if (res.resultado === 'mal') {
                await sock.sendMessage(from, { text: `❌ Incorrecto. La respuesta era *${res.correcta || '?'}*.` }, { quoted: msg });
            } else {
                await sock.sendMessage(from, { text: `⏭ Saltada. La respuesta era *${res.correcta || '?'}*. Cuenta como fallo.` }, { quoted: msg });
            }

            // Siguiente pregunta de la sesión o cierre
            const p2 = await Practica.findOne({ clave: 'global' });
            const idx = p2.sesionActiva.findIndex(it => !it.respondida);
            if (idx !== -1) {
                await mandarPregunta(sock, p2, p2.sesionActiva[idx], idx, p2.sesionActiva.length);
            } else {
                await cerrarSesion(p2, from, sock);
            }
            return;
        }

        // ---- .practica continuar <testId>: botón "Ya terminé de leer" ----
        if (sub === 'continuar') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || numeroDe(from) !== p.numero) return;
            const testId = parseInt(args[1], 10);
            if (!testId) return;
            if (!(p.testLeidos || []).includes(testId)) {
                p.testLeidos = [...(p.testLeidos || []), testId];
                await p.save();
                const t = (p.tests || []).find(x => x.id === testId);
                await sock.sendMessage(from, { text: `✅ ${t?.titulo || 'Test'} marcado como leído.` });
            }
            return continuarTest(sock, from, p, testId, msg);
        }

        // ---- .practica reto: 1-10 preguntas al azar de tests ya leídos ----
        if (sub === 'reto' || sub === 'empezar') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || numeroDe(from) !== p.numero) return;
            return iniciarReto(sock, p, from, msg);
        }

        // ---- .practica leer [testId] ----
        if (sub === 'leer') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p) return;
            const testId = parseInt(args[1], 10);
            if (testId) return leerTest(sock, from, p, testId, msg);
            return menuLeerTest(sock, from, p, msg);
        }

        // ---- .practica hora [0-23] ----
        if (sub === 'hora') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p || numeroDe(from) !== p.numero) return;
            const h = parseInt(args[1], 10);
            if (isNaN(h) || h < 0 || h > 23) {
                const botones = [];
                for (const hh of [7, 8, 9, 18, 19, 20]) {
                    botones.push(rapido(`${hh}:00`, `.practica hora ${hh}`));
                }
                return enviarBotones(sock, from, { texto: '⏰ ¿A qué hora quieres el reto? (hora Perú)', pie: 'SOSI CODEX', botones }, msg);
            }
            p.horaEnvio = h;
            await p.save();
            return sock.sendMessage(from, { text: `✅ Enviaré el reto a las ${h}:00 (hora Perú).` });
        }

        // ---- .practica recargar: relee indice.json ----
        if (sub === 'recargar') {
            const p = await Practica.findOne({ clave: 'global' }) || new Practica({ clave: 'global' });
            const n = await sincronizarIndice(p);
            return sock.sendMessage(from, { text: n ? `✅ Índice recargado: ${n} tests.` : '❌ No pude leer indice.json (revisa el formato).' });
        }

        // ---- .practica progreso ----
        if (sub === 'progreso') {
            const p = await Practica.findOne({ clave: 'global' });
            if (!p) return;
            const bien = [...(p.hechas?.values() || [])].filter(v => v === 'bien').length;
            return sock.sendMessage(from, {
                text: `📊 *Progreso*\n\n✅ ${bien} bien\n❌ ${(p.hechas?.size || 0) - bien} mal\n📚 ${(p.testLeidos || []).length} tests leídos de ${(p.tests || []).length}\n🔥 Racha: ${p.racha} día(s)`
            }, { quoted: msg });
        }

        // ---- Sin subcomando: menú ----
        let p = await Practica.findOne({ clave: 'global' });
        if (!p) {
            p = new Practica({ clave: 'global', numero: numeroDe(sender) });
            await p.save();
        }
        await menuPractica(sock, from, p, msg);
    }
};

// --- Reto diario: 1-10 preguntas al azar de tests ya leídos ---
export async function iniciarReto(sock, p, from, msg) {
    if (!p.numero) { p.numero = numeroDe(from); await p.save(); }
    if (!(p.tests || []).length) {
        return sock.sendMessage(from, { text: '❌ No hay tests todavía. Sube indice.json y las imágenes al bot.' }, { quoted: msg });
    }
    if (!p.sesionActiva?.length || p.sesionTipo !== 'reto') {
        const leidos = (p.tests || []).filter(t => (p.testLeidos || []).includes(t.id));
        if (!leidos.length) {
            return sock.sendMessage(from, { text: '📖 Primero lee un test con *.practica leer*; el reto toma preguntas solo de tests leídos.' }, { quoted: msg });
        }
        const hechasSet = new Set([...(p.hechas || []).keys()]);
        const banco = leidos.flatMap(t => pendientesDe(t, p));
        const libres = banco.filter(q => !hechasSet.has(`${q.testId}-${q.numero}`));
        if (!libres.length) {
            return sock.sendMessage(from, { text: '🎉 ¡Ya respondiste todas las preguntas de los tests leídos! Lee otro test para más.' }, { quoted: msg });
        }
        const base = 1 + Math.floor(Math.random() * 10); // 1..10
        const cantidad = Math.min(base + (p.extrasPendientes || 0), libres.length);
        p.sesionActiva = libres.sort(() => Math.random() - 0.5).slice(0, cantidad).map(q => ({ ...q, respondida: '' }));
        p.sesionTipo = 'reto';
        p.extrasPendientes = 0;
        p.recordatoriosHoy = 0;
        await p.save();
    }
    const p2 = await Practica.findOne({ clave: 'global' });
    const idx = p2.sesionActiva.findIndex(it => !it.respondida);
    if (idx !== -1) {
        await mandarPregunta(sock, p2, p2.sesionActiva[idx], idx, p2.sesionActiva.length);
    } else {
        await cerrarSesion(p2, from, sock);
    }
}

// --- Cierra la sesión: racha, castigos y resumen ---
export async function cerrarSesion(p, from, sock) {
    const fallos = p.sesionActiva.filter(it => it.respondida === 'mal').length;
    const total = p.sesionActiva.length;
    const hoy = fechaLima();
    const eraReto = p.sesionTipo === 'reto';

    if (eraReto) {
        if (fallos === 0 && total > 0) {
            p.racha = (p.ultimoDiaCumplido === fechaAyer() || !p.ultimoDiaCumplido) ? p.racha + 1 : 1;
            p.ultimoDiaCumplido = hoy;
        } else {
            const extra = 2 + Math.floor(Math.random() * 4); // 2..5
            p.extrasPendientes += extra;
            p.racha = 0;
            p.ultimoDiaCumplido = hoy;
        }
    }
    p.sesionActiva = [];
    p.sesionTipo = '';
    p.recordatoriosHoy = 0;
    p.ultimoEnvio = hoy;
    await p.save();

    const frase = !eraReto
        ? '🏁 *Sesión de test terminada*. ¡Sigue con otro cuando quieras!'
        : (fallos === 0
            ? `🎉 ¡Reto perfecto! Racha: *${p.racha} día(s)*.`
            : `📉 ${fallos} fallo(s) de ${total}. Mañana tendrás *${p.extrasPendientes}* extra. Racha: *${p.racha}*.`);
    await sock.sendMessage(from, { text: frase });
}
