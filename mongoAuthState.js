import { initAuthCreds, BufferJSON, proto } from '@whiskeysockets/baileys'
import { MongoClient } from 'mongodb'

// -----------------------------------------------------------------------
// Guarda el estado de sesión de Baileys (creds + keys) en MongoDB en vez
// de en la carpeta local `./session`. Esto es NECESARIO en Render, porque
// su sistema de archivos es efímero: cada redeploy o reinicio borra los
// archivos locales y te obligaría a escanear el QR / pedir el código de
// nuevo. Guardando todo en Mongo, la sesión sobrevive a los reinicios.
//
// RENDIMIENTO: las lecturas y escrituras de claves se hacen EN LOTE
// (una sola consulta con $in y un solo bulkWrite). Antes cada clave era
// una consulta propia: en un grupo grande un mensaje genera decenas de
// claves y eso sumaba segundos por mensaje.
// -----------------------------------------------------------------------

let client
let authCollection
let registryCollection

async function getDb() {
  if (client) return client.db()
  client = new MongoClient(process.env.MONGODB_URI)
  await client.connect()
  return client.db()
}

async function getAuthCollection() {
  if (authCollection) return authCollection
  const db = await getDb()
  authCollection = db.collection('baileys_auth')
  return authCollection
}

async function getRegistryCollection() {
  if (registryCollection) return registryCollection
  const db = await getDb()
  registryCollection = db.collection('baileys_sessions_registry')
  return registryCollection
}

function scopedId(sessionId, id) {
  return `${sessionId}::${id}`
}

async function writeData(sessionId, id, data) {
  const col = await getAuthCollection()
  const value = JSON.stringify(data, BufferJSON.replacer)
  await col.updateOne({ _id: scopedId(sessionId, id) }, { $set: { value } }, { upsert: true })
}

async function readData(sessionId, id) {
  try {
    const col = await getAuthCollection()
    const doc = await col.findOne({ _id: scopedId(sessionId, id) })
    if (!doc) return null
    return JSON.parse(doc.value, BufferJSON.reviver)
  } catch {
    return null
  }
}

async function removeData(sessionId, id) {
  const col = await getAuthCollection()
  await col.deleteOne({ _id: scopedId(sessionId, id) })
}

export async function useMongoAuthState(sessionId = 'main', opciones = {}) {
  const creds = (await readData(sessionId, 'creds')) || initAuthCreds()

  // ⚡ ARRANQUE INSTANTÁNEO (opcional, activado desde zen.js)
  // Al vincular/revincular una sesión, Baileys entra en estado
  // "AwaitingInitialSync": bufferiza TODOS los eventos (incluidos los
  // mensajes que llegan) hasta recibir la sincronización de historial o
  // agotar un timeout de 20 segundos. En grupos grandes eso es exactamente
  // la "demora" que se nota al principio. Con SIN_SINCRONIZACION=si le
  // decimos a Baileys que no espere el historial: pasa a Online de
  // inmediato y responde al instante. No afecta créditos, registro ni
  // comandos; solo significa que el bot no reconstruye chats antiguos
  // (no los necesita: usa su propia base de datos).
  if (opciones.sinSincronizacion && creds.accountSyncCounter === undefined) {
    creds.accountSyncCounter = 1
  }

  return {
    state: {
      creds,
      keys: {
        // Lectura en lote: una sola consulta para todas las claves pedidas
        get: async (type, ids) => {
          if (!ids.length) return {}
          const t0 = Date.now()
          const col = await getAuthCollection()
          const scoped = ids.map((id) => scopedId(sessionId, `${type}-${id}`))
          const docs = await col.find({ _id: { $in: scoped } }).toArray()
          const valores = new Map(docs.map((d) => [d._id, d.value]))
          const data = {}
          for (const id of ids) {
            const raw = valores.get(scopedId(sessionId, `${type}-${id}`))
            if (!raw) { data[id] = null; continue }
            let value = JSON.parse(raw, BufferJSON.reviver)
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value)
            }
            data[id] = value
          }
          if (ids.length > 5) console.log(`[auth] ${type}: ${ids.length} claves leídas en ${Date.now() - t0} ms`)
          return data
        },
        // Escritura en lote: un solo bulkWrite para todas las claves nuevas
        set: async (data) => {
          const col = await getAuthCollection()
          const ops = []
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id]
              const key = `${category}-${id}`
              if (value) {
                ops.push({
                  updateOne: {
                    filter: { _id: scopedId(sessionId, key) },
                    update: { $set: { value: JSON.stringify(value, BufferJSON.replacer) } },
                    upsert: true
                  }
                })
              } else {
                ops.push({ deleteOne: { filter: { _id: scopedId(sessionId, key) } } })
              }
            }
          }
          if (ops.length) await col.bulkWrite(ops, { ordered: false })
        }
      }
    },
    saveCreds: () => writeData(sessionId, 'creds', creds)
  }
}

// Útil si alguna vez necesitas forzar un logout limpio y borrar la sesión
// guardada en Mongo (equivalente a borrar la carpeta ./session).
export async function clearMongoAuthState(sessionId = 'main') {
  const col = await getAuthCollection()
  await col.deleteMany({ _id: { $regex: `^${sessionId}::` } })
  // No se quita del registro: sessionManager.js decide cuándo hacerlo. Si no,
  // un sub-bot vuelto a vincular se perdía tras reiniciar Render.
}

// -----------------------------------------------------------------------
// Registro de sesiones activas. Necesario para que, cuando Render
// reinicie el servicio, el bot sepa cuáles sesiones de sub-usuarios
// existían y las reconecte automáticamente sin pedirles escanear de nuevo.
// -----------------------------------------------------------------------

export async function registerSession(sessionId) {
  const col = await getRegistryCollection()
  await col.updateOne(
    { _id: sessionId },
    { $set: { sessionId, updatedAt: new Date() } },
    { upsert: true }
  )
}

export async function unregisterSession(sessionId) {
  const col = await getRegistryCollection()
  await col.deleteOne({ _id: sessionId })
}

export async function listRegisteredSessions() {
  const col = await getRegistryCollection()
  const docs = await col.find({}).toArray()
  return docs.map(d => d.sessionId)
}
