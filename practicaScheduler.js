import Practica from '../models/Practica.js';
import { paginasDisponibles, jidDueno, fechaLima, iniciarReto, cargarIndice, sincronizarIndice } from '../plugins/practica.js';

function horaLima() {
    return parseInt(new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: 'numeric', hour12: false }).format(new Date()), 10);
}

const RECORDATORIOS_MAX = 3; // máximo de recordatorios por día
const INTERVALO_RECORDATORIO_MS = 2 * 60 * 60 * 1000; // cada 2 horas

// Envía el reto del día (usa la misma lógica de .practica reto). Si quedó una
// sesión de ayer sin terminar, se castiga como día perdido antes de empezar.
export async function enviarSesionDiaria(sock, forzar = false) {
    const p = await Practica.findOne({ clave: 'global' });
    if (!p || !p.numero) return;
    if (!paginasDisponibles().length || !(p.tests || []).length) return;

    const hoy = fechaLima();
    if (!forzar && p.ultimoEnvio === hoy) return; // ya se envió hoy

    // Sesión de ayer sin terminar: castigo y racha a cero
    if (p.sesionActiva?.length) {
        const extra = 2 + Math.floor(Math.random() * 4); // 2..5
        p.extrasPendientes += extra;
        p.racha = 0;
        p.sesionActiva = [];
        p.sesionTipo = '';
    }
    p.ultimoEnvio = hoy; // se marca aquí para no reenviar cada minuto
    await p.save();

    const extras = p.extrasPendientes;
    await sock.sendMessage(jidDueno(p), {
        text: `📚 *Reto del día*${extras ? ` (incluye ${extras} extra por castigo ⚠️)` : ''}\n🔥 Racha: ${p.racha} día(s)\n\n¡Vamos! Te mando la primera:`
    });

    // iniciarReto arma la sesión y manda la primera pregunta
    const p2 = await Practica.findOne({ clave: 'global' });
    await iniciarReto(sock, p2, jidDueno(p2));
}

// Recordatorio si la sesión está pendiente. Devuelve true si envió algo.
export async function revisarRecordatorio(sock) {
    const p = await Practica.findOne({ clave: 'global' });
    if (!p || !p.numero || !p.sesionActiva?.length) return false;
    if (p.recordatoriosHoy >= RECORDATORIOS_MAX) return false;

    // Se manda cuando pasan 2 horas desde el último recordatorio (o desde el envío)
    if (p.ultimoRecordatorioAt && Date.now() - p.ultimoRecordatorioAt.getTime() < INTERVALO_RECORDATORIO_MS) {
        return false;
    }

    const respondidas = p.sesionActiva.filter(it => it.respondida).length;
    await sock.sendMessage(jidDueno(p), {
        text: `⏰ *Recordatorio:* tienes ${p.sesionActiva.length - respondidas} pregunta(s) pendiente(s) de hoy. Toca los botones para responder. ¡Racha: ${p.racha}!`
    });
    p.recordatoriosHoy += 1;
    p.ultimoRecordatorioAt = new Date();
    await p.save();
    return true;
}

// Chequeo por minuto: envía a la hora fijada y recuerda cada 2 horas.
// También vigila si aparece indice.json nuevo (así no hay que reiniciar el bot).
export function iniciarProgramador(sock) {
    setInterval(async () => {
        try {
            const p = await Practica.findOne({ clave: 'global' }).catch(() => null);
            if (!p) return;

            // Si indice.json cambió (nueva cantidad de tests), recarga los tests
            const indice = cargarIndice();
            if (indice && p.tests?.length !== indice.length) {
                await sincronizarIndice(p);
            }

            if (!p.numero) return;
            const h = horaLima();
            if (h >= p.horaEnvio) await enviarSesionDiaria(sock);
            await revisarRecordatorio(sock);
        } catch (err) {
            console.error('[practica] error del programador:', err.message);
        }
    }, 60 * 1000);
}
