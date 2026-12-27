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

export function esGrupo(jid) {
    return String(jid || '').endsWith('@g.us');
}

// Estilo común de todos los mensajes
const PIE = '👮 PNP • SOSI CODEX';
const LINEA = '━━━━━━━━━━━━━━━━━━';
const cabecera = titulo => `👮 \`${titulo}\`\n${LINEA}`;

function textoDe(q, idx, total) {
    const barra = total > 1 ? `\n${'▰'.repeat(idx + 1)}${'▱'.repeat(total - idx - 1)}` : '';
    const opciones = LETRAS.filter(l => q.opciones[l]).map(l => `\`${l}\`  ${q.opciones[l]}`).join('\n\n');
    return `${cabecera('CULTURA GENERAL · PNP')}\n📋 *Pregunta ${idx + 1} de ${total}*${barra}\n\n> ❓ *${q.pregunta}*\n\n${opciones}\n${LINEA}\n🎯 _Marca tu respuesta_`;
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
        await Cultura.updateOne({ clave: 'global' }, { $set: { respondidas: {} } });
        doc.respondidas = new Map();
        libres = b;
    }
    const cantidad = Math.min(1 + Math.floor(Math.random() * 10) + (doc.extrasPendientes || 0), libres.length);
    doc.sesion = libres.sort(() => Math.random() - 0.5).slice(0, cantidad).map(q => ({ n: q.n, respondida: '' }));
    doc.sesionTipo = 'reto';
    doc.extrasPendientes = 0;
    doc.recordatoriosHoy = 0;
    await doc.save();
    return true;
}

// Cierra la sesión del día: racha y castigo. Si todo salió bien sube la
// racha; si hubo fallos, cae la racha y se acumulan 2-5 preguntas extra.
export async function cerrarSesion(doc, sock, jid) {
    const fallos = doc.sesion.filter(it => it.respondida === 'mal').length;
    const total = doc.sesion.length;
    const hoy = fechaLima();
    const enGrupo = esGrupo(jid);

    if (fallos === 0 && total > 0) {
        doc.racha = (doc.ultimoDiaCumplido === fechaAyer() || !doc.ultimoDiaCumplido) ? doc.racha + 1 : 1;
        doc.ultimoDiaCumplido = hoy;
    } else {
        doc.extrasPendientes += 2 + Math.floor(Math.random() * 4); // 2..5
        doc.racha = 0;
        doc.ultimoDiaCumplido = hoy;
    }
    doc.sesion = [];
    doc.sesionTipo = '';
    doc.recordatoriosHoy = 0;
    doc.ultimoEnvio = hoy;
    await doc.save();

    if (!enGrupo) {
        const titulo = fallos === 0 ? '🏅 *¡Excelente, sin fallos!*' : `📉 *${fallos} fallo(s) de ${total}*`;
        await enviarBotones(sock, jid, {
            texto: `${cabecera('RETO TERMINADO')}\n${titulo}\n\n✅ Aciertos: *${total - fallos}*\n🔥 Racha: *${doc.racha} día(s)*\n⚠️ Preguntas extra pendientes: *${doc.extrasPendientes}*`,
            pie: PIE,
            botones: [rapido('📊 Mi progreso', '.cultura progreso'), rapido('⏰ Cambiar hora', '.cultura hora')]
        });
    }
}

export default {
    command: 'cultura',
    description: 'Práctica diaria de cultura general con botones',
    exec: async ({ sock, msg, from, args, sender }) => {
        const sub = (args[0] || '').toLowerCase();

        let doc = await Cultura.findOne({ clave: 'global' });
        if (!doc) {
            doc = new Cultura({ clave: 'global', numero: numeroDe(sender) });
            await doc.save();
        }
        if (!doc.numero) { doc.numero = numeroDe(sender); await doc.save(); }

        const esDueno = numeroDe(sender) === doc.numero;

        // ---- .cultura resp <n> <letra> (pulsación de botón) ----
        if (sub === 'resp') {
            const n = parseInt(args[1], 10);
            const letra = String(args[2] || '').trim().toUpperCase();
            const q = bancoCultura().find(x => x.n === n);
            if (!q || !LETRAS.includes(letra)) return;

            const bien = letra === q.clave;
            // Reacción SIEMPRE (✅/❌) para quien toque, dueño o no
            await sock.sendMessage(from, { react: { text: bien ? '✅' : '❌', key: msg.key } }).catch(() => {});

            // Solo el dueño avanza la sesión. Reclamo atómico: si llegan dos
            // toques casi juntos (grupo grande), solo el primero marca la
            // pregunta, así nunca se salta ni se duplica.
            if (!esDueno) return;
            const reclamado = await Cultura.findOneAndUpdate(
                { clave: 'global', sesion: { $elemMatch: { n, respondida: '' } } },
                { $set: { 'sesion.$.respondida': bien ? 'bien' : 'mal' } },
                { new: true }
            );
            if (!reclamado) return;
            reclamado.respondidas.set(String(n), bien ? 'bien' : 'mal');
            await reclamado.save();

            // En grupos solo la reacción, sin mensaje. En el chat personal,
            // los aciertos quedan en silencio y solo se avisa el fallo.
            if (!esGrupo(from) && !bien) {
                await sock.sendMessage(from, { text: `📌 Respuesta correcta:\n\`${q.clave}\`  *${q.opciones[q.clave] || ''}*` });
            }

            if (!(await mandarSiguiente(sock, from, reclamado))) {
                await cerrarSesion(reclamado, sock, from);
            }
            return;
        }

        // ---- cultura: empieza o continúa la sesión del día ----
        if (!sub || sub === 'reto' || sub === 'empezar') {
            if (!esDueno) return;
            if (!(await iniciarSesionReto(doc))) {
                return sock.sendMessage(from, { text: '❌ No encontré cultura.json en el proyecto. Súbelo a la raíz del repositorio (junto a zen.js).' }, { quoted: msg });
            }
            const d2 = await Cultura.findOne({ clave: 'global' });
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
                text: `${cabecera('MI PROGRESO')}\n✅ ${bien} bien\n❌ ${mal} mal\n📚 Ciclo actual: ${doc.respondidas?.size || 0} de ${b.length} preguntas\n🔥 Racha: ${doc.racha} día(s)\n⚠️ Extra pendientes: ${doc.extrasPendientes}`
            }, { quoted: msg });
        }

        // ---- .cultura hora [0-23] ----
        if (sub === 'hora') {
            if (!esDueno) return;
            const h = parseInt(args[1], 10);
            if (isNaN(h) || h < 0 || h > 23) {
                const botones = [7, 8, 9, 18, 19, 20].map(hh => rapido(`${hh}:00`, `.cultura hora ${hh}`));
                return enviarBotones(sock, from, { texto: `${cabecera('HORA DEL RETO')}\n⏰ ¿A qué hora lo quieres? (hora Perú)`, pie: PIE, botones }, msg);
            }
            doc.horaEnvio = h;
            await doc.save();
            return sock.sendMessage(from, { text: `✅ Enviaré el reto de cultura a las ${h}:00 (hora Perú).` });
        }

        // ---- cultura menu ----
        const bien = [...(doc.respondidas?.values() || [])].filter(v => v === 'bien').length;
        const mal = (doc.respondidas?.size || 0) - bien;
        const texto = `${cabecera('CULTURA GENERAL · PNP')}\n📊 Respondidas: ${bien + mal} (✅ ${bien} · ❌ ${mal})\n🔥 Racha: ${doc.racha} día(s)\n⏰ Reto diario: ${String(doc.horaEnvio).padStart(2, '0')}:00 (hora Perú)\n⚠️ Extra pendientes: ${doc.extrasPendientes}\n\nElige una opción:`;
        const botones = [
            rapido('🎲 Reto diario', '.cultura reto'),
            rapido('📊 Mi progreso', '.cultura progreso'),
            rapido('⏰ Cambiar hora', '.cultura hora')
        ];
        await enviarBotones(sock, from, { texto, pie: PIE, botones }, msg);
    }
};
