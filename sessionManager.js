import {
  makeWASocket,
  fetchLatestWaWebVersion,
  DisconnectReason
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import pino from 'pino'
import QRCode from 'qrcode'
import { useMongoAuthState } from './mongoAuthState.js'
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
// 5) FIX CÓDIGO DE VINCULACIÓN MUERTO:
//    a) requestPairingCode() de Baileys escribe creds.me PROVISIONAL (jid
//       con name '~') y emite creds.update. Ese me NO significa que el
//       número esté vinculado: solo que se pidió un código. La señal REAL
//       de vínculo es creds.account (configureSuccessfulPairing) o
//       creds.registered (true solo al confirmar el pair).
//    b) Baileys envía el nombre del dispositivo como "browser[1]
//       (browser[0])" (companion_platform_display). Con la identidad de
//       estas sesiones eso es "Chrome (SOSI CODEX)", nombre que WhatsApp
//       rechaza para códigos de vinculación: la librería devuelve el
//       código, pero al escribirlo en el teléfono NO vincula. Igual que en
//       zen.js (pedirCodigoConNombreValido), solo para ese paso se usa
//       "Chrome (Windows)".
// -----------------------------------------------------------------------

const sessions = new Map() // sessionId -> entrada (ver nuevaEntrada)

const ESPERA_MAX_MS = 60000
const MAX_REEMPLAZOS = 8            // 440/401-conflict seguidos antes de rendirse
const MAX_CICLOS_QR = 5             // ciclos de QR seguidos sin que nadie escanee antes de rendirse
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

    const sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      auth: state,
      browser: ['SOSI CODEX', 'Chrome', '1.0.0']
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
        entry.reemplazos = 0
        entry.ciclosQR = 0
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

      const creds = state.creds
      // FIX: creds.me NO cuenta como vínculo real. requestPairingCode()
      // escribe un me provisional (name '~') ANTES de que el usuario escriba
      // el código; si contaba, un cierre intermedio dejaba "vinculada" en
      // true y un 401 posterior borraba la sesión con el código aún vivo.
      // Señales REALES: creds.account la escribe configureSuccessfulPairing
      // (tras pair-success) y creds.registered se pone true al confirmar.
      const vinculada = entry.abrioAlgunaVez || !!(creds?.registered || creds?.account)

      // 401: normalmente es que el usuario cerró la sesión desde su
      // teléfono (credenciales inservibles). PERO un 401 cuyo motivo es
      // "conflict" es un choque de conexiones disfrazado (típico justo
      // después de vincular, cuando la conexión vieja aún se está cerrando).
      // Borrar ahí destruiría una sesión recién vinculada: se trata como 440.
      if (statusCode === DisconnectReason.loggedOut) {
        if (vinculada && /conflict/i.test(motivo)) {
          entry.reemplazos++
          if (entry.reemplazos > MAX_REEMPLAZOS) {
            return terminar(entry, 'Conflicto de conexiones persistente (401/440). Vuelve a vincular.', { borrar: false })
          }
          console.log(`⚠️ [Sesión ${id}] 401 "conflict" tras vincular: choque de conexiones #${entry.reemplazos}. La sesión NO se borra.`)
          return programarReconexion(entry, Math.min(5000 * entry.reemplazos, ESPERA_MAX_MS), 'Terminando de vincular (choque de conexiones)…')
        }
        return terminar(entry, 'Cerró sesión desde WhatsApp. Hay que volver a vincular.', { borrar: true })
      }
      // 403: WhatsApp rechazó la sesión. Reintentar no sirve; no borramos nada.
      if (statusCode === DisconnectReason.forbidden) {
        return terminar(entry, 'WhatsApp rechazó la sesión (403).', { borrar: false })
      }
      // 515: cierre normal justo después de escanear/escribir el código.
      // Se espera 2 s antes de reconectar para darle tiempo a la conexión
      // vieja a morir del todo (reconectar muy rápido provoca el 401 conflict).
      if (statusCode === DisconnectReason.restartRequired) {
        console.log(`🔁 [Sesión ${id}] 515 tras vincular: esperando 2 s para reconectar...`)
        return programarReconexion(entry, 2000, 'Terminando de vincular…')
      }

      // FIX QR EXPIRADO: se acabaron los QR del ciclo (408 "QR refs attempts
      // ended") y nadie vinculó. Antes la sesión moría aquí. Ahora arrancamos
      // un ciclo nuevo con QR fresco, hasta MAX_CICLOS_QR veces seguidas.
      if (!vinculada && /QR refs attempts ended/i.test(motivo)) {
        entry.ciclosQR++
        if (entry.ciclosQR <= MAX_CICLOS_QR) {
          console.log(`🔄 [Sesión ${id}] QR expirado (ciclo ${entry.ciclosQR}/${MAX_CICLOS_QR}). Generando un QR nuevo...`)
          // Las credenciales de un ciclo de QR agotado están vacías: se
          // limpian para que el próximo ciclo arranque de cero sin 401.
          try { await borrarSesionMongo(id, { desregistrar: false }) } catch (err) {
            console.error(`Error limpiando sesión ${id} de Mongo:`, err.message)
          }
          return programarReconexion(entry, 1000, 'El QR expiró. Generando uno nuevo…')
        }
        return terminar(entry, 'Nadie escaneó el QR después de varios intentos. Usa .conectar para generar otro.', { borrar: true })
      }

      // Nunca llegó a vincularse (conexión cortada antes de escanear O antes
      // de escribir el código de vinculación). Se limpia para que el siguiente
      // intento arranque de cero.
      if (!vinculada) {
        return terminar(entry, 'No se llegó a vincular. Vuelve a usar .conectar o .bot codigo.', { borrar: true })
      }
      // 440: otra conexión con las mismas credenciales (deploy en curso, doble socket...).
      if (statusCode === DisconnectReason.connectionReplaced) {
        entry.reemplazos++
        if (entry.reemplazos > MAX_REEMPLAZOS) {
          return terminar(entry, 'Otra conexión está usando este número (440). Vuelve a vincular.', { borrar: false })
        }
        return programarReconexion(entry, Math.min(15000 * entry.reemplazos, ESPERA_MAX_MS))
      }
      // Cualquier otra caída (red, 408, 428, 503...): reintentar con espera creciente.
      entry.intentos++
      const esperaCaida = Math.min(2000 * 2 ** (entry.intentos - 1), ESPERA_MAX_MS)
      programarReconexion(entry, esperaCaida, `Reintento ${entry.intentos} en ${Math.round(esperaCaida / 1000)} s (código ${statusCode})`)
    })

    sock.ev.on('messages.upsert', async (m) => {
      if (entry.gen !== gen) return
      if (m.type !== 'notify') return
      const msg = m.messages[0]
      if (!msg?.message) return

      try {
        const { handler } = await import('./handler.js')
        await handler(sock, m)
      } catch (err) {
        console.error(`Error en handler de sesión ${id}:`, err)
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
// Un solo arranque limpio: borra credenciales viejas y abre el socket que
// espera el código. No crea sockets intermedios.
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
  const esperaRestante = COOLDOWN_CODIGO_MS - (Date.now() - entry.ultimoPedidoCodigo)
  if (esperaRestante > 0) return { status: 429, error: 'Espera ' + Math.ceil(esperaRestante / 1000) + ' s antes de pedir otro código.' }

  entry.ocupado = true
  try {
    // El que llama puede querer aviso en el chat cuando la sesión abra de
    // verdad; se registra en la entrada ANTES del arranque limpio para que
    // sobreviva al reinicio y no se pierda el aviso de "conectado".
    if (onOpen) entry.cb.onOpen = onOpen

    // Un solo arranque: borramos credenciales viejas y arrancamos un socket
    // nuevo que ya queda esperando el código. Antes bot.js llamaba primero a
    // getOrCreateSession() y después aquí casi siempre corría reiniciarLimpio(),
    // es decir dos sockets y dos borrados de auth en ~1 s para el mismo número.
    await reiniciarLimpio(entry)

    const listo = await esperarHasta(() => entry.estado === 'qr' || entry.estado === 'conectado' || entry.estado === 'caido', 30000)
    if (!listo || entry.estado !== 'qr' || !entry.sock) {
      return { status: 503, error: 'No se pudo conectar con WhatsApp para generar el código. Intenta otra vez o usa el QR.' }
    }
    // Arreglo heredado de zen.js (pedirCodigoConNombreValido): Baileys envía
    // el nombre del dispositivo como "browser[1] (browser[0])". Con la
    // identidad de la sesión eso sale "Chrome (SOSI CODEX)", un nombre que
    // WhatsApp rechaza para códigos: la librería devuelve el código pero al
    // escribirlo en el teléfono NO vincula. Solo para este paso usamos
    // "Chrome (Windows)"; la identidad del socket no se toca.
    const sock = entry.sock
    const osOriginal = sock.browser?.[0]
    const navOriginal = sock.browser?.[1]
    if (osOriginal && navOriginal) {
      sock.browser[0] = 'Windows'
      sock.browser[1] = 'Chrome'
    }
    let codigo
    try {
      console.log(`🔑 [Sesión ${id}] Pidiendo código de vinculación para ${numero}...`)
      codigo = await sock.requestPairingCode(numero)
    } finally {
      if (osOriginal && navOriginal) {
        sock.browser[0] = osOriginal
        sock.browser[1] = navOriginal
      }
    }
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
