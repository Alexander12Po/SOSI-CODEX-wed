import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { botConfig } from './config.js';
import { connectDB } from './database.js';
import { preguntarIA, chatActivo } from './groq.js'; // ✅ MANTENIDO
import { transcribirAudio, generarAudioRespuesta } from './audio.js'; // ✅ MANTENIDO
import { chatsConIA } from './plugins/sos.js'; // 🆕 NUEVO: Para la IA fría
import axios from 'axios'; // 🆕 NUEVO: Para la API de Xrahat
import { leerBoton, esBotonMio } from './botones.js'; // 🆕 BOTONES: leer pulsaciones

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginsPath = path.join(__dirname, 'plugins');
const prefijosAceptados = [...new Set([botConfig.prefix, '/'])];

function normalizarJid(jid) {
  const numero = jid.split('@')[0].split(':')[0];
  return numero + '@s.whatsapp.net';
}

await connectDB();

export const plugins = new Map();

async function loadPlugins() {
  const files = fs.readdirSync(pluginsPath).filter(f => f.endsWith('.js'));
  for (const file of files) {
    try {
      const module = await import(`./plugins/${file}`);
      const plugin = module.default;
      if (!plugin || typeof plugin.exec !== 'function') continue;
      let comandos = plugin.command;
      if (typeof comandos === 'string') comandos = [comandos];
      if (!Array.isArray(comandos)) continue;
      for (const cmd of comandos) {
        plugins.set(String(cmd).toLowerCase(), plugin);
      }
    } catch (err) {
      console.log(`⚠️ Error cargando "${file}":`, err.message);
    }
  }
}

export function getUniquePlugins() {
  const seen = new Set();
  const result = [];
  for (const plugin of plugins.values()) {
    if (!seen.has(plugin)) {
      seen.add(plugin);
      result.push(plugin);
    }
  }
  return result;
}

await loadPlugins();

// 🆕 ANTI-DUPLICADOS: el mismo mensaje/pulsación no se procesa dos veces (reconexión, listener repetido).
// La clave incluye el número del bot, así los sub-bots no se bloquean entre sí.
const vistos = new Map();
function yaProcesado(sock, msg) {
  const id = msg.key?.id;
  if (!id) return false;
  const k = `${sock.user?.id || ''}|${msg.key.remoteJid}|${id}`;
  const ahora = Date.now();
  if (vistos.has(k)) return true;
  vistos.set(k, ahora);
  if (vistos.size > 1000) for (const [kk, t] of vistos) { if (ahora - t > 120000) vistos.delete(kk); else break; }
  return false;
}

export async function handler(sock, m) {
  const tMsg = Date.now(); // ⏱️ para medir la demora total
  const msg = m.messages[0];
  if (!msg?.message) return;
  if (yaProcesado(sock, msg)) return; // 🆕
  const from = msg.key.remoteJid;
  const type = Object.keys(msg.message)[0];

  // ✅ LÓGICA DE AUDIO (MANTENIDA INTACTA)
  if (type === 'audioMessage') {
    const iaEstaActiva = await chatActivo(from);
    if (!iaEstaActiva) return;
    const texto = await transcribirAudio(msg);
    if (!texto) return;
    const respuesta = await preguntarIA(from, texto);
    if (!respuesta) return;
    const audioPath = await generarAudioRespuesta(respuesta);
    if (!audioPath) {
      await sock.sendMessage(from, { text: respuesta }, { quoted: msg });
      return;
    }
    await sock.sendMessage(from, {
      audio: fs.readFileSync(audioPath),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true
    }, { quoted: msg });
    fs.unlinkSync(audioPath);
    return;
  }

  let body =
    type === 'conversation' ? msg.message.conversation :
    type === 'extendedTextMessage' ? msg.message.extendedTextMessage.text :
    type === 'imageMessage' ? (msg.message.imageMessage.caption || '') :
    type === 'videoMessage' ? (msg.message.videoMessage.caption || '') :
    '';

  // 🆕 BOTONES: una pulsación (botón rápido o fila de lista) llega como interactiveResponseMessage, no como
  // texto. Se convierte en el comando que representa, así corre por el mismo flujo de siempre.
  const idBoton = leerBoton(msg.message);
  if (idBoton) {
    if (!esBotonMio(msg.message, sock)) return; // botón de otro bot del mismo grupo
    body = idBoton;
  }

  if (!body) return;

  // "cultura" sin punto funciona igual que ".cultura" (solo el mensaje exacto, para no activarse en una conversación)
  if (/^cultura(\s+(reto|progreso|menu|hora(\s+\d{1,2})?))?$/i.test(body.trim())) body = botConfig.prefix + body.trim().toLowerCase();
  const textoSimple = body.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const comandoLibreQuiz = textoSimple === 'series' || textoSimple === 'personalidad';
  if (textoSimple === 'sinonimos') body = `${botConfig.prefix}palabras sin`;
  if (textoSimple === 'antonimos') body = `${botConfig.prefix}palabras ant`;
  if (textoSimple === 'series') body = `${botConfig.prefix}series`;
  if (textoSimple === 'personalidad') body = `${botConfig.prefix}personalidad`;

  const textoConPrefijo = body.trim();
  const prefijoManual = prefijosAceptados.find(p => textoConPrefijo.startsWith(p));
  if (!idBoton && prefijoManual && !comandoLibreQuiz) {
    const [comando, subcomando] = textoConPrefijo.slice(prefijoManual.length).trim().split(/ +/);
    const nombre = String(comando || '').toLowerCase();
    if (['series', 'personalidad'].includes(nombre) && String(subcomando || '').toLowerCase() !== 'resp') return;
  }

  const prefijoUsado = prefijosAceptados.find(p => body.startsWith(p));
  
  // 🆕 LÓGICA DE IA FRÍA (SIN COMANDO, ACTIVADA CON .hd)
  if (!prefijoUsado) {
    // Primero verificamos si el chat tiene la IA de groq.js activa (iaon)
    const iaGroqActiva = await chatActivo(from);
    
    // Si tiene groq.js activa, usamos esa (tu lógica original)
    if (iaGroqActiva) {
      const respuestaIA = await preguntarIA(from, body);
      if (respuestaIA) {
        await sock.sendMessage(from, { text: respuestaIA }, { quoted: msg });
      }
      return;
    }
    
    // Si NO tiene groq.js activa, verificamos si tiene la IA fría activa (.hd)
    if (chatsConIA.has(from)) {
      if (from === 'status@broadcast' || msg.key.fromMe) return;

      const userId = (msg.key.participant || msg.key.remoteJid || from).replace(/[^0-9]/g, '');
      const promptSistema = "Responde como una persona real, fría, seca y de muy pocas palabras. No uses emojis. No actúes como asistente virtual ni uses frases como 'en qué puedo ayudarte'. Responde directamente, con indiferencia y naturalidad. Máximo 20 palabras. Mensaje del usuario: ";
      
      try {
        await sock.sendPresenceUpdate('composing', from);
        const url = `https://xrahat-worm-ai.vercel.app/api/chat?text=${encodeURIComponent(promptSistema + body)}&uid=${userId}&stream=0`;
        const response = await axios.get(url, { timeout: 15000 });
        
        if (response.data && response.data.success && response.data.reply) {
          let respuestaFinal = response.data.reply.trim();
          respuestaFinal = respuestaFinal.replace(/🤖|👋|¡Hola!|¿En qué puedo ayudarte?/gi, '');
          await sock.sendMessage(from, { text: respuestaFinal }, { quoted: msg });
        }
      } catch (error) {
        console.error('❌ Error en IA automática:', error.message);
      } finally {
        await sock.sendPresenceUpdate('paused', from);
      }
    }
    return;
  }

  // ✅ LÓGICA DE COMANDOS (SIN REGISTRO NI COBRO DE CRÉDITOS)
  const args = body.slice(prefijoUsado.length).trim().split(/ +/);
  const cmdName = args.shift().toLowerCase();
  const plugin = plugins.get(cmdName);
  if (!plugin) return;

  const senderRaw = msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || msg.key.remoteJid;
  const sender = normalizarJid(senderRaw);

<<<<<<< HEAD
  // ⚡ REACIÓN NO BLOQUEANTE (arreglo de lentitud en grupos grandes)
  // Antes se hacía AWAIT de la reacción 📩 ANTES de ejecutar el comando.
  // En WhatsApp Business, enviar un mensaje a un grupo grande puede tardar
  // varios segundos (la red lo divide en envíos por destinatario), así que
  // cada ".menu" esperaba a que WhatsApp confirme la reacción para recién
  // empezar a trabajar. Ahora la reacción se dispara en segundo plano y el
  // comando se ejecuta de inmediato.
  sock.sendMessage(from, { react: { text: '📩', key: msg.key } }).catch(() => {})
=======
  // Al responder una pregunta de cultura solo va la reacción ✅/❌
  if (!(['cultura', 'palabras', 'series', 'personalidad'].includes(cmdName) && String(args[0] || '').toLowerCase() === 'resp')) {
    sock.sendMessage(from, { react: { text: '📩', key: msg.key } }).catch(() => {});
  }
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb

  const t0 = Date.now();
  try {
    await plugin.exec({ sock, msg, from, args, sender, body, pushName: msg.pushName || '' });
  } catch (err) {
    console.error(`Error ejecutando "${cmdName}":`, err);
    await sock.sendMessage(from, { text: '❌ Ocurrió un error al ejecutar el comando.' }, { quoted: msg });
  } finally {
    // ⏱️ Log de rendimiento: avisa si un comando tarda demasiado en responder
    const ms = Date.now() - t0;
    const esperaCola = t0 - tMsg;
    if (ms > 1500) console.log(`⏱️ "${cmdName}" tardó ${ms} ms en ejecutarse (otros ${esperaCola} ms desde que llegó el mensaje)`);
  }
}
