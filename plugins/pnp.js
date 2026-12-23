import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Practica from '../models/Practica.js';
import { paginasDisponibles } from '../plugins/practica.js';
import { enviarImagenConBotones, rapido } from '../botones.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CARPETA = path.join(__dirname, '..', 'pages');

const LETRAS = ['A', 'B', 'C', 'D', 'E'];

// Como .pnp funciona en cualquier chat, el progreso se lleva POR USUARIO:
// cada quien tiene su propia sesión activa en memoria (se pierde si el bot
// reinicia, pero el progreso real queda en Mongo con las respuestas).
const sesiones = new Map(); // key = jid del chat + numero del que responde

function numeroDe(jid) {
    return String(jid || '').split('@')[0].split(':')[0];
}

export default {
    command: 'pnp',
    description: 'Preguntas diarias del PDF psicométrico (funciona en cualquier chat)',
    exec: async ({ sock, msg, from, args, sender }) => {
        const sub = (args[0] || '').toLowerCase();
        const paginas = paginasDisponibles();
        if (!paginas.length) {
            return sock.sendMessage(from, { text: '❌ No hay material todavía. El dueño debe enviar el PDF al bot.' }, { quoted: msg });
        }

        const numeroUsuario = numeroDe(sender);

        // ---- .pnp resp <pagina> <letra> / .pnp saltar <pagina>: llega al tocar un botón ----
        if (sub === 'resp' || sub === 'saltar') {
            const sesion = sesiones.get(`${from}_${numeroUsuario}`);
            if (!sesion) return;
            const pagina = parseInt(args[1], 10);
            const item = sesion.items.find(it => it.pagina === pagina && !it.respondida);
            if (!item) return;

            const p = await Practica.findOne({ clave: 'global' });
            const correcta = (p?.respuestas?.get?.(String(pagina)) || '').toUpperCase();
            const valor = sub === 'saltar' ? 'SALTO' : (args[2] || '').toUpperCase();

            item.respondida = valor === 'SALTO' ? 'saltada'
                : (correcta && valor === correcta ? 'bien' : 'mal');

            if (item.respondida === 'bien') {
                await sock.sendMessage(from, { text: `✅ ¡Correcto!` }, { quoted: msg });
            } else if (item.respondida === 'mal') {
                await sock.sendMessage(from, { text: `❌ Incorrecto. La respuesta era *${correcta || '?'}*.` }, { quoted: msg });
            } else {
                await sock.sendMessage(from, { text: `⏭ Saltada. La respuesta era *${correcta || '?'}*.` }, { quoted: msg });
            }

            // Guardar resultado en Mongo (progreso global del material)
            if (p) {
                p.hechas.set(String(pagina), item.respondida === 'bien' ? 'bien' : 'mal');
                await p.save();
            }

            // Siguiente pregunta pendiente de ESTA sesión
            const siguiente = sesion.items.find(it => !it.respondida);
            if (siguiente) {
                await mandar(sock, from, siguiente, sesion.items.indexOf(siguiente), sesion.items.length, msg);
            } else {
                sesiones.delete(`${from}_${numeroUsuario}`);
                const bien = sesion.items.filter(i => i.respondida === 'bien').length;
                await sock.sendMessage(from, {
                    text: `🏁 *Sesión terminada*\n✅ ${bien} bien · ❌ ${sesion.items.length - bien} mal\n\nVuelve mañana para más preguntas.`
                }, { quoted: msg });
            }
            return;
        }

        // ---- .pnp (o .pnp empezar): iniciar sesión ----
        const p = await Practica.findOne({ clave: 'global' });

        if (sub === 'empezar' || sub === 'si' || !sub) {
            const key = `${from}_${numeroUsuario}`;
            if (sesiones.has(key)) {
                const sesion = sesiones.get(key);
                const pendiente = sesion.items.find(it => !it.respondida);
                return mandar(sock, from, pendiente, sesion.items.indexOf(pendiente), sesion.items.length, msg);
            }

            // 1 a 10 preguntas al azar, sin repetir las ya hechas
            const hechasSet = new Set([...(p?.hechas || []).keys()]);
            const libres = paginas.filter(n => !hechasSet.has(String(n)));
            if (!libres.length) {
                return sock.sendMessage(from, { text: '🎉 ¡Ya se practicó todo el material! El dueño puede enviar un PDF nuevo.' }, { quoted: msg });
            }
            const cantidad = Math.min(1 + Math.floor(Math.random() * 10), libres.length);
            const items = libres.sort(() => Math.random() - 0.5).slice(0, cantidad).map(pag => ({ pagina: pag, respondida: '' }));
            sesiones.set(key, { items });

            await sock.sendMessage(from, { text: `📚 *Preguntas del día:* ${items.length}\n¡Vamos!` }, { quoted: msg });
            return mandar(sock, from, items[0], 0, items.length, msg);
        }

        // ---- .pnp estado ----
        if (sub === 'estado' || sub === 'progreso') {
            const hechasCount = p?.hechas?.size || 0;
            const bien = [...(p?.hechas?.values?.() || [])].filter(v => v === 'bien').length;
            return sock.sendMessage(from, {
                text: `📊 *Progreso del material*\n✅ ${bien} bien\n❌ ${hechasCount - bien} mal\n📚 ${hechasCount} de ${paginas.length} páginas`
            }, { quoted: msg });
        }

        return sock.sendMessage(from, {
            text: `Uso: *${'.'}pnp* para empezar · *${'.'}pnp estado* para ver tu progreso.`
        }, { quoted: msg });
    }
};

// Envía una pregunta con imagen + botones A-E y Salto
async function mandar(sock, from, item, idx, total, quoted) {
    const ruta = path.join(CARPETA, `${item.pagina}.png`);
    if (!fs.existsSync(ruta)) {
        item.respondida = 'saltada';
        return;
    }
    const buffer = fs.readFileSync(ruta);
    const botones = LETRAS.map(l => rapido(l, `.pnp resp ${item.pagina} ${l}`));
    botones.push(rapido('⏭ Saltar', `.pnp saltar ${item.pagina}`));
    await enviarImagenConBotones(sock, from, {
        titulo: `📖 Pregunta ${idx + 1}/${total} (página ${item.pagina})`,
        cuerpo: 'Toca tu respuesta:',
        pie: 'Práctica diaria • SOSI CODEX',
        botones,
        imagenBuffer: buffer
    });
}
