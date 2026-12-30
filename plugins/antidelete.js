import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { botConfig } from '../config.js'
import { getActiveSessionIds, getSession } from '../sessionManager.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// --- Cache en memoria de mensajes recientes ---
const cache = new Map()

const MAX_ENTRADAS = 1500                  // límite de mensajes guardados en memoria
const TIEMPO_VIDA_MS = 24 * 60 * 60 * 1000 // 24 horas

const TMP_DIR = path.join(__dirname, '..', 'tmp_antidelete')
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true })

function borrarArchivoSiExiste(filePath) {
  if (!filePath) return
  fs.unlink(filePath, () => {})
}

setInterval(() => {
  const ahora = Date.now()
  for (const [key, val] of cache.entries()) {
    if (ahora - val.timestamp > TIEMPO_VIDA_MS) {
      borrarArchivoSiExiste(val.mediaPath)
      cache.delete(key)
    }
  }
}, 10 * 60 * 1000)

const TIPOS_MEDIA = {
  audio: { tipoDescarga: 'audio', extension: 'ogg' },
  imagen: { tipoDescarga: 'image', extension: 'jpg' },
  video: { tipoDescarga: 'video', extension: 'mp4' },
  documento: { tipoDescarga: 'document', extension: 'bin' },
  sticker: { tipoDescarga: 'sticker', extension: 'webp' }
}

function extraerInfo(message) {
  if (!message) return null

  if (message.conversation) return { texto: message.conversation, tipo: 'texto' }
  if (message.extendedTextMessage?.text) return { texto: message.extendedTextMessage.text, tipo: 'texto' }

  if (message.imageMessage) return { texto: message.imageMessage.caption || '', tipo: 'imagen', mediaMessage: message.imageMessage }
  if (message.videoMessage) return { texto: message.videoMessage.caption || '', tipo: 'video', mediaMessage: message.videoMessage }
  if (message.documentMessage) return { texto: message.documentMessage.fileName || '(documento)', tipo: 'documento', mediaMessage: message.documentMessage, fileName: message.documentMessage.fileName }
  if (message.audioMessage) return { texto: message.audioMessage.ptt ? '(nota de voz)' : '(audio)', tipo: 'audio', mediaMessage: message.audioMessage }
  if (message.stickerMessage) return { texto: '(sticker)', tipo: 'sticker', mediaMessage: message.stickerMessage }

  return null
}

async function descargarMedia(mediaMessage, tipo, messageId) {
  try {
    const config = TIPOS_MEDIA[tipo]
    if (!config) return null

    if (!mediaMessage.mediaKey || mediaMessage.mediaKey.length === 0) {
      if (tipo === 'video') console.log('⚠️ Video sin mediaKey, no se puede cachear:', messageId)
      return null
    }

    // Timeout de seguridad: si la red está mala y la descarga se cuelga,
    // abortamos en vez de dejar el proceso colgado indefinidamente.
    const TIMEOUT_MS = 30000
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Timeout descargando media (antidelete)')), TIMEOUT_MS)
    )

    const descargaPromise = (async () => {
      const stream = await downloadContentFromMessage(mediaMessage, config.tipoDescarga)
      let buffer = Buffer.from([])
      for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk])
      }
      return buffer
    })()

    const buffer = await Promise.race([descargaPromise, timeoutPromise])

    if (tipo === 'video') {
      console.log(`📹 Video descargado: ${messageId}, tamaño: ${(buffer.length / 1024 / 1024).toFixed(2)} MB`)
    }

    let extension = config.extension
    if (mediaMessage.mimetype) {
      if (mediaMessage.mimetype.includes('ogg')) extension = 'ogg'
      else if (mediaMessage.mimetype.includes('mp4')) extension = 'mp4'
      else if (mediaMessage.mimetype.includes('jpeg') || mediaMessage.mimetype.includes('jpg')) extension = 'jpg'
      else if (mediaMessage.mimetype.includes('png')) extension = 'png'
      else if (mediaMessage.mimetype.includes('webp')) extension = 'webp'
    }

    const filePath = path.join(TMP_DIR, `${messageId}.${extension}`)
    fs.writeFileSync(filePath, buffer)

    return filePath
  } catch (err) {
    if (!err.message?.includes('Cannot derive from empty media key')) {
      console.error(`Error descargando ${tipo} (antidelete):`, err.message)
    }
    return null
  }
}

export async function cachearMensaje(msg) {
  try {
    if (!msg?.message || !msg.key?.id) return
    if (msg.message.protocolMessage) return

    const info = extraerInfo(msg.message)
    if (!info) return

    const chatId = msg.key.remoteJid
    const senderId = msg.key.participantAlt || msg.key.participant || msg.key.remoteJid
    const senderName = msg.pushName || senderId?.split('@')[0]

    const key = `${chatId}_${msg.key.id}`

    const entrada = {
      texto: info.texto,
      tipo: info.tipo,
      senderId,
      senderName,
      chatId,
      timestamp: Date.now(),
      fileName: info.fileName
    }

    if (info.mediaMessage) {
      const filePath = await descargarMedia(info.mediaMessage, info.tipo, msg.key.id)
      if (filePath) {
        entrada.mediaPath = filePath
        entrada.mimetype = info.mediaMessage.mimetype
        entrada.ptt = info.mediaMessage.ptt || false
      }
    }

    cache.set(key, entrada)

    if (cache.size > MAX_ENTRADAS) {
      const primeraClave = cache.keys().next().value
      const primeraEntrada = cache.get(primeraClave)
      borrarArchivoSiExiste(primeraEntrada?.mediaPath)
      cache.delete(primeraClave)
    }
  } catch (err) {
    console.error('Error cacheando mensaje (antidelete):', err.message)
  }
}

// Chats personales a los que debe llegar el aviso: la sesión que detectó
// el borrado más TODAS las sesiones conectadas con .conectar. Cada número
// recibe el aviso en su propio chat, enviado desde su propia sesión.
function destinosAviso(sockDetectado) {
  const destinos = new Map()
  try {
    const miNumero = sockDetectado.user.id.split(':')[0].split('@')[0]
    destinos.set(miNumero, sockDetectado)
  } catch {}
  for (const id of getActiveSessionIds()) {
    if (destinos.has(id)) continue
    const s = getSession(id)
    if (s) destinos.set(id, s)
  }
  return destinos
}

async function enviarMediaEliminada(sockDestino, destino, original, buffer) {
  if (original.tipo === 'audio') {
    await sockDestino.sendMessage(destino, {
      audio: buffer,
      mimetype: original.mimetype || 'audio/ogg; codecs=opus',
      ptt: original.ptt
    })
  } else if (original.tipo === 'imagen') {
    await sockDestino.sendMessage(destino, {
      image: buffer,
      caption: original.texto || undefined,
      mimetype: original.mimetype
    })
  } else if (original.tipo === 'video') {
    await sockDestino.sendMessage(destino, {
      video: buffer,
      caption: original.texto || undefined,
      mimetype: original.mimetype
    })
  } else if (original.tipo === 'documento') {
    await sockDestino.sendMessage(destino, {
      document: buffer,
      fileName: original.fileName || 'archivo',
      mimetype: original.mimetype
    })
  } else if (original.tipo === 'sticker') {
    await sockDestino.sendMessage(destino, { sticker: buffer })
  }
}

export async function manejarMensajeEliminado(sock, msg) {
  try {
    const protocolMsg = msg.message?.protocolMessage
    if (!protocolMsg?.key?.id) return

    // El id del chat donde se borró el mensaje viene en protocolMsg.key.remoteJid
    // (en chats personales puede diferir del remitente del aviso).
    const chatId = protocolMsg.key.remoteJid || msg.key.remoteJid
    // En chats personales el borrado llega a veces desde el propio número del bot
    // o desde el contacto: probamos ambas claves para no perder el mensaje cacheado.
    const posiblesClaves = [
      `${chatId}_${protocolMsg.key.id}`,
      `${msg.key.remoteJid}_${protocolMsg.key.id}`
    ]
    let original = null
    let key = null
    for (const k of posiblesClaves) {
      if (cache.has(k)) { original = cache.get(k); key = k; break }
    }

    if (!original) return

    const eliminadoPorId = msg.key.participantAlt || msg.key.participant || msg.key.remoteJid
    const esMismaPersona = eliminadoPorId?.split('@')[0].split(':')[0] === original.senderId?.split('@')[0].split(':')[0]

    const esTextoPlano = original.tipo === 'texto'
    const tieneArchivo = original.mediaPath && fs.existsSync(original.mediaPath)

    // El aviso ya no sale en el mismo chat, así que decimos de dónde viene
    let origen = 'Chat privado'
    if (chatId.endsWith('@g.us')) {
      origen = 'Grupo'
      try { origen = `Grupo "${(await sock.groupMetadata(chatId)).subject}"` } catch {}
    }

    const textoAviso = `━━━━━━━━━━━━━━━━━━━━
⚠️ *Mensaje eliminado detectado*
📍 *Chat:* ${origen}
👤 *Enviado por:* @${original.senderId.split('@')[0]}
🧹 *Eliminado por:* ${esMismaPersona ? 'el mismo remitente' : '@' + eliminadoPorId.split('@')[0]}
📦 *Tipo:* ${original.tipo}${esTextoPlano ? `\n\n💬 *Contenido:*\n${original.texto}` : ''}

━━━━━━━━━━━━━━━━━━━━`

    const mentions = [original.senderId]
    if (!esMismaPersona) mentions.push(eliminadoPorId)

    for (const [numero, sockDestino] of destinosAviso(sock)) {
      try {
        const destino = numero.includes('@') ? numero : numero + '@s.whatsapp.net'
        await sockDestino.sendMessage(destino, { text: textoAviso, mentions })

        if (tieneArchivo) {
          const buffer = fs.readFileSync(original.mediaPath)
          await enviarMediaEliminada(sockDestino, destino, original, buffer)
        }
      } catch (err) {
        console.error(`Error enviando aviso de borrado a ${numero}:`, err.message)
      }
    }

    borrarArchivoSiExiste(original.mediaPath)
    cache.delete(key)
  } catch (err) {
    console.error('Error en manejarMensajeEliminado (antidelete):', err.message)
  }
}
