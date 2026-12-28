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

// Se lee una vez y se cachea; si el archivo cambia, se rele solo.
let cacheBanco = null;
export function bancoCultura() {
    try {
        const mtime = fs.statSync(RUTA_CULTURA).mtimeMs;
        if (cacheBanco && cacheBanco.mtime === mtime) return cacheBanco.lista;
        const bruto = JSON.parse(fs.readFileSync(RUTA_CULTURA, 'utf8'));
        const lista = (Array.isArray(bruto) ? bruto : [])
            .map(q => ({
                n: parseInt(q.n, 10),
                pregunta: String(q.pregunta || '').trim(),
                opciones: q.opciones && typeof q.opciones === 'object' ? q.opciones : {},
                clave: String(q.clave || '').trim().toUpperCase()
            }))
            .filter(q => q.n > 0 && q.pregunta && LETRAS.includes(q.clave) && LETRAS.some(l => q.opciones[l]));
        cacheBanco = { mtime, lista };
        return lista;
    } catch {
        return [];
    }
}

function numeroDe(jid) {
    return String(jid || '').split('@')[0].split(':')[0];
}

export function claveParticipante(chat, jid) {
    const participante = String(jid || '').trim();
    if (!participante) throw new Error('JID de participante requerido');
    return `${esGrupo(chat) ? 'group' : 'direct'}|${chat || 'direct'}|${participante}`;
}

export function rendimiento(bien, total) {
    return total > 0 ? Number(((bien / total) * 100).toFixed(2)) : 0;
}

export function esGrupo(jid) {
    return String(jid || '').endsWith('@g.us');
}

// ── Estilo común de todos los mensajes ──────────────────────────────
const PIE = '🛡️ SOSI CODEX · Cultura General';
const barraProgreso = (idx, total) =>
    total > 1 ? `${'▰'.repeat(idx + 1)}${'▱'.repeat(total - idx - 1)}  ${idx + 1}/${total}` : '';

function textoDe(q, idx, total) {
    const opciones = LETRAS
        .filter(l => q.opciones[l])
        .map(l => `*${l}.*  ${q.opciones[l]}`)
        .join('\n');
    return (
        `╭─────────────────\n` +
        `│ 🧠 *CULTURA GENERAL*\n` +
        `│ 📋 Pregunta *${idx + 1}* de *${total}*\n` +
        `│ ${barraProgreso(idx, total)}\n` +
        `╰─────────────────\n\n` +
        `❓ *${q.pregunta}*\n\n` +
        `${opciones}\n\n` +
        `👇 _Toca tu respuesta_`
    );
}

// Envía UNA pregunta con sus 4 botones. Cada botón lleva el número de la
// pregunta en su id (.cultura resp <n> <letra>), así un toque siempre sabe
// a qué pregunta pertenece.
export async function mandarPregunta(sock, jid, q, idx, total) {
    const botones = LETRAS.filter(l => q.opciones[l]).map(l => rapido(l, `.cultura resp ${q.n} ${l}`));
    await enviarBotones(sock, jid, {
        texto: textoDe(q, idx, total),
        pie: PIE,
        botones
    });
}

// Manda la siguiente pregunta pendiente de la sesión. Salta las preguntas
// que ya no existan en cultura.json (para no trabar la sesión). Devuelve
// true si envió algo, false si la sesión ya terminó.
export async function mandarSiguiente(sock, jid, doc) {
    const b = bancoCultura();
    for (let i = 0; i < doc.sesion.length; i++) {
        const item = doc.sesion[i];
        if (item.respondida) continue;
        const q = b.find(x => x.n === item.n);
        if (!q) {
            item.respondida = 'bien';
            await doc.save();
            continue;
        }
        await mandarPregunta(sock, jid, q, i, doc.sesion.length);
        return true;
    }
    return false;
}

// Arma la sesión del día si no hay una activa: 1-10 preguntas al azar
// (más las extras por castigo), sin repetir hasta agotar el banco.
// Devuelve true si quedó una sesión lista para usar.
export async function iniciarSesionReto(doc) {
    if (doc.sesion?.length && doc.sesionTipo === 'reto') return true;
    const b = bancoCultura();
    if (!b.length) return false;
    let libres = b.filter(q => !doc.respondidas?.has(String(q.n)));
    if (!libres.length) {
        // Banco agotado: empieza un ciclo nuevo desde cero
        await Cultura.updateOne({ clave: doc.clave }, { $set: { respondidas: {} } });
        doc.respondidas = new Map();
        libres = b;
    }
    // Las 15 preguntas del reto son compartidas por todos los participantes
    // del mismo chat. Cada documento individual conserva su propio avance.
    const hoy = fechaLima();
    const chat = doc.chat || (doc.tipoChat === 'direct' ? 'direct' : '');
    const claveCompartida = `shared|${chat}|${hoy}`;
    let compartido = await Cultura.findOne({ clave: claveCompartida });
    if (!compartido?.sesion?.length) {
        const cantidad = Math.min(15, libres.length);
        const preguntas = libres.sort(() => Math.random() - 0.5).slice(0, cantidad).map(q => ({ n: q.n, respondida: '' }));
        try {
            compartido = await Cultura.create({
                clave: claveCompartida,
                chat,
                tipoChat: doc.tipoChat || '',
                sesion: preguntas,
                sesionTipo: 'compartido',
                ultimoEnvio: hoy
            });
        } catch {
            compartido = await Cultura.findOne({ clave: claveCompartida });
        }
    }
    if (!compartido?.sesion?.length) return false;

    doc.sesion = compartido.sesion.map(item => ({ n: item.n, respondida: '', letra: '', respondidaAt: null }));
    doc.sesionTipo = 'reto';
    doc.sesionId = `${hoy}-${String(Date.now())}-${doc.jid || doc.numero || 'participante'}`;
    doc.recordatoriosHoy = 0;
    await doc.save();
    return true;
}

// Cierra la sesión del día: racha y castigo. Si todo salió bien sube la
// racha; si hubo fallos, cae la racha y se acumulan 2-5 preguntas extra.
export async function cerrarSesion(doc, sock, jid) {
    if (doc.sesionTipo !== 'reto') return;
    const fallos = doc.sesion.filter(it => it.respondida === 'mal').length;
    const aciertos = doc.sesion.filter(it => it.respondida === 'bien').length;
    const total = doc.sesion.length;
    const hoy = fechaLima();
    if (fallos === 0 && total > 0) {
        doc.racha = (doc.ultimoDiaCumplido === fechaAyer() || !doc.ultimoDiaCumplido) ? doc.racha + 1 : 1;
        doc.ultimoDiaCumplido = hoy;
    } else {
        doc.extrasPendientes += 2 + Math.floor(Math.random() * 4); // 2..5
        doc.racha = 0;
        doc.ultimoDiaCumplido = hoy;
    }
    const yaRegistrado = (doc.historial || []).some(h => h.sesionId === doc.sesionId);
    if (!yaRegistrado) {
        doc.historial.push({
            sesionId: doc.sesionId,
            fecha: hoy,
            aciertos,
            errores: fallos,
            preguntas: total,
            rendimiento: rendimiento(aciertos, total)
        });
    }
    doc.sesion = [];
    doc.sesionTipo = '';
    doc.recordatoriosHoy = 0;
    doc.ultimoEnvio = hoy;
    await doc.save();

    if (total > 0) {
        const nombre = String(doc.nombre || '').trim() || `Participante ${doc.numero || ''}`.trim();
        const numero = doc.numero ? `+${doc.numero}` : 'No disponible';
        await enviarBotones(sock, jid, {
            texto:
                `╭─────────────────\n` +
                `│ 🏁 *RETO TERMINADO*\n` +
                `╰─────────────────\n\n` +
                `📊 *RESULTADO INDIVIDUAL*\n\n` +
                `👤 Dirigido a: *${nombre}*\n` +
                `📱 Participante: *${numero}*\n\n` +
                `━━━━━━━━━━━━━━━━━━\n\n` +
                `✅ Aciertos: *${aciertos}*\n` +
                `❌ Fallos: *${fallos}*\n` +
                `📚 Preguntas: *${total}*\n\n` +
                `📈 Rendimiento: *${rendimiento(aciertos, total).toFixed(2)} %*\n` +
                `🔥 Racha: *${doc.racha} días*\n` +
                `⚠️ Preguntas extras: *${doc.extrasPendientes}*`,
            pie: PIE,
            botones: [rapido('📊 Mi progreso', '.cultura progreso'), rapido('⏰ Cambiar hora', '.cultura hora')]
        });
    }
}

export default {
    command: 'cultura',
    description: 'Práctica diaria de cultura general con botones',
    exec: async ({ sock, msg, from, args, sender, pushName }) => {
        const sub = (args[0] || '').toLowerCase();
        const participanteJid = String(sender || msg.key.participant || msg.key.remoteJid || '').trim();
        const clave = claveParticipante(from, participanteJid);

        let doc = await Cultura.findOne({ clave });
        if (!doc) {
            doc = new Cultura({
                clave,
                jid: participanteJid,
                numero: numeroDe(participanteJid),
                nombre: String(pushName || '').trim(),
                chat: from,
                tipoChat: esGrupo(from) ? 'group' : 'direct'
            });
            await doc.save();
        }
        let perfilCambio = false;
        if (!doc.jid) { doc.jid = participanteJid; perfilCambio = true; }
        if (!doc.numero) { doc.numero = numeroDe(participanteJid); perfilCambio = true; }
        if (pushName && doc.nombre !== String(pushName).trim()) { doc.nombre = String(pushName).trim(); perfilCambio = true; }
        if (!doc.chat) { doc.chat = from; perfilCambio = true; }
        if (!doc.tipoChat) { doc.tipoChat = esGrupo(from) ? 'group' : 'direct'; perfilCambio = true; }
        if (perfilCambio) await doc.save();

        // Sin control de dueño: cualquier participante de cualquier grupo o
        // chat puede iniciar el reto y responder.

        // ---- .cultura resp <n> <letra> (pulsación de botón) ----
        if (sub === 'resp') {
            const n = parseInt(args[1], 10);
            const letra = String(args[2] || '').trim().toUpperCase();
            const q = bancoCultura().find(x => x.n === n);
            if (!q || !LETRAS.includes(letra)) return;

            // La pregunta publicada en el grupo también puede ser la primera
            // interacción de otro miembro. Prepara su sesión individual con
            // el mismo cuestionario compartido antes de aceptar la respuesta.
            if (!doc.sesion?.length || doc.sesionTipo !== 'reto') {
                if (!(await iniciarSesionReto(doc))) return;
                doc = await Cultura.findOne({ clave });
                if (!doc?.sesion?.some(item => item.n === n && !item.respondida)) return;
            }

            const bien = letra === q.clave;
            // Reacción SIEMPRE (✅/❌) para quien toque
            await sock.sendMessage(from, { react: { text: bien ? '✅' : '❌', key: msg.key } }).catch(() => {});

            const resultado = bien ? 'bien' : 'mal';
            const cambios = {
                'sesion.$.respondida': resultado,
                'sesion.$.letra': letra,
                'sesion.$.respondidaAt': new Date()
            };
            cambios[`respondidas.${n}`] = resultado;
            const reclamado = await Cultura.findOneAndUpdate(
                { clave, sesionTipo: 'reto', sesion: { $elemMatch: { n, respondida: '' } } },
                {
                    $set: cambios,
                    $inc: bien ? { aciertos: 1, progresoAcumulado: 1 } : { errores: 1, progresoAcumulado: 1 },
                    $push: {
                        respuestas: {
                            n,
                            letra,
                            resultado,
                            sesionId: doc.sesionId,
                            fecha: new Date()
                        }
                    }
                },
                { new: true }
            );
            if (!reclamado) return;
            reclamado.respondidas.set(String(n), bien ? 'bien' : 'mal');
            await reclamado.save();

            // En grupos solo la reacción, sin mensaje. En el chat personal,
            // los aciertos quedan en silencio y solo se avisa el fallo.
            if (!esGrupo(from) && !bien) {
                await sock.sendMessage(from, {
                    text:
                        `╭─────────────────\n` +
                        `│ 📌 *RESPUESTA CORRECTA*\n` +
                        `╰─────────────────\n\n` +
                        `*${q.clave}.*  ${q.opciones[q.clave] || ''}`
                });
            }

            if (!(await mandarSiguiente(sock, from, reclamado))) {
                await cerrarSesion(reclamado, sock, from);
            }
            return;
        }

        // ---- cultura: empieza o continúa la sesión del día ----
        if (!sub || sub === 'reto' || sub === 'empezar') {
            if (!(await iniciarSesionReto(doc))) {
                return sock.sendMessage(from, { text: '❌ No encontré cultura.json en el proyecto. Súbelo a la raíz del repositorio (junto a zen.js).' }, { quoted: msg });
            }
            const d2 = await Cultura.findOne({ clave });
            if (!(await mandarSiguiente(sock, from, d2))) {
                await cerrarSesion(d2, sock, from);
            }
            return;
        }

        // ---- .cultura progreso ----
        if (sub === 'progreso') {
            const b = bancoCultura();
            const bien = [...(doc.respondidas?.values() || [])].filter(v => v === 'bien').length;
            const mal = (doc.respondidas?.size || 0) - bien;
            return sock.sendMessage(from, {
                text:
                    `╭─────────────────\n` +
                    `│ 📊 *MI PROGRESO*\n` +
                    `╰─────────────────\n\n` +
                    `✅ Aciertos: *${bien}*\n` +
                    `❌ Fallos: *${mal}*\n` +
                    `📚 Ciclo actual: *${doc.respondidas?.size || 0}* de *${b.length}* preguntas\n` +
                    `🔥 Racha: *${doc.racha} día(s)*\n` +
                    `⚠️ Preguntas extra: *${doc.extrasPendientes}*`
            }, { quoted: msg });
        }

        // ---- .cultura hora [0-23] ----
        if (sub === 'hora') {
            const h = parseInt(args[1], 10);
            if (isNaN(h) || h < 0 || h > 23) {
                const botones = [7, 8, 9, 18, 19, 20].map(hh => rapido(`${hh}:00`, `.cultura hora ${hh}`));
                return enviarBotones(sock, from, {
                    texto:
                        `╭─────────────────\n` +
                        `│ ⏰ *HORA DEL RETO*\n` +
                        `╰─────────────────\n\n` +
                        `¿A qué hora quieres el reto diario? _(hora Perú)_`,
                    pie: PIE,
                    botones
                }, msg);
            }
            await Cultura.updateOne({ clave: 'global' }, { $set: { horaEnvio: h } }, { upsert: true });
            return sock.sendMessage(from, {
                text:
                    `╭─────────────────\n` +
                    `│ ✅ *HORA ACTUALIZADA*\n` +
                    `╰─────────────────\n\n` +
                    `⏰ Enviaré el reto a las *${h}:00* (hora Perú).`
            });
        }

        // ---- cultura menu ----
        const bien = [...(doc.respondidas?.values() || [])].filter(v => v === 'bien').length;
        const mal = (doc.respondidas?.size || 0) - bien;
        const programacion = await Cultura.findOne({ clave: 'global' }).select('horaEnvio');
        const texto =
            `╭─────────────────\n` +
            `│ 🧠 *CULTURA GENERAL*\n` +
            `│ 👮 PNP · SOSI CODEX\n` +
            `╰─────────────────\n\n` +
            `✅ Aciertos: *${bien}*   ❌ Fallos: *${mal}*\n` +
            `🔥 Racha: *${doc.racha} día(s)*\n` +
            `⏰ Reto diario: *${String(programacion?.horaEnvio ?? 8).padStart(2, '0')}:00* (hora Perú)\n` +
            `⚠️ Preguntas extra: *${doc.extrasPendientes}*\n\n` +
            `👥 _Todos pueden participar._ Elige una opción:`;
        const botones = [
            rapido('🎲 Reto diario', '.cultura reto'),
            rapido('📊 Mi progreso', '.cultura progreso'),
            rapido('⏰ Cambiar hora', '.cultura hora')
        ];
        await enviarBotones(sock, from, { texto, pie: PIE, botones }, msg);
    }
};
