import {
  makeWASocket,
  fetchLatestWaWebVersion,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  normalizeMessageContent
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import pino from 'pino'
import NodeCache from 'node-cache'
import QRCode from 'qrcode'
import { useMongoAuthState } from './mongoAuthState.js'
import { guardarViewOnce } from './vvCache.js'
// 👇 NO se importa handler.js de forma estática aquí. handler.js carga
// los plugins (incluido conectar.js, que depende de este archivo), así
// que un import estático crea un ciclo: handler.js -> conectar.js ->
// sessionManager.js -> handler.js, y Node se queda esperando en círculo
// sin arrancar nunca (el bot se cuelga sin dar ningún error).
// La solución es importar handler.js dinámicamente, ya dentro del
// listener de mensajes, cuando el módulo ya terminó de cargar.

// -----------------------------------------------------------------------
// Administra varias sesiones de Baileys al mismo tiempo, cada una
// identificada por un sessionId (en la práctica, el número del usuario).
// Cada sesión tiene su propio auth guardado en Mongo (ver
// mongoAuthState.js) y su propio manejador de mensajes.
//
// Cada sesión vive en una "entrada" con su estado:
//   conectado    -> socket abierto y autenticado
//   conectando   -> primer arranque, aún sin respuesta de WhatsApp
//   qr           -> esperando que escaneen el QR / escriban el código
//   reconectando -> se cayó y hay un reintento programado
//   caido        -> se detuvo (logout, bloqueo, QR expirado...). Hay que
//                   pulsar "Volver a vincular" en el panel.
//
// IMPORTANTE:
// 1) Los eventos de un socket viejo ya no pueden tocar a su reemplazo:
//    cada socket tiene un número de generación (gen) y sus listeners se
//    ignoran si la generación ya cambió.
// 2) Una caída transitoria (428, 408, 503...) NUNCA borra las credenciales:
//    solo reintenta con espera creciente. Solo se borra la sesión en
//    logout (401) o si nunca llegó a vincularse.
// 3) FIX QR EXPIRADO (408 "QR refs attempts ended"): cuando nadie escanea
//    el QR a tiempo, WhatsApp cierra la conexión. Antes la sesión moría y
//    había que usar .conectar de nuevo. Ahora arranca sola un ciclo nuevo
//    de QR (hasta MAX_CICLOS_QR veces) mientras haya alguien esperando.
// 4) FIX 401 DISFRAZADO: justo después de vincular (tras el 515), WhatsApp
//    a veces cierra la sesión vieja con un 401 cuyo motivo es "conflict".
//    Eso NO es un logout real: es un choque entre la conexión vieja y la
//    nueva. Borrar las credenciales en ese momento destruía la sesión
//    recién vinculada y el usuario tenía que vincular una y otra vez
//    ("se queda trabado al vincular"). Ahora ese caso se trata como un
//    choque de conexiones: se reintenta y NO se borra nada.
// 5) FIX CÓDIGO DE VINCULACIÓN MUERTO: requestPairingCode() de Baileys
//    deja en creds un `me` PROVISIONAL ({ id: número, name: '~' }) antes
//    de que el usuario escriba el código, y Baileys decide "login vs
//    registro" con `creds.me` (si existe, hace login). Si la conexión
//    caía entre pedir el código y escribirlo, se reconectaba con ese `me`
//    provisional, WhatsApp respondía 401 y se borraba la sesión: el
//    código mostrado quedaba muerto. Ahora "vinculada" solo se define con
//    señales reales de pair-success (creds.registered / creds.account /
//    haber abierto conexión), y una caída sin vincular limpia las creds
//    provisionales y arranca un ciclo nuevo en vez de dar el 401 por
//    logout.
//    (Baileys 7.2.4 además corrige el rechazo de WhatsApp a los códigos
//    pedidos con nombres de dispositivo personalizados: la librería
//    normaliza el nombre plataforma ella misma, así que ya no hace falta
//    el cambio temporal de identidad que estaba aquí.)
// -----------------------------------------------------------------------

// Crea el socket guardando en memoria las claves de cifrado y los datos de
// cada grupo, para no pedirlos otra vez en cada mensaje.
export function crearSocketRapido({ auth, ...opciones }) {
  const grupos = new NodeCache({ stdTTL: 10 * 60, useClones: false })
  let sock = null

  sock = makeWASocket({
    ...opciones,
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, opciones.logger) },
    cachedGroupMetadata: async (jid) => {
      let datos = grupos.get(jid)
      if (!datos) {
        try {
          datos = await sock.groupMetadata(jid)
          grupos.set(jid, datos)
        } catch (err) {
          console.error('Error leyendo el grupo:', err.message)
        }
      }
      return datos
    }
  })

  // Si cambia el grupo o sus miembros, se vuelve a consultar
  sock.ev.on('group-participants.update', ({ id }) => grupos.del(id))
  sock.ev.on('groups.update', (lista) => lista.forEach((g) => grupos.del(g.id)))
  return sock
}

const sessions = new Map() // sessionId -> entrada (ver nuevaEntrada)

const ESPERA_MAX_MS = 60000
const MAX_REEMPLAZOS = 8            // 440/401-conflict seguidos antes de rendirse
const MAX_CICLOS_QR = 5             // ciclos de QR seguidos sin que nadie vincule antes de rendirse
const CODIGO_VIGENCIA_MS = 120000
const QR_FRESCO_MS = 60000          // un código pedido con el QR más viejo que esto no alcanzaría a usarse
const COOLDOWN_CODIGO_MS = 15000
const CACHE_REGISTRADOS_MS = 10000

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function esperarHasta(condicion, msMax) {
  const fin = Date.now() + msMax
  while (!condicion() && Date.now() < fin) await esperar(300)
  return condicion()
}

function nuevaEntrada(id) {
  return {
    id,
    sock: null,
    gen: 0,
    estado: 'conectando',
    detalle: '',
    qr: null,
    inicioCiclo: 0,
    codigo: null,
    codigoAt: 0,
    ultimoPedidoCodigo: 0,
    intentos: 0,
    reemplazos: 0,
    ciclosQR: 0,
    abrioAlgunaVez: false,
    abiertoEn: 0,
    timer: null,
    pendiente: null,       // cola de saveCreds en curso
    conectando: null,      // promesa de conectar() en curso
    ocupado: false,        // acción manual (revincular / código) en curso
    cb: {}                 // { onQR, onOpen } de quien llamó a getOrCreateSession
  }
}

function obtenerEntrada(id) {
  let entry = sessions.get(id)
  if (!entry) {
    entry = nuevaEntrada(id)
    sessions.set(id, entry)
  }
  return entry
}

async function borrarSesionMongo(id, { desregistrar = true } = {}) {
  const { clearMongoAuthState, unregisterSession } = await import('./mongoAuthState.js')
  await clearMongoAuthState(id)
  if (desregistrar) await unregisterSession(id)
}

// -----------------------------------------------------------------------
// ¿La sesión ya está vinculada de verdad?
//
// SOLO cuenta una señal real de pair-success:
//  - creds.registered: Baileys lo pone en true únicamente al recibir el
//    par-success (lib/Socket/messages-recv.js).
//  - creds.account: la identidad firmada del dispositivo que Baileys
//    guarda al configurar el emparejamiento (configureSuccessfulPairing).
//  - abrioAlgunaVez: esta conexión ya llegó a 'open' al menos una vez.
//
// creds.me NO vale: requestPairingCode() lo rellena con un valor
// provisional ({ id: numero, name: '~' }) ANTES de que el usuario escriba
// el código, y Baileys usa `creds.me` para decidir entre hacer "login" y
// "registro" en el handshake. Considerar esa creds como "vinculada" hacía
// que un cierre intermedio reconectara en modo login con credenciales que
// no existen todavía → 401 → borrado de la sesión → código muerto.
// -----------------------------------------------------------------------
export function credencialesVinculadas(entry, creds) {
  return !!(entry?.abrioAlgunaVez || creds?.registered || creds?.account)
}

// -----------------------------------------------------------------------
// API compatible con la versión anterior
// -----------------------------------------------------------------------

// Solo cuenta como "activa" una sesión que llegó a autenticarse de verdad.
export function getActiveSessionIds() {
  return [...sessions.values()]
    .filter((entry) => entry.estado === 'conectado')
    .map((entry) => entry.id)
}

export function getSession(sessionId) {
  return sessions.get(String(sessionId))?.sock || undefined
}

// Estado de una sesión para dar retroalimentación en el chat (lo usa
// conectar.js para no dejar al usuario esperando un QR que nunca llega).
export function getEstadoSesion(sessionId) {
  const e = sessions.get(String(sessionId))
  if (!e) return { estado: 'desconocida', detalle: '', qr: false }
  return { estado: e.estado, detalle: e.detalle, qr: e.estado === 'qr' && !!e.qr }
}

export async function getOrCreateSession(sessionId, callbacks = {}) {
  const id = String(sessionId)
  const entry = obtenerEntrada(id)

  if (callbacks.onQR) entry.cb.onQR = callbacks.onQR
  if (callbacks.onOpen) entry.cb.onOpen = callbacks.onOpen

  if (entry.estado === 'conectado' && entry.sock) return entry.sock

  // Ya hay un socket vivo (conectando o esperando QR): no lo matamos,
  // solo le reenviamos el QR actual a quien acaba de pedirlo.
  if (entry.sock) {
    if (entry.qr && callbacks.onQR) {
      QRCode.toDataURL(entry.qr, { width: 300 }).then(callbacks.onQR).catch(() => {})
    }
    return entry.sock
  }

  if (entry.estado === 'caido') {
    entry.intentos = 0
    entry.reemplazos = 0
    entry.ciclosQR = 0
  }
  if (!entry.conectando) {
    entry.conectando = conectar(entry).finally(() => { entry.conectando = null })
  }
  await entry.conectando
  return entry.sock || undefined
}

// Se llama una vez al arrancar el bot principal, para reconectar
// automáticamente todas las sesiones de sub-usuarios que ya existían
// antes del reinicio (sin volver a pedirles el QR).
// `excluir`: ids que NO son sub-bots (por ejemplo el SESSION_ID del
// bot principal), para no abrir dos sockets con las mismas credenciales.
export async function restoreAllSessions(listRegisteredSessions, excluir = []) {
  let ids = []
  try {
    ids = (await listRegisteredSessions()).map(String)
  } catch (err) {
    console.error('Error listando sesiones registradas:', err)
    return
  }
  const fuera = new Set(excluir.map(String))
  for (const id of ids) {
    if (fuera.has(id)) continue
    getOrCreateSession(id).catch((err) =>
      console.error(`Error restaurando sesión ${id}:`, err)
    )
    await esperar(1500) // escalonado: no abrir todas las conexiones a la vez
  }
}

// -----------------------------------------------------------------------
// Decisión de qué hacer cuando se cierra la conexión.
// Función pura (exportada para poder probarla sin WhatsApp real).
// -----------------------------------------------------------------------
export function decidirCierre({ statusCode, motivo = '', vinculada, reemplazos, ciclosQR, intentos }) {
  // 401: normalmente es que el usuario cerró la sesión desde su teléfono
  // (credenciales inservibles). PERO un 401 cuyo motivo es "conflict" es
  // un choque de conexiones disfrazado (típico justo después de vincular,
  // cuando la conexión vieja aún se está cerrando). Borrar ahí destruiría
  // una sesión recién vinculada: se trata como 440.
  if (statusCode === DisconnectReason.loggedOut && vinculada) {
    if (/conflict/i.test(motivo)) {
      const n = reemplazos + 1
      if (n > MAX_REEMPLAZOS) {
        return { accion: 'terminar', borrar: false, mensaje: 'Conflicto de conexiones persistente (401/440). Vuelve a vincular.' }
      }
      return {
        accion: 'reconectar',
        ms: Math.min(5000 * n, ESPERA_MAX_MS),
        reemplazos: n,
        mensaje: 'Terminando de vincular (choque de conexiones)…',
        log: `401 "conflict" tras vincular: choque de conexiones #${n}. La sesión NO se borra.`
      }
    }
    return { accion: 'terminar', borrar: true, mensaje: 'Cerró sesión desde WhatsApp. Hay que volver a vincular.' }
  }
  // Un 401 SIN sesión vinculada (p. ej. se reconectó con el `me`
  // provisional de requestPairingCode) NO es un logout: cae abajo, a la
  // rama de "no vinculada", que limpia y reintenta en vez de borrar todo.

  // 403: WhatsApp rechazó la sesión. Reintentar no sirve; no borramos nada.
  if (statusCode === DisconnectReason.forbidden) {
    return { accion: 'terminar', borrar: false, mensaje: 'WhatsApp rechazó la sesión (403).' }
  }
  // 515: cierre normal justo después de escanear/escribir el código. Se
  // espera 2 s antes de reconectar para darle tiempo a la conexión vieja
  // a morir del todo (reconectar muy rápido provoca el 401 conflict).
  // conectar() hace `await entry.pendiente` antes de leer las creds, así
  // que saveCreds siempre termina antes de la reconexión.
  if (statusCode === DisconnectReason.restartRequired) {
    return { accion: 'reconectar', ms: 2000, mensaje: 'Terminando de vincular…' }
  }

  // Nunca llegó a vincularse (QR expirado, cierre antes de escribir el
  // código, login falso con creds provisionales...). Las credenciales no
  // valen nada: se limpian y se arranca un ciclo nuevo, hasta
  // MAX_CICLOS_QR veces; pasado eso, se rinde y borra la sesión.
  if (!vinculada) {
    const n = ciclosQR + 1
    if (n <= MAX_CICLOS_QR) {
      const qrExpirado = /QR refs attempts ended/i.test(motivo)
      return {
        accion: 'reconectar',
        ms: 1000,
        ciclosQR: n,
        limpiar: true,
        mensaje: qrExpirado
          ? 'El QR expiró. Generando uno nuevo…'
          : 'No se llegó a vincular. Reintentando con credenciales limpias…',
        log: qrExpirado
          ? `QR expirado (ciclo ${n}/${MAX_CICLOS_QR}). Generando un QR nuevo...`
          : `Cierre sin vincular (código ${statusCode}). Limpiando creds provisionales y reintentando (ciclo ${n}/${MAX_CICLOS_QR})...`
      }
    }
    return { accion: 'terminar', borrar: true, mensaje: 'No se llegó a vincular después de varios intentos. Vuelve a usar .conectar o .bot codigo.' }
  }

  // 440: otra conexión con las mismas credenciales (deploy en curso, doble socket...).
  if (statusCode === DisconnectReason.connectionReplaced) {
    const n = reemplazos + 1
    if (n > MAX_REEMPLAZOS) {
      return { accion: 'terminar', borrar: false, mensaje: 'Otra conexión está usando este número (440). Vuelve a vincular.' }
    }
    return { accion: 'reconectar', ms: Math.min(15000 * n, ESPERA_MAX_MS), reemplazos: n }
  }

  // Cualquier otra caída (red, 408, 428, 503...): reintentar con espera creciente.
  const n = intentos + 1
  const ms = Math.min(2000 * 2 ** (n - 1), ESPERA_MAX_MS)
  return { accion: 'reconectar', ms, intentos: n, mensaje: `Reintento ${n} en ${Math.round(ms / 1000)} s (código ${statusCode})` }
}

// -----------------------------------------------------------------------
// Conexión de una sesión (con reconexión automática)
// -----------------------------------------------------------------------

function programarReconexion(entry, ms, detalle) {
  clearTimeout(entry.timer)
  entry.estado = 'reconectando'
  entry.detalle = detalle || `Reintentando en ${Math.round(ms / 1000)} s`
  const gen = entry.gen
  entry.timer = setTimeout(() => {
    if (entry.gen !== gen) return
    conectar(entry).catch((err) =>
      console.error(`Error reconectando sesión ${entry.id}:`, err)
    )
  }, ms)
}

async function terminar(entry, motivo, { borrar }) {
  clearTimeout(entry.timer)
  entry.timer = null
  entry.estado = 'caido'
  entry.detalle = motivo
  entry.qr = null
  entry.codigo = null
  console.log(`🔒 [Sesión ${entry.id}] ${motivo}`)
  if (borrar) {
    try {
      await borrarSesionMongo(entry.id)
    } catch (err) {
      console.error(`Error borrando sesión ${entry.id} de Mongo:`, err.message)
    }
  }
}

async function conectar(entry) {
  const id = entry.id
  clearTimeout(entry.timer)
  entry.timer = null
  const gen = ++entry.gen // invalida los eventos de cualquier socket anterior

  const previo = entry.sock
  entry.sock = null
  if (previo) { try { previo.end(undefined) } catch {} }

  entry.qr = null
  entry.inicioCiclo = 0
  entry.estado = entry.abrioAlgunaVez || entry.intentos > 0 ? 'reconectando' : 'conectando'

  try {
    // Si el socket anterior estaba guardando credenciales (p. ej. justo
    // al terminar de vincular), esperamos a que termine antes de leerlas.
    await entry.pendiente

    const { state, saveCreds } = await useMongoAuthState(id)
    const { version } = await fetchLatestWaWebVersion()
    if (entry.gen !== gen) return // otro intento tomó el control mientras esperábamos

    const sock = crearSocketRapido({
      version,
      logger: pino({ level: 'silent' }),
      auth: state,
      browser: ['SOSI CODEX', 'Chrome', '1.0.0'],
      // No descargar historial al vincular: congela la sesión en grupos grandes
      shouldSyncHistoryMessage: () => false
    })
    entry.sock = sock

    sock.ev.on('creds.update', () => {
      if (entry.gen !== gen) return
      entry.pendiente = (entry.pendiente || Promise.resolve())
        .then(() => saveCreds())
        .catch((err) => console.error(`Error guardando credenciales de ${id}:`, err.message))
    })

    sock.ev.on('connection.update', async (update) => {
      if (entry.gen !== gen) return // evento de un socket viejo: ignorar
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        if (!entry.inicioCiclo) entry.inicioCiclo = Date.now()
        entry.qr = qr
        entry.estado = 'qr'
        entry.detalle = ''
        if (entry.cb.onQR) {
          try {
            entry.cb.onQR(await QRCode.toDataURL(qr, { width: 300 }))
          } catch (err) {
            console.error(`Error generando imagen QR para sesión ${id}:`, err.message)
          }
        }
      }

      if (connection === 'open') {
        entry.estado = 'conectado'
        entry.detalle = ''
        entry.qr = null
        entry.codigo = null
        entry.abrioAlgunaVez = true
        entry.intentos = 0
        entry.ciclosQR = 0
        // reemplazos (440) solo se limpia si la conexión anterior estuvo
        // estable un rato (5+ min). Si se abre y al instante la tumban con
        // 440, es la MISMA pelea de conflictos: el contador debe seguir
        // creciendo hasta MAX_REEMPLAZOS y rendirse, en vez de loopear
        // abrir→440→abrir para siempre.
        if (!entry.abiertoEn || Date.now() - entry.abiertoEn > 300000) entry.reemplazos = 0
        entry.abiertoEn = Date.now()
        console.log(`✅ [Sesión ${id}] conectada correctamente`)
        const onOpen = entry.cb.onOpen
        entry.cb.onOpen = null // se avisa una sola vez, no en cada reconexión
        if (onOpen) { try { onOpen() } catch (err) { console.error(err) } }
        return
      }

      if (connection !== 'close') return

      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode
      const motivo = lastDisconnect?.error?.message || ''
      entry.sock = null
      entry.qr = null
      console.log(`❌ [Sesión ${id}] Conexión cerrada. Código: ${statusCode} | ${motivo}`)

      const vinculada = credencialesVinculadas(entry, state.creds)
      const d = decidirCierre({
        statusCode,
        motivo,
        vinculada,
        reemplazos: entry.reemplazos,
        ciclosQR: entry.ciclosQR,
        intentos: entry.intentos
      })

      if (d.reemplazos !== undefined) entry.reemplazos = d.reemplazos
      if (d.ciclosQR !== undefined) entry.ciclosQR = d.ciclosQR
      if (d.intentos !== undefined) entry.intentos = d.intentos
      if (d.log) console.log(`⚠️ [Sesión ${id}] ${d.log}`)

      if (d.accion === 'terminar') {
        return terminar(entry, d.mensaje, { borrar: d.borrar })
      }

      if (d.limpiar) {
        // Las credenciales actuales no valen nada (provisionales o de un
        // ciclo de QR agotado): se limpian para que el ciclo nuevo arranque
        // de cero y no dispare un 401 por "login falso".
        try { await borrarSesionMongo(id, { desregistrar: false }) } catch (err) {
          console.error(`Error limpiando sesión ${id} de Mongo:`, err.message)
        }
      }
      return programarReconexion(entry, d.ms, d.mensaje)
    })

    sock.ev.on('messages.upsert', async (m) => {
      if (entry.gen !== gen) return
      // Guarda los "ver una sola vez" de TODOS los mensajes del lote, antes
      // de cualquier filtro. Igual que en zen.js, es para el comando .vv.
      for (const x of m.messages || []) {
        guardarViewOnce(sock, x).catch((err) => console.error(`[Sesión ${id}] Error guardando view-once:`, err.message))
      }
      if (m.type !== 'notify') return

      // ⚡ Se despacha TODO el lote (antes solo m.messages[0]) y cada handler
      // corre en segundo plano para que un comando lento no retrase al resto.
      // ANTI-DELETE: igual que en zen.js, cada sesión cachea sus mensajes y
      // detecta borrados sin bloquear el despacho (todo va en background).
      let antideleteCargado = null
      for (const msg of m.messages || []) {
        if (!msg?.message) continue
        const desnudo = normalizeMessageContent(msg.message)
        if (desnudo && desnudo !== msg.message) msg.message = desnudo

        try {
          if (msg.message.protocolMessage?.type === 0 /* REVOKE */) {
            antideleteCargado = antideleteCargado || import('./plugins/antidelete.js')
            antideleteCargado
              .then(({ manejarMensajeEliminado }) => manejarMensajeEliminado(sock, msg))
              .catch((err) => console.error(`Error antidelete de sesión ${id}:`, err.message))
            continue
          }
          antideleteCargado = antideleteCargado || import('./plugins/antidelete.js')
          antideleteCargado
            .then(({ cachearMensaje }) => cachearMensaje(msg))
            .catch((err) => console.error(`Error cacheando en sesión ${id}:`, err.message))

          const lote = { ...m, messages: [msg] }
          setImmediate(async () => {
            try {
              const { handler } = await import('./handler.js')
              await handler(sock, lote)
            } catch (err) {
              console.error(`Error en handler de sesión ${id}:`, err)
            }
          })
        } catch (err) {
          console.error(`Error en listener de sesión ${id}:`, err)
        }
      }
    })
  } catch (err) {
    console.error(`Error creando sesión ${id}:`, err.message)
    if (entry.gen === gen) {
      entry.intentos++
      programarReconexion(entry, Math.min(2000 * 2 ** (entry.intentos - 1), ESPERA_MAX_MS), `Error al conectar: ${err.message}`)
    }
  }
}

// Detiene el socket actual, borra sus credenciales y arranca uno limpio
// (genera un QR nuevo). Solo toca a ESTA sesión.
async function reiniciarLimpio(entry) {
  clearTimeout(entry.timer)
  entry.timer = null
  entry.gen++ // los eventos del socket viejo dejan de contar
  const viejo = entry.sock
  entry.sock = null
  if (viejo) { try { viejo.end(undefined) } catch {} }

  await entry.pendiente
  await esperar(300)
  await borrarSesionMongo(entry.id, { desregistrar: false })

  entry.abrioAlgunaVez = false
  entry.intentos = 0
  entry.reemplazos = 0
  entry.ciclosQR = 0
  entry.codigo = null
  entry.qr = null
  entry.detalle = ''
  await conectar(entry)
}

// -----------------------------------------------------------------------
// API para el panel web (/qr)
// -----------------------------------------------------------------------

let cacheRegistrados = { t: 0, ids: [] }

async function idsRegistrados(listRegisteredSessions) {
  if (Date.now() - cacheRegistrados.t < CACHE_REGISTRADOS_MS) return cacheRegistrados.ids
  try {
    cacheRegistrados = { t: Date.now(), ids: (await listRegisteredSessions()).map(String) }
  } catch (err) {
    console.error('Error listando sesiones registradas:', err.message)
  }
  return cacheRegistrados.ids
}

// Lista de sub-bots (registrados en Mongo + los que están en memoria).
export async function estadoSubBots(listRegisteredSessions, excluir = []) {
  const ids = new Set([...(await idsRegistrados(listRegisteredSessions)), ...sessions.keys()])
  for (const x of excluir) ids.delete(String(x))

  const lista = []
  for (const id of [...ids].sort()) {
    const e = sessions.get(id)
    if (!e) {
      lista.push({ id, estado: 'conectando', detalle: 'Iniciando…', qr: null, codigo: null })
      continue
    }
    let qr = null
    if (e.estado === 'qr' && e.qr) {
      try { qr = await QRCode.toDataURL(e.qr, { width: 260, margin: 1 }) } catch {}
    }
    const codigo = e.codigo && Date.now() - e.codigoAt < CODIGO_VIGENCIA_MS ? e.codigo : null
    lista.push({ id, estado: e.estado, detalle: e.detalle, qr, codigo })
  }
  return lista
}

// Agrega un bot nuevo (o reconecta uno existente SIN borrar su sesión).
export async function agregarSubBot(sessionId) {
  const id = String(sessionId)
  const entry = sessions.get(id)
  if (entry?.estado === 'conectado') {
    return { status: 409, error: 'Ese número ya está conectado como sub-bot.' }
  }
  await getOrCreateSession(id)
  return { status: 200, ok: true }
}

// "Volver a vincular": borra la sesión de ESTE bot y genera un QR nuevo.
export async function revincularSubBot(sessionId) {
  const id = String(sessionId)
  const entry = obtenerEntrada(id)
  if (entry.ocupado) return { status: 429, error: 'Este bot ya se está reiniciando. Espera unos segundos.' }
  entry.ocupado = true
  try {
    await reiniciarLimpio(entry)
    return { status: 200, ok: true }
  } catch (err) {
    console.error(`Error revinculando ${id}:`, err)
    return { status: 500, error: 'No se pudo reiniciar la vinculación (' + err.message + ').' }
  } finally {
    entry.ocupado = false
  }
}

// Código de vinculación de 8 caracteres para ESTE bot (el número es su id).
//
// Hace el arranque completo él mismo: NO hace falta (y es dañino) llamar
// antes a getOrCreateSession, porque casi siempre terminaría en
// reiniciarLimpio() y quedarían dos sockets y dos borrados de auth en
// menos de un segundo para el mismo número. Aquí hay un único arranque
// limpio: o se aprovecha un QR fresco ya abierto, o se (re)inicia UNA vez.
export async function pedirCodigoSubBot(sessionId, { forzar = false, onOpen } = {}) {
  const id = String(sessionId)
  const numero = id.replace(/\D/g, '')
  const entry = obtenerEntrada(id)
  if (numero.length < 8 || numero.length > 15) {
    return { status: 400, error: 'El identificador de este bot no es un número de teléfono válido.' }
  }
  if ((entry.estado === 'conectado' || entry.estado === 'reconectando') && !forzar) {
    return { status: 409, error: 'Este bot no está caído. Confirma que quieres volver a vincularlo.' }
  }
  if (entry.ocupado) return { status: 429, error: 'Ya se está generando un código. Espera unos segundos.' }
  const espera = COOLDOWN_CODIGO_MS - (Date.now() - entry.ultimoPedidoCodigo)
  if (espera > 0) return { status: 429, error: 'Espera ' + Math.ceil(espera / 1000) + ' s antes de pedir otro código.' }

  entry.ocupado = true
  try {
    if (onOpen) entry.cb.onOpen = onOpen

    // Con el QR muy avanzado el código no alcanzaría a usarse: un único
    // reinicio limpio antes de pedir el código.
    const fresco = entry.sock && entry.estado === 'qr' && Date.now() - entry.inicioCiclo < QR_FRESCO_MS
    if (!fresco) {
      if (entry.sock || entry.conectando) {
        await reiniciarLimpio(entry)
      } else {
        if (entry.estado === 'caido') {
          entry.intentos = 0
          entry.reemplazos = 0
          entry.ciclosQR = 0
        }
        entry.conectando = conectar(entry).finally(() => { entry.conectando = null })
        await entry.conectando
      }
    }

    const listo = await esperarHasta(() => entry.estado === 'qr' || entry.estado === 'conectado' || entry.estado === 'caido', 30000)
    if (!listo || entry.estado !== 'qr' || !entry.sock) {
      return { status: 503, error: 'No se pudo conectar con WhatsApp para generar el código. Intenta otra vez o usa el QR.' }
    }
    // Baileys 7.2.4: requestPairingCode espera la confirmación del servidor
    // (companion_hello) y lanza error si WhatsApp lo rechaza, en vez de
    // devolver un código que nunca podría vincularse.
    const codigo = await entry.sock.requestPairingCode(numero)
    const legible = codigo.match(/.{1,4}/g)?.join('-') || codigo
    entry.codigo = legible
    entry.codigoAt = Date.now()
    entry.ultimoPedidoCodigo = Date.now()
    console.log(`🔑 [Sesión ${id}] Código de vinculación: ${legible}`)
    return { status: 200, ok: true, numero, codigo: legible }
  } catch (err) {
    console.log(`❌ [Sesión ${id}] Error generando el código:`, err?.message || err)
    return { status: 500, error: 'No se pudo generar el código (' + (err?.message || 'error desconocido') + '). Prueba otra vez o usa el QR.' }
  } finally {
    entry.ocupado = false
  }
}
