import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';
import { enviarBotones, rapido } from '../botones.js';

const RUTA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'Series.json');
const LETRAS = ['A', 'B', 'C', 'D'];
const TAMANO_RONDA = 10;
let cache;
const sesiones = () => mongoose.connection.getClient().db().collection('series_sessions');

function bancoSeries() {
    const mtime = fs.statSync(RUTA).mtimeMs;
    if (cache?.mtime === mtime) return cache.lista;

    const bruto = JSON.parse(fs.readFileSync(RUTA, 'utf8'));
    const lista = (Array.isArray(bruto) ? bruto : [])
        .map(q => ({
            n: Number.parseInt(q.n, 10),
            pregunta: String(q.pregunta || '').trim(),
            respuesta: String(q.respuesta || '').trim(),
            opciones: Object.fromEntries(
                LETRAS.map(letra => [letra, String(q.opciones?.[letra] || '').trim()])
            ),
            clave: String(q.clave || '').trim().toUpperCase()
        }))
        .filter(q => Number.isInteger(q.n) && q.n > 0 && q.pregunta &&
            LETRAS.includes(q.clave) && q.opciones[q.clave]);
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

async function mandarPregunta(sock, from, q, indice, total) {
    const botones = LETRAS
        .filter(letra => q.opciones[letra])
        .map(letra => rapido(q.opciones[letra], `.series resp ${q.n} ${letra}`));
    await enviarBotones(sock, from, {
        texto:
            `╭─────────────────\n` +
            `│ 🔢 *SERIES NUMÉRICAS*\n` +
            `│ 📋 Pregunta *${indice + 1}* de *${total}*\n` +
            `╰─────────────────\n\n` +
            `❓ *${q.pregunta}*\n\n` +
            `👇 _Toca tu respuesta_`,
        pie: 'SOSI CODEX · Series',
        botones
    });
}

async function iniciar(sock, msg, from) {
    const banco = bancoSeries();
    if (!banco.length) {
        return sock.sendMessage(from, { text: '❌ No hay preguntas válidas en Series.json.' }, { quoted: msg });
    }

    const preguntas = mezclar(banco).slice(0, TAMANO_RONDA).map(q => q.n);
    const sesion = {
        preguntas,
        indice: 0,
        currentN: preguntas[0],
        aciertos: 0,
        completada: false
    };
    await sesiones().updateOne({ _id: from }, { $set: { session: sesion } }, { upsert: true });
    await mandarPregunta(sock, from, banco.find(q => q.n === preguntas[0]), 0, preguntas.length);
}

async function responder(sock, msg, from, n, letra) {
    const banco = bancoSeries();
    const q = banco.find(item => item.n === n);
    if (!q || !LETRAS.includes(letra)) return;

    const col = sesiones();
    const actual = await col.findOne({ _id: from });
    const sesion = actual?.session;
    if (!sesion || sesion.currentN !== n || sesion.completada) return;

    const bien = letra === q.clave;
    const siguienteIndice = sesion.indice + 1;
    const siguienteN = sesion.preguntas[siguienteIndice] ?? null;
    const actualizada = await col.findOneAndUpdate(
        {
            _id: from,
            'session.currentN': n,
            'session.indice': sesion.indice,
            'session.completada': false
        },
        {
            $set: {
                'session.indice': siguienteIndice,
                'session.currentN': siguienteN,
                'session.completada': siguienteN === null
            },
            $inc: { 'session.aciertos': bien ? 1 : 0 }
        },
        { returnDocument: 'after' }
    );
    if (!actualizada) return;

    await sock.sendMessage(from, {
        react: { text: bien ? '✅' : '❌', key: msg.key }
    });
    if (!bien) {
        const correcta = q.opciones[q.clave] || q.respuesta;
        await sock.sendMessage(from, { text: `❌ El número correcto es *${correcta}*.` });
    }

    if (siguienteN !== null) {
        await mandarPregunta(sock, from, banco.find(item => item.n === siguienteN), siguienteIndice, sesion.preguntas.length);
        return;
    }

    await sock.sendMessage(from, {
        text: `🏁 *Ronda terminada*\n\n✅ Aciertos: *${actualizada.session.aciertos}/${actualizada.session.preguntas.length}*`
    });
}

export default {
    command: 'series',
    description: 'Practica series numéricas con preguntas interactivas',
    exec: async ({ sock, msg, from, args }) => {
        if (String(args?.[0] || '').toLowerCase() === 'resp') {
            const n = Number.parseInt(args[1], 10);
            const letra = String(args[2] || '').trim().toUpperCase();
            if (Number.isInteger(n)) await responder(sock, msg, from, n, letra);
            return;
        }
        await iniciar(sock, msg, from);
    }
};
