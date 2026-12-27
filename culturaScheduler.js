import mongoose from 'mongoose';
import { botConfig } from './config.js';

// Programador del RETO DIARIO de CULTURA GENERAL. Espejo de
// practicaScheduler.js (reto psicométrico), pero lee el estado de la
// colección de Cultura y envía las preguntas directamente al dueño.
// IMPORTANTE: este archivo está en la RAÍZ del proyecto, así que sus
// imports son './...' (NO '../...': esa ruta causaba ERR_MODULE_NOT_FOUND
// en Render).

const MAX_RECORDATORIOS = 2;            // máximo de recordatorios por día
const INTERVALO_MS = 2 * 60 * 60 * 1000; // cada 2 horas

const dia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const horaLima = () => parseInt(new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: 'numeric', hour12: false }).format(new Date()), 10);

// Avisa al dueño si todavía no cumple el reto de cultura de hoy. El envío
// real de preguntas, la racha y los castigos los hace plugins/cultura.js.
export async function revisarCultura(sock) {
    const numero = botConfig.ownerNumber;
    if (!numero || mongoose.connection.readyState !== 1) return;

    const Cultura = mongoose.model('Cultura');
    const u = await Cultura.findOne({ clave: 'global' }).lean();

    if (u?.ultimoEnvio === dia()) return; // hoy ya hubo sesión
    if (u?.sesion?.length && u.sesionTipo === 'reto') {
        // Ya hay sesión abierta de hoy y nadie la terminó: es recordatorio
    } else if (u?.ultimoDiaCumplido === dia()) {
        return; // ya cumplió hoy
    }

    // El contador de recordatorios se reinicia cada día
    const hoy = dia();
    const hechosHoy = u?.ultimoRecordatorioAt && u.ultimoRecordatorioAt.toLocaleDateString('en-CA', { timeZone: 'America/Lima' }) === hoy
        ? (u.recordatoriosHoy || 0) : 0;
    if (hechosHoy >= MAX_RECORDATORIOS) return;
    if (u?.ultimoRecordatorioAt && Date.now() - u.ultimoRecordatorioAt.getTime() < INTERVALO_MS) return;

    const extra = u?.extrasPendientes ? `\n⚠️ Hoy tienes ${u.extrasPendientes} preguntas extra por castigo.` : '';
    await sock.sendMessage(`${numero}@s.whatsapp.net`, {
        text: `⏰ *Cultura pendiente:* toca el botón o escribe *.cultura reto* para las preguntas de hoy.${extra}\n🔥 Racha: ${u?.racha || 0} día(s)`
    });
    await Cultura.updateOne(
        { clave: 'global' },
        { $set: { recordatoriosHoy: hechosHoy + 1, ultimoRecordatorioAt: new Date() } },
        { upsert: true }
    );
}

// Chequeo por minuto: a partir de la hora del dueño (hora Perú) avisa.
export function iniciarProgramadorCultura(sock) {
    setInterval(() => {
        (async () => {
            const Cultura = mongoose.model('Cultura');
            const u = await Cultura.findOne({ clave: 'global' }).lean().catch(() => null);
            if (horaLima() < (u?.horaEnvio ?? 8)) return;
            await revisarCultura(sock);
        })().catch((e) => console.error('[cultura] programador:', e.message));
    }, 60 * 1000);
}
