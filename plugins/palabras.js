import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';
import { enviarBotones, rapido } from '../botones.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LETRAS = ['A', 'B', 'C', 'D'];
const TIPOS = {
    ant: { archivo: 'antonimos.json', nombre: 'ANTÓNIMOS' },
    sin: { archivo: 'sinonimos.json', nombre: 'SINÓNIMOS' }
};
const bancosCache = new Map();
const sesiones = () => mongoose.connection.getClient().db().collection('palabras_sessions');

function bancoPalabras(tipo) {
    const archivo = path.join(__dirname, '..', TIPOS[tipo].archivo);
    const mtime = fs.statSync(archivo).mtimeMs;
    const cache = bancosCache.get(tipo);
    if (cache?.mtime === mtime) return cache.lista;

    const bruto = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    const lista = (Array.isArray(bruto) ? bruto : [])
        .map(q => ({
            n: Number.parseInt(q.n, 10),
            pregunta: String(q.pregunta || '').trim(),
            opciones: Object.fromEntries(
                LETRAS.map(letra => [letra, String(q.opciones?.[letra] || '').trim()])
            ),
            clave: String(q.clave || '').trim().toUpperCase(),
            respuesta: String(q.respuesta || '').trim()
        }))
        .filter(q => Number.isInteger(q.n) && q.n > 0 && q.pregunta &&
            LETRAS.includes(q.clave) && q.opciones[q.clave]);
    bancosCache.set(tipo, { mtime, lista });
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

function textoPregunta(q) {
    return `❓ *${q.pregunta}*\n\n👇 _Toca tu respuesta_`;
}

async function mandarPregunta(sock, from, tipo, q) {
    const botones = LETRAS
        .filter(letra => q.opciones[letra])
        .map(letra => rapido(q.opciones[letra], `.palabras resp ${tipo} ${q.n} ${letra}`));
    await enviarBotones(sock, from, {
        texto: textoPregunta(q),
        pie: `SOSI CODEX · ${TIPOS[tipo].nombre}`,
        botones
    });
}

async function iniciarRonda(sock, msg, from, tipo) {
    const banco = bancoPalabras(tipo);
    if (!banco.length) {
        return sock.sendMessage(from, { text: `❌ No hay preguntas válidas en ${TIPOS[tipo].archivo}.` }, { quoted: msg });
    }

    const col = sesiones();
    const actual = await col.findOne({ _id: from });
    let usadas = Array.isArray(actual?.usadas?.[tipo]) ? actual.usadas[tipo] : [];
    if (usadas.length >= banco.length) usadas = [];
    const disponibles = banco.filter(q => !usadas.includes(q.n));
    const preguntas = mezclar(disponibles).slice(0, 50).map(q => q.n);
    const sesion = {
        tipo,
        preguntas,
        indice: 0,
        currentN: preguntas[0],
        aciertos: 0,
        completada: false
    };

    await col.updateOne(
        { _id: from },
        { $set: { [`usadas.${tipo}`]: usadas, [`sessions.${tipo}`]: sesion } },
        { upsert: true }
    );
    const q = banco.find(item => item.n === preguntas[0]);
    await mandarPregunta(sock, from, tipo, q);
}

async function responder(sock, msg, from, tipo, n, letra) {
    const banco = bancoPalabras(tipo);
    const q = banco.find(item => item.n === n);
    if (!q || !LETRAS.includes(letra)) return;

    const col = sesiones();
    const actual = await col.findOne({ _id: from });
    const sessionPath = `sessions.${tipo}`;
    const sesion = actual?.sessions?.[tipo];
    if (!sesion || !sesion.preguntas.includes(n)) return;

    const bien = letra === q.clave;
    try {
        await sock.sendMessage(from, {
            react: { text: bien ? '✅' : '❌', key: msg.key }
        });
    } catch (err) {
        console.error('[palabras] No se pudo enviar la reacción:', err.message);
    }

    if (sesion.currentN !== n || sesion.completada) return;

    const indiceSiguiente = sesion.indice + 1;
    const siguienteN = sesion.preguntas[indiceSiguiente] ?? null;
    const actualizada = await col.findOneAndUpdate(
        {
            _id: from,
            [`${sessionPath}.currentN`]: n,
            [`${sessionPath}.indice`]: sesion.indice,
            [`${sessionPath}.completada`]: false
        },
        {
            $addToSet: { [`usadas.${tipo}`]: n },
            $set: {
                [`${sessionPath}.indice`]: indiceSiguiente,
                [`${sessionPath}.currentN`]: siguienteN,
                [`${sessionPath}.completada`]: siguienteN === null
            },
            $inc: { [`${sessionPath}.aciertos`]: bien ? 1 : 0 }
        },
        { returnDocument: 'after' }
    );
    if (!actualizada) return;

    if (!bien) {
        const correcta = q.opciones[q.clave] || q.respuesta;
        await sock.sendMessage(from, { text: `❌ La palabra correcta es *${correcta}*.` });
    }

    if (siguienteN !== null) {
        const siguiente = banco.find(item => item.n === siguienteN);
        await mandarPregunta(sock, from, tipo, siguiente);
        return;
    }

    await sock.sendMessage(from, {
        text:
            `🏁 *Ronda terminada*\n\n` +
            `✅ Aciertos: *${actualizada.sessions[tipo].aciertos}/${actualizada.sessions[tipo].preguntas.length}*`
    });
}

export default {
    command: 'palabras',
    description: 'Practica antónimos y sinónimos con preguntas interactivas',
    exec: async ({ sock, msg, from, args }) => {
        const sub = String(args?.[0] || '').toLowerCase();

        if (sub === 'resp') {
            const tipo = String(args[1] || '').toLowerCase();
            const n = Number.parseInt(args[2], 10);
            const letra = String(args[3] || '').trim().toUpperCase();
            if (TIPOS[tipo] && Number.isInteger(n)) {
                await responder(sock, msg, from, tipo, n, letra);
            }
            return;
        }

        if (TIPOS[sub]) {
            await iniciarRonda(sock, msg, from, sub);
            return;
        }

        if (sub) {
            return sock.sendMessage(from, { text: 'Usa *.palabras*, *.palabras ant* o *.palabras sin*.' }, { quoted: msg });
        }

        await enviarBotones(sock, from, {
            texto: '🧠 *ANTÓNIMOS Y SINÓNIMOS*\n\nElige una práctica:',
            pie: 'SOSI CODEX · Palabras',
            botones: [
                rapido('ANTÓNIMOS', '.palabras ant'),
                rapido('SINÓNIMOS', '.palabras sin')
            ]
        }, msg);
    }
};
