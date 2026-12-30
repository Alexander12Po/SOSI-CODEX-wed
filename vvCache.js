import { downloadMediaMessage } from '@whiskeysockets/baileys'
import { MongoClient } from 'mongodb'

// Guarda los archivos "ver una sola vez" apenas llegan, porque después
// WhatsApp borra la URL y la clave para descargarlos.
//
// Antes vivían solo en memoria con 30 minutos de vida. Ahora se guardan en
// Mongo, así que sobreviven reinicios de Render y duran 24 horas:
// puedes usar .vv en una foto que mandaron ayer.

export const vvCache = new Map() // copia en memoria (rápida) de lo reciente

const TTL_MS = 24 * 60 * 60 * 1000 // 24 horas
const MAX_ITEMS = 300
const DEBUG = false
const AVISAR = false

// -----------------------------------------------------------------------
// Mongo: la colección vv_cache guarda el archivo (buffer) con su fecha.
// Un documento por archivo. El TTL real lo aplica un índice de Mongo
// (expireAfterSeconds), pero además filtramos por fecha al buscar para
// no depender de que el limpiador haya pasado.
// -----------------------------------------------------------------------
const COLECCION = 'vv_cache'
const TIMEOUT_MONGO_MS = 5000
let coleccion = null
let coleccionLista = null

function getColeccion() {
  if (!coleccionLista) {
    coleccionLista = (async () => {
      const uri = process.env.MONGODB_URI
      if (!uri) throw new Error('MONGODB_URI no definida')
      coleccion = new MongoClient(uri).db().collection(COLECCION)
      try {
        await coleccion.createIndex({ guardadoEn: 1 }, { expireAfterSeconds: TTL_MS / 1000 })
      } catch (err) {
        console.error('⚠️ vvCache: no se pudo crear el índice TTL:', err.message)
      }
      return coleccion
    })().catch((err) => {
      console.error('⚠️ vvCache sin Mongo, solo memoria:', err.message)
      coleccionLista = null
      return null
    })
  }
  return coleccionLista
}

// Con tiempo máximo: si Mongo está caído o lento, el bot sigue andando
// (queda solo la copia en memoria) en lugar de colgar el chat.
function conLimite(p, ms = TIMEOUT_MONGO_MS) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Mongo no respondió en ' + ms + ' ms')), ms))
  ])
}

function desenvolver(message) {
  if (!message) return null
  // ephemeralMessage / deviceSentMessage envuelven mensajes
  const base =
    message.ephemeralMessage?.message ||
    message.deviceSentMessage?.message ||
    message
  return (
    base.viewOnceMessage?.message ||
    base.viewOnceMessageV2?.message ||
    base.viewOnceMessageV2Extension?.message ||
    (base.imageMessage?.viewOnce ? { imageMessage: base.imageMessage } : null) ||
    (base.videoMessage?.viewOnce ? { videoMessage: base.videoMessage } : null) ||
    (base.audioMessage?.viewOnce ? { audioMessage: base.audioMessage } : null)
  )
}

export async function guardarViewOnce(sock, msg) {
  try {
    if (DEBUG && msg?.message) {
      const m0 = msg.message
      const media = m0.imageMessage || m0.videoMessage || m0.audioMessage
      console.log(
        '📩 llegó:', Object.keys(m0), '| id:', msg.key?.id,
        media ? `| viewOnce: ${media.viewOnce}` : ''
      )
    }

    if (DEBUG && !msg?.message) {
      console.log(
        '📭 sin contenido | id:', msg?.key?.id,
        '| stub:', msg?.messageStubType,
        '| params:', JSON.stringify(msg?.messageStubParameters || []),
        '| de:', msg?.key?.participant || msg?.key?.remoteJid
      )
      return
    }

    const inner = desenvolver(msg?.message)
    if (!inner) return

    const type = Object.keys(inner).find((k) =>
      ['imageMessage', 'videoMessage', 'audioMessage'].includes(k)
    )
    if (!type) {
      if (DEBUG) console.log('⚠️ view-once sin imagen/video/audio:', Object.keys(inner))
      return
    }

    if (DEBUG) console.log(`🔎 view-once detectado (${type}), descargando...`)

    const buffer = await downloadMediaMessage(
      { key: msg.key, message: inner },
      'buffer',
      {}
    )

    const registro = {
      buffer,
      type,
      mimetype: inner[type]?.mimetype,
      ptt: inner[type]?.ptt || false,
      caption: inner[type]?.caption || ''
    }

    // Copia en memoria para respuestas inmediatas
    if (vvCache.size >= MAX_ITEMS) vvCache.delete(vvCache.keys().next().value)
    vvCache.set(msg.key.id, registro)

    // Persistencia en Mongo (si falla, queda solo en memoria)
    try {
      const col = await conLimite(getColeccion())
      if (col) {
        await conLimite(col.replaceOne(
          { _id: msg.key.id },
          { ...registro, guardadoEn: new Date() },
          { upsert: true }
        ))
      }
    } catch (err) {
      console.error('⚠️ vvCache: no se pudo guardar en Mongo:', err.message)
    }

    console.log(`🔒 View-once guardado (${type}) id: ${msg.key.id}`)

    if (AVISAR && sock?.user?.id) {
      const miJid = sock.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net'
      await sock.sendMessage(miJid, {
        text: '🔒 Guardé un archivo de una sola vez. Respóndele con *.vv* en los próximos 24 h.'
      }).catch(() => {})
    }
  } catch (err) {
    console.error('❌ vvCache error:', err.message)
  }
}

// Busca un archivo por id: primero en memoria, si no está en Mongo.
export async function buscarViewOnce(id) {
  if (!id) return null

  const enMemoria = vvCache.get(id)
  if (enMemoria) return enMemoria

  try {
    const col = await conLimite(getColeccion())
    if (!col) return null
    const doc = await conLimite(col.findOne({ _id: id }))
    if (!doc) return null

    // Si Mongo no lo borró todavía por TTL, igual verificamos la fecha
    if (Date.now() - new Date(doc.guardadoEn).getTime() > TTL_MS) {
      await conLimite(col.deleteOne({ _id: id })).catch(() => {})
      return null
    }

    const registro = {
      buffer: doc.buffer,
      type: doc.type,
      mimetype: doc.mimetype,
      ptt: doc.ptt,
      caption: doc.caption
    }
    // Lo dejamos en memoria para la próxima
    if (vvCache.size >= MAX_ITEMS) vvCache.delete(vvCache.keys().next().value)
    vvCache.set(id, registro)
    return registro
  } catch (err) {
    console.error('⚠️ vvCache: error leyendo de Mongo:', err.message)
    return null
  }
}
