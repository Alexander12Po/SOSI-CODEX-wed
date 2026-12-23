import Practica from '../models/Practica.js';
import { paginasDisponibles, jidDueno } from '../plugins/practica.js';
import { enviarBotones, rapido } from '../botones.js';

function fechaLima() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(new Date());
}
function horaLima() {
    return parseInt(new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: 'numeric', hour12: false }).format(new Date()), 10);
}

const RECORDATORIOS_MAX = 3; // máximo de recordatorios por día
const INTERVALO_RECORDATORIO_MS = 2 * 60 * 60 * 1000; // cada 2 horas

// Envía la sesión del día: entre 1 y 10 preguntas al azar + las extra por castigo.
export async function enviarSesionDiaria(sock, forzar = false) {
    const p = await Practica.findOne({ clave: 'global' });
    if (!p || !p.numero) return;
    if (!paginasDisponibles().length) return;

    const hoy = fechaLima();
    if (!forzar && p.ultimoEnvio === hoy) return; // ya se envió hoy

    // Si quedó una sesión de ayer sin terminar, se castiga como día perdido.
    if (p.sesionActiva?.length) {
        const extra = 2 + Math.floor(Math.random() * 4);
        p.extrasPendientes += extra;
        p.racha = 0;
    }

    const hechasSet = new Set([...(p.hechas || []).keys()]);
    const libres = paginasDisponibles().filter(n => !hechasSet.has(String(n)));
    if (!libres.length) {
        // PDF agotado: avisa y no envía nada más hasta que suba otro
        await sock.sendMessage(jidDueno(p), {
            text: '🎉 ¡Ya practicaste TODAS las páginas! Envíame un PDF nuevo para empezar de cero.'
        });
        p.sesionActiva = [];
        p.ultimoEnvio = hoy;
        await p.save();
        return;
    }

    const base = 1 + Math.floor(Math.random() * 10); // 1..10
    const cantidad = base + (p.extrasPendientes || 0);
    const elegidas = libres.sort(() => Math.random() - 0.5).slice(0, cantidad);

    p.sesionActiva = elegidas.map(pag => ({ pagina: pag, respondida: '' }));
    p.extrasPendientes = 0;
    p.recordatoriosHoy = 0;
    p.ultimoEnvio = hoy;
    await p.save();

    const extraTxt = cantidad > base ? ` (incluye ${cantidad - base} extra por castigo ⚠️)` : '';
    await sock.sendMessage(jidDueno(p), {
        text: `📚 *Práctica del día*\n${elegidas.length} pregunta(s)${extraTxt}\n🔥 Racha: ${p.racha}\n\n¡Vamos! Te mando la primera:`
    });

    const primera = p.sesionActiva[0];
    const { mandarPreguntaManual } = await import('../plugins/practica.js');
    await mandarPreguntaManual(sock, p, primera, 0);
}

// Recordatorio si la sesión está pendiente. Devuelve true si envió algo.
export async function revisarRecordatorio(sock) {
    const p = await Practica.findOne({ clave: 'global' });
    if (!p || !p.numero || !p.sesionActiva?.length) return false;
    if (p.recordatoriosHoy >= RECORDATORIOS_MAX) return false;

    // Se manda cuando pasan 2 horas desde el último recordatorio (o desde el envío)
    if (!p.ultimoRecordatorioAt || Date.now() - p.ultimoRecordatorioAt.getTime() < INTERVALO_RECORDATORIO_MS) {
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
export function iniciarProgramador(sock) {
    setInterval(async () => {
        try {
            const p = await Practica.findOne({ clave: 'global' }).catch(() => null);
            if (!p || !p.numero) return;

            const h = horaLima();
            if (h >= p.horaEnvio) await enviarSesionDiaria(sock);
            await revisarRecordatorio(sock);
        } catch (err) {
            console.error('[practica] error del programador:', err.message);
        }
    }, 60 * 1000);
}
