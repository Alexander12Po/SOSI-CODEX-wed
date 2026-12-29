import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { enviarBotones, rapido } from '../botones.js';

const RUTA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'Personalidad.json');
const OPCIONES = [
    'Rara vez o nunca',
    'Pocas veces',
    'Algunas veces',
    'Muchas veces',
    'Muy frecuentemente'
];
const TOTAL_PREGUNTAS = 15;
const sesiones = () => mongoose.connection.getClient().db().collection('personalidad_sessions');
let cache;

function bancoPersonalidad() {
    const mtime = fs.statSync(RUTA).mtimeMs;
    if (cache?.mtime === mtime) return cache.lista;

    const bruto = JSON.parse(fs.readFileSync(RUTA, 'utf8'));
    const lista = (Array.isArray(bruto) ? bruto : [])
        .map(q => ({
            n: Number.parseInt(q.n, 10),
            pregunta: String(q.pregunta || '').trim(),
            opciones: Array.isArray(q.opciones) ? q.opciones.map(String) : [],
            inversa: q.inversa === true
        }))
        .filter(q => Number.isInteger(q.n) && q.n > 0 && q.pregunta &&
            OPCIONES.every((opcion, i) => q.opciones[i] === opcion));
    cache = { mtime, lista };
    return lista;
}

function mezclar(lista) {
    const resultado = [...lista];
    for (let i = resultado.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [resultado[i], resultado[j]] = [resultado[j], resultado[i]];
    }
    return resultado;
}

function normalizarJid(jid) {
    const valor = String(jid || '').trim().toLowerCase();
    if (!valor.includes('@')) return '';
    const [usuario, dominio] = valor.split('@');
    const limpio = usuario.split(':')[0];
    return dominio === 'c.us' ? `${limpio}@s.whatsapp.net` : `${limpio}@${dominio}`;
}

function identidadesParticipante(msg, from, sender) {
    const key = msg.key || {};
    const ids = [key.participantAlt, key.participant];
    if (!String(from).endsWith('@g.us')) ids.push(key.remoteJidAlt, key.remoteJid, sender);
    let normalizados = ids.map(normalizarJid).filter(Boolean);
    if (!normalizados.length) normalizados = [normalizarJid(sender)].filter(Boolean);
    return [...new Set(normalizados)];
}

async function mandarPregunta(sock, from, sesion, q) {
    const botones = OPCIONES.map((opcion, indice) =>
        rapido(opcion, `.personalidad resp ${sesion._id} ${q.n} ${indice}`)
    );
    await enviarBotones(sock, from, {
        texto:
            `╭─────────────────\n` +
            `│ 🧩 *TEST DE PERSONALIDAD*\n` +
            `│ 📋 Pregunta *${sesion.indice + 1}* de *${sesion.preguntas.length}*\n` +
            `╰─────────────────\n\n` +
            `❓ *${q.pregunta}*\n\n` +
            `👇 _Toca tu respuesta_`,
        pie: 'SOSI CODEX · Práctica',
        botones
    });
}

async function iniciar(sock, msg, from, sender) {
    const banco = bancoPersonalidad();
    if (banco.length < TOTAL_PREGUNTAS) {
        return sock.sendMessage(from, { text: '❌ Personalidad.json no contiene suficientes preguntas válidas.' }, { quoted: msg });
    }

    const preguntas = mezclar(banco).slice(0, TOTAL_PREGUNTAS).map(q => q.n);
    const sesion = {
        _id: randomUUID(),
        chat: from,
        ownerAliases: identidadesParticipante(msg, from, sender),
        preguntas,
        indice: 0,
        currentN: preguntas[0],
        puntaje: 0,
        completada: false
    };
    await sesiones().insertOne(sesion);
    await mandarPregunta(sock, from, sesion, banco.find(q => q.n === preguntas[0]));
}

async function responder(sock, msg, from, sender, sessionId, n, opcion) {
    const col = sesiones();
    const sesion = await col.findOne({ _id: sessionId, chat: from });
    if (!sesion) {
        return sock.sendMessage(from, { text: 'Escribe personalidad para iniciar el tuyo.' }, { quoted: msg });
    }

    const identidades = identidadesParticipante(msg, from, sender);
    if (!sesion.ownerAliases.some(id => identidades.includes(id))) {
        return sock.sendMessage(from, { text: 'Este test pertenece a otra persona. Escribe personalidad para iniciar el tuyo.' }, { quoted: msg });
    }

    if (!Number.isInteger(opcion) || opcion < 0 || opcion >= OPCIONES.length ||
        sesion.currentN !== n || sesion.completada) return;
    const q = bancoPersonalidad().find(item => item.n === n);
    if (!q) return;

    const puntajeRespuesta = q.inversa ? OPCIONES.length - 1 - opcion : opcion;
    const indiceSiguiente = sesion.indice + 1;
    const siguienteN = sesion.preguntas[indiceSiguiente] ?? null;
    const actualizada = await col.findOneAndUpdate(
        {
            _id: sessionId,
            chat: from,
            currentN: n,
            indice: sesion.indice,
            completada: false,
            ownerAliases: { $in: identidades }
        },
        {
            $set: {
                indice: indiceSiguiente,
                currentN: siguienteN,
                completada: siguienteN === null
            },
            $inc: { puntaje: puntajeRespuesta }
        },
        { returnDocument: 'after' }
    );
    if (!actualizada) return;

    try {
        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        });
    } catch (err) {
        console.error('[personalidad] No se pudo enviar la reacción:', err.message);
    }

    if (siguienteN !== null) {
        await mandarPregunta(sock, from, actualizada, bancoPersonalidad().find(item => item.n === siguienteN));
        return;
    }

    const porcentaje = actualizada.puntaje / (TOTAL_PREGUNTAS * (OPCIONES.length - 1)) * 100;
    const estado = porcentaje >= 60 ? 'APTO' : 'INAPTO';
    await sock.sendMessage(from, {
        text:
            `🏁 *TEST TERMINADO*\n\n` +
            `📊 Resultado: *${porcentaje.toFixed(1)}%*\n` +
            `🎯 *${estado}*\n\n` +
            `_Resultado de práctica; no es una evaluación ni diagnóstico profesional._`
    });
}

export default {
    command: 'personalidad',
    description: 'Test de personalidad de práctica con 15 preguntas',
    exec: async ({ sock, msg, from, args, sender }) => {
        if (String(args?.[0] || '').toLowerCase() === 'resp') {
            const sessionId = String(args[1] || '');
            const n = Number.parseInt(args[2], 10);
            const opcion = Number.parseInt(args[3], 10);
            if (sessionId && Number.isInteger(n)) {
                await responder(sock, msg, from, sender, sessionId, n, opcion);
            }
            return;
        }
        await iniciar(sock, msg, from, sender);
    }
};
