import mongoose from 'mongoose';
import { botConfig } from './config.js';

// Programador del RETO DIARIO (datos en Mongo, base SOSI-CODEX, colecciones practica_*).
// IMPORTANTE: este archivo está en la RAÍZ del proyecto, así que sus imports
// son './...' (NO '../...': esa ruta era la causa del ERR_MODULE_NOT_FOUND en Render).

const HORA_ENVIO = parseInt(process.env.PRACTICA_HORA || '8', 10); // hora Lima
const MAX_RECORDATORIOS = 3;      // máximo de recordatorios por día
const INTERVALO_MS = 2 * 60 * 60 * 1000; // cada 2 horas

const dia = (atras = 0) => new Date(Date.now() - atras * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const horaLima = () => parseInt(new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: 'numeric', hour12: false }).format(new Date()), 10);

const col = (n) => mongoose.connection.getClient().db('SOSI-CODEX').collection('practica_' + n);

// Avisa al dueño si todavía no cumple el reto de hoy. Los castigos (+2 a 5
// extra), la racha y las preguntas las calcula plugins/reto.js al usar .reto.
export async function revisarReto(sock) {
    const numero = botConfig.ownerNumber;
    if (!numero || mongoose.connection.readyState !== 1) return;

    const u = await col('usuarios').findOne({ _id: numero });
    if (u?.dia === dia()) return; // ya cumplió hoy

    // El contador de recordatorios se reinicia cada día
    const hoy = dia();
    const hechosHoy = u?.recordatorioDia === hoy ? (u.recordatorios || 0) : 0;
    if (hechosHoy >= MAX_RECORDATORIOS) return;
    if (u?.ultimoRecordatorio && Date.now() - u.ultimoRecordatorio.getTime() < INTERVALO_MS) return;

    const extra = (u?.falto || (u?.cola?.length)) ? '\n⚠️ Hoy tienes preguntas extra por castigo.' : '';
    await sock.sendMessage(`${numero}@s.whatsapp.net`, {
        text: `⏰ *Reto pendiente:* escribe *.reto* para las preguntas de hoy.${extra}\n🔥 Racha: ${u?.racha || 0} día(s)`
    });
    await col('usuarios').updateOne(
        { _id: numero },
        { $set: { recordatorios: hechosHoy + 1, recordatorioDia: hoy, ultimoRecordatorio: new Date() } },
        { upsert: true }
    );
}

// Chequeo por minuto: a partir de HORA_ENVIO (hora Perú) avisa y recuerda cada 2 h.
export function iniciarProgramador(sock) {
    setInterval(() => {
        (async () => {
            if (horaLima() < HORA_ENVIO) return;
            await revisarReto(sock);
        })().catch((e) => console.error('[reto] programador:', e.message));
    }, 60 * 1000);
}
