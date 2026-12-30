import 'dotenv/config'
import http from 'http'
import {
  makeWASocket,
  Browsers,
  fetchLatestWaWebVersion,
  DisconnectReason,
  downloadContentFromMessage,
  normalizeMessageContent
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import QRCode from 'qrcode'
import NodeCache from 'node-cache'
import { handler } from './handler.js'
import { webcamApp } from './webcam.js'
import { botConfig } from './config.js'
import { handleGroupParticipantsUpdate } from './plugins/bienvenida.js'
import { cachearMensaje, manejarMensajeEliminado } from './plugins/antidelete.js'
import { useMongoAuthState, listRegisteredSessions, clearMongoAuthState } from './mongoAuthState.js'
import { restoreAllSessions } from './sessionManager.js'
import { guardarViewOnce } from './vvCache.js'
import { leerBoton } from './botones.js'
import { iniciarProgramador } from './practicaScheduler.js'
import { iniciarProgramadorCultura } from './culturaScheduler.js'
import * as practica from './plugins/practica.js'
import Practica from './models/Practica.js'
import fs from 'fs'
import path from 'path'
const { convertirPDF, CARPETA_PAGINAS } = practica

// -----------------------------------------------------------------------
// IDENTIDAD DEL DISPOSITIVO VINCULADO
// WhatsApp NO entrega el contenido de los "ver una vez" a los dispositivos
// vinculados tipo web/Chrome (el mensaje llega vacío). Solo lo entrega a los
// que se identifican como Android. Por eso antes el .vv nunca encontraba nada.
//
// La identidad se fija al VINCULAR: si la cambias, hay que cerrar la sesión
// del bot en el celular (Dispositivos vinculados) y vincular de nuevo.
// Requiere @whiskeysockets/baileys 7.0.0-rc14 o más nuevo.
//
// Es una copia (array normal) porque al pedir un código de vinculación se
// cambia un instante el nombre del dispositivo (ver pedirCodigoConNombreValido).
// -----------------------------------------------------------------------
// Por defecto: identidad Android (la única con la que .vv recibe los
// "ver una vez"). Si WhatsApp rechazara la vinculación Android (401 inicial),
// el flujo de abajo cambia solo a Chrome y avisa en los logs. Para forzar
// Chrome desde el arranque pon IDENTIDAD=chrome en Render.
const USAR_CHROME = process.env.IDENTIDAD === 'chrome'
let modoChrome = USAR_CHROME
let TIENE_PRESET_ANDROID = !USAR_CHROME
let IDENTIDAD_BOT = [...(USAR_CHROME
  ? Browsers.ubuntu('Chrome')
  : (typeof Browsers.android === 'function'
      ? Browsers.android('Android')
      : ['Android', 'Android', '14']))]

function recalcularIdentidad() {
  TIENE_PRESET_ANDROID = !modoChrome
  IDENTIDAD_BOT = [...(modoChrome
    ? Browsers.ubuntu('Chrome')
    : (typeof Browsers.android === 'function'
        ? Browsers.android('Android')
        : ['Android', 'Android', '14']))]
}

// -----------------------------------------------------------------------
// ESTADO DE LA VINCULACIÓN (lo lee el panel web /qr)
// -----------------------------------------------------------------------
let ultimoQR = null        // texto del QR actual (null si no hay, o si ya está conectado)
let botConectado = false   // true cuando WhatsApp confirmó la conexión
let ultimoPedidoCodigo = 0 // cuándo se entregó el último código (para no pedir en ráfaga)
let generandoCodigo = false
let inicioCicloQR = 0      // cuándo salió el primer QR del socket actual

// WhatsApp cierra la conexión (408 "QR refs attempts ended") ~160 s después de
// mostrar el primer QR si nadie vincula. Un código pedido cuando ya casi se
// acaba ese tiempo muere junto con la conexión, así que en ese caso
// reiniciamos para que el código tenga el ciclo completo.
const CICLO_QR_MS = 160000
const MIN_RESTANTE_MS = 100000
const COOLDOWN_CODIGO_MS = 15000

// -----------------------------------------------------------------------
// Contador de reconexiones fallidas seguidas. Antes alcanzaba el tope y
// borraba la sesión de Mongo: una caída de red de ~2 minutos bastaba para
// desvincular el bot. Ahora el tope SOLO fija la espera máxima de reintento
// (60 s); las credenciales jamás se borran por caídas transitorias.
// -----------------------------------------------------------------------
let intentosFallidosSeguidos = 0
const MAX_INTENTOS_ANTES_DE_RESET = 5

// Cuenta los 401 recibidos sin que el bot llegue a conectarse. Con el
// cambio inmediato a Chrome (ver abajo) rara vez pasa de 1.
let fallos401Seguidos = 0

// Anti-choque de deploy en Render: el contenedor viejo y el nuevo usan la
// misma sesión. Un 440 (conflict) es normal durante unos segundos, NO
// significa credenciales rotas, así que no cuenta para el reset.
// ID de la sesión principal en Mongo. Se puede cambiar con la variable de
// entorno SESSION_ID (en Render) para aislarse de otra copia del bot que
// siga usando la sesión 'main'.
const SESSION_ID = process.env.SESSION_ID || 'main'

let conflictosSeguidos = 0
let cerrandoApp = false
let sockActual = null
// true cuando el bot principal llegó a 'open' al menos una vez en esta
// corrida. Sirve para distinguir un 401 por rechazo al vincular (nunca
// abrió) de un logout real de una sesión que sí funcionaba.
let llegoAConectarse = false

// Cuando Render apaga el contenedor viejo (SIGTERM), cerramos el socket
// y dejamos de reconectar para no pelear con el contenedor nuevo.
process.on('SIGTERM', () => {
  console.log('🛑 SIGTERM recibido (deploy). Cerrando WhatsApp sin tocar la sesión...')
  cerrandoApp = true
  try { sockActual?.end(undefined) } catch {}
  setTimeout(() => process.exit(0), 1500)
})

// -----------------------------------------------------------------------
// CLAVE OPCIONAL DEL PANEL
// Si creas la variable PANEL_KEY en Render, las rutas /qr, /codigo y
// /reset-session solo funcionan con la clave:
//   https://tu-app.onrender.com/qr?key=TU_CLAVE
// Sin clave, cualquiera que conozca el enlace podría vincular o resetear
// tu bot. La ruta "/" (keep-alive) sigue siendo pública.
// -----------------------------------------------------------------------
const PANEL_KEY = process.env.PANEL_KEY || ''
const autorizado = (url) => !PANEL_KEY || url.searchParams.get('key') === PANEL_KEY
if (!PANEL_KEY) {
  console.log('⚠️ PANEL_KEY no está definida: cualquiera con el enlace /qr puede vincular o resetear el bot.')
}

function responderJSON(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

function leerJSON(req, maxBytes = 2048) {
  return new Promise((resolve, reject) => {
    let datos = ''
    req.on('data', (chunk) => {
      datos += chunk
      if (datos.length > maxBytes) {
        reject(new Error('Cuerpo demasiado grande'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try { resolve(datos ? JSON.parse(datos) : {}) } catch { reject(new Error('JSON inválido')) }
    })
    req.on('error', reject)
  })
}

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Espera a que el bot muestre un QR (solo un bot SIN vincular muestra QR).
async function esperarQR(msMax) {
  const fin = Date.now() + msMax
  while (!ultimoQR && !botConectado && Date.now() < fin) await esperar(300)
  return !!ultimoQR
}

// -----------------------------------------------------------------------
// CÓDIGO DE VINCULACIÓN (alternativa al QR)
// Pide a WhatsApp un código de 8 caracteres para el número indicado. Se
// escribe en: WhatsApp > Dispositivos vinculados > Vincular un dispositivo >
// Vincular con el número de teléfono. Solo funciona mientras el bot NO está
// vinculado y ya está conectado a WhatsApp esperando (cuando hay un QR).
// -----------------------------------------------------------------------

// 🆕 Arreglo 1: Baileys manda a WhatsApp el nombre del dispositivo como
// "<IDENTIDAD[1]> (<IDENTITY[0]>)". Con la identidad Android eso es
// "Android (Android)", un nombre que WhatsApp NO acepta para códigos: la
// librería te devuelve el código, pero WhatsApp lo rechaza después (código
// muerto, en el celular sale "incorrecto"). Solo para este paso usamos un
// nombre normal ("Chrome (Windows)"). La identidad Android (la que permite
// recibir los "ver una vez") ya se envió al conectar y no se toca.
async function pedirCodigoConNombreValido(numero) {
  if (!TIENE_PRESET_ANDROID) return await sockActual.requestPairingCode(numero)
  const [os, navegador] = [IDENTIDAD_BOT[0], IDENTIDAD_BOT[1]]
  IDENTIDAD_BOT[0] = 'Windows'
  IDENTIDAD_BOT[1] = 'Chrome'
  try {
    return await sockActual.requestPairingCode(numero)
  } finally {
    IDENTIDAD_BOT[0] = os
    IDENTIDAD_BOT[1] = navegador
  }
}

// 🆕 Arreglo 2: reinicia la conexión para tener un ciclo de QR/código nuevo
// y completo. Solo se llama cuando YA hay un QR en pantalla (o sea, el bot
// NO está vinculado), así que borrar la sesión no pierde nada.
async function reiniciarParaCodigo() {
  console.log('🔄 Reiniciando la conexión para que el código tenga el tiempo completo...')
  ultimoQR = null
  try { sockActual?.end(undefined) } catch {}
  // Borra el número que dejó guardado un código anterior (evita el 401 al reconectar)
  await clearMongoAuthState(SESSION_ID)
  return esperarQR(30000)
}

async function generarCodigoVinculacion(numeroCrudo) {
  let numero = String(numeroCrudo || '').replace(/\D/g, '')
  if (numero.length === 9 && numero.startsWith('9')) numero = '51' + numero // solo 9 dígitos: se asume Perú
  if (numero.length < 8 || numero.length > 15) {
    return { status: 400, error: 'Número inválido. Escríbelo con código de país, sin + ni espacios (Perú: 51 + tu número).' }
  }
  if (botConectado || sockActual?.authState?.creds?.registered) {
    return { status: 409, error: 'El bot ya está vinculado. Para vincular otro número, cierra su sesión en WhatsApp > Dispositivos vinculados.' }
  }
  if (generandoCodigo) {
    return { status: 429, error: 'Ya se está generando un código. Espera unos segundos.' }
  }
  const espera = COOLDOWN_CODIGO_MS - (Date.now() - ultimoPedidoCodigo)
  if (espera > 0) {
    return { status: 429, error: 'Espera ' + Math.ceil(espera / 1000) + ' s antes de pedir otro código.' }
  }

  generandoCodigo = true
  try {
    // Si el bot está reconectando, esperamos a que salga el QR
    if (!ultimoQR && !(await esperarQR(20000))) {
      if (botConectado) return { status: 409, error: 'El bot ya quedó vinculado.' }
      return { status: 503, error: 'El bot todavía se está conectando a WhatsApp. Espera unos segundos e intenta otra vez.' }
    }

    // Si al QR le queda poco tiempo, reiniciamos para tener el ciclo completo
    if (Date.now() - inicioCicloQR > CICLO_QR_MS - MIN_RESTANTE_MS) {
      if (!(await reiniciarParaCodigo())) {
        return { status: 503, error: 'No se pudo reiniciar la conexión con WhatsApp. Intenta otra vez o usa el QR.' }
      }
    }

    const codigo = await pedirCodigoConNombreValido(numero)
    const legible = codigo.match(/.{1,4}/g)?.join('-') || codigo
    console.log(`🔑 Código de vinculación para +${numero}: ${legible}`)
    ultimoPedidoCodigo = Date.now()
    return { status: 200, ok: true, numero, codigo: legible }
  } catch (err) {
    console.log('❌ Error generando el código:', err?.message || err)
    return { status: 500, error: 'No se pudo generar el código (' + (err?.message || 'error desconocido') + '). Prueba otra vez o usa el QR.' }
  } finally {
    generandoCodigo = false
  }
}

// -----------------------------------------------------------------------
// PÁGINA /qr con dos opciones: QR y Código.
// El QR se refresca solo cada 3 segundos (sin recargar la página, así no se
// borra el número que estás escribiendo). OJO: dentro de este texto no uses
// comillas invertidas ni el signo de dólar con llaves.
// -----------------------------------------------------------------------
const PAGINA_VINCULAR = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vincular bot</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 24px 16px; display: flex; flex-direction: column; align-items: center; }
  .caja { width: 100%; max-width: 360px; text-align: center; }
  .tabs { display: flex; gap: 8px; margin: 12px 0 20px; }
  .tabs button { flex: 1; padding: 12px; font-size: 16px; border: 1px solid #888; border-radius: 10px; background: transparent; color: inherit; }
  .tabs button.activo { background: #25d366; border-color: #25d366; color: #000; font-weight: 600; }
  #qr { width: 280px; height: 280px; background: #fff; padding: 8px; border-radius: 12px; box-sizing: content-box; }
  input { width: 100%; box-sizing: border-box; padding: 12px; font-size: 18px; border-radius: 10px; border: 1px solid #888; margin: 8px 0; }
  .btn { width: 100%; padding: 12px; font-size: 16px; font-weight: 600; border: 0; border-radius: 10px; background: #25d366; color: #000; }
  .btn:disabled { opacity: .5; }
  #codigo { font-size: 38px; letter-spacing: 3px; font-family: ui-monospace, monospace; font-weight: 700; margin: 16px 0 8px; }
  .nota { font-size: 14px; opacity: .8; }
  .error { color: #e5484d; opacity: 1; }
  .oculto { display: none; }
</style>
</head>
<body>
<div class="caja">
  <h2>Vincular el bot</h2>

  <div id="listo" class="oculto">
    <h3>✅ Bot conectado</h3>
    <p class="nota">Ya no necesitas QR ni código.</p>
  </div>

  <div id="vincular">
    <div class="tabs">
      <button id="tab-qr" class="activo" onclick="ver('qr')">📷 QR</button>
      <button id="tab-codigo" onclick="ver('codigo')">🔢 Código</button>
    </div>

    <div id="p-qr">
      <img id="qr" alt="QR de WhatsApp" class="oculto">
      <p id="estado" class="nota">Conectando con WhatsApp…</p>
      <p class="nota">WhatsApp &gt; Dispositivos vinculados &gt; Vincular un dispositivo</p>
    </div>

    <div id="p-codigo" class="oculto">
      <p class="nota">Escribe tu número con código de país, sin + ni espacios.<br>Perú: 51 + tu número (si pones solo 9 dígitos, se asume +51).</p>
      <input id="numero" type="tel" inputmode="numeric" placeholder="51987654321" autocomplete="tel">
      <button id="btn" class="btn">Generar código</button>
      <div id="codigo"></div>
      <p id="msg" class="nota"></p>
      <p class="nota">WhatsApp &gt; Dispositivos vinculados &gt; Vincular con el número de teléfono</p>
      <p class="nota">Si WhatsApp dice que el código es incorrecto, usa la pestaña QR.</p>
    </div>
  </div>
</div>

<script>
  var KEY = new URLSearchParams(location.search).get('key') || '';
  function el(id) { return document.getElementById(id); }

  function ver(tab) {
    el('p-qr').className = tab === 'qr' ? '' : 'oculto';
    el('p-codigo').className = tab === 'codigo' ? '' : 'oculto';
    el('tab-qr').className = tab === 'qr' ? 'activo' : '';
    el('tab-codigo').className = tab === 'codigo' ? 'activo' : '';
  }

  function actualizar() {
    fetch('/qr-data?key=' + encodeURIComponent(KEY))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.error) { el('estado').textContent = d.error; return; }
        if (d.estado === 'conectado') {
          el('vincular').className = 'oculto';
          el('listo').className = '';
          return;
        }
        el('vincular').className = '';
        el('listo').className = 'oculto';
        if (d.estado === 'qr') {
          el('qr').src = d.qr;
          el('qr').className = '';
          el('estado').textContent = 'Escanéalo con WhatsApp (se renueva solo)';
        } else {
          el('qr').className = 'oculto';
          el('estado').textContent = 'Conectando con WhatsApp… espera unos segundos';
        }
      })
      .catch(function () { el('estado').textContent = 'Sin conexión con el servidor…'; });
  }

  function pedir() {
    el('msg').className = 'nota';
    el('msg').textContent = 'Generando… puede tardar hasta 30 segundos';
    el('codigo').textContent = '';
    el('btn').disabled = true;
    fetch('/codigo?key=' + encodeURIComponent(KEY), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numero: el('numero').value })
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        el('btn').disabled = false;
        if (d.ok) {
          el('codigo').textContent = d.codigo;
          el('msg').textContent = 'Código para +' + d.numero + '. Escríbelo en WhatsApp ahora, dura unos 2 minutos.';
        } else {
          el('msg').className = 'nota error';
          el('msg').textContent = d.error || 'No se pudo generar el código.';
        }
      })
      .catch(function () {
        el('btn').disabled = false;
        el('msg').className = 'nota error';
        el('msg').textContent = 'Error de conexión. Intenta otra vez.';
      });
  }

  actualizar();
  setInterval(actualizar, 3000);
</script>
</body>
</html>`

// -----------------------------------------------------------------------
// Render (plan free) apaga cualquier Web Service que no reciba tráfico
// HTTP durante 15 minutos. El bot de WhatsApp no recibe tráfico HTTP por
// sí mismo, así que abrimos un servidor mínimo que responde "OK" a
// cualquier petición. Un servicio externo (cron-job.org, UptimeRobot,
// etc.) le pega a esta URL cada 10-14 minutos para que Render nunca lo
// vea inactivo. Render inyecta el puerto correcto en process.env.PORT.
//
// Rutas:
//   /              -> keep-alive ("SOSI CODEX activo")
//   /qr            -> panel para vincular con QR o con código
//   /qr-data       -> estado y QR actual (lo usa el panel)
//   /codigo (POST) -> genera el código de vinculación para un número
//   /reset-session -> borra la sesión y fuerza un QR nuevo
//   /capture/:id, /upload -> cámara web (delegadas a webcamApp)
// -----------------------------------------------------------------------
const PORT = process.env.PORT || 3000
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    const ruta = url.pathname

    if (ruta.startsWith('/capture/') || ruta === '/upload') {
      return webcamApp(req, res)
    }

    if (['/qr', '/qr-data', '/codigo', '/reset-session'].includes(ruta) && !autorizado(url)) {
      return responderJSON(res, 401, { ok: false, error: 'Falta la clave. Abre el enlace con ?key=TU_CLAVE' })
    }

    if (ruta === '/reset-session') {
      await clearMongoAuthState(SESSION_ID)
      ultimoQR = null
      intentosFallidosSeguidos = 0
      fallos401Seguidos = 0
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('✅ Sesión borrada de Mongo. El bot generará un QR nuevo en unos segundos, revisa /qr')
      console.log('🗑️ Sesión "' + SESSION_ID + '" borrada manualmente vía /reset-session')
      // Cierra el socket actual para que reconecte ya con la sesión vacía
      try { sockActual?.end(undefined) } catch {}
      return
    }

    if (ruta === '/qr') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(PAGINA_VINCULAR)
    }

    if (ruta === '/qr-data') {
      if (botConectado) return responderJSON(res, 200, { estado: 'conectado' })
      if (ultimoQR) {
        const qr = await QRCode.toDataURL(ultimoQR, { width: 300, margin: 1 })
        return responderJSON(res, 200, { estado: 'qr', qr })
      }
      return responderJSON(res, 200, { estado: 'conectando' })
    }

    if (ruta === '/codigo') {
      if (req.method !== 'POST') return responderJSON(res, 405, { ok: false, error: 'Usa el botón de la página /qr' })
      const cuerpo = await leerJSON(req)
      const r = await generarCodigoVinculacion(cuerpo.numero)
      return responderJSON(res, r.status, { ok: !!r.ok, numero: r.numero, codigo: r.codigo, error: r.error })
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('SOSI CODEX activo ✅')
  } catch (err) {
    console.error('⚠️ Error en el servidor web:', err)
    if (!res.headersSent) responderJSON(res, 500, { ok: false, error: 'Error interno del servidor' })
    else res.end()
  }
}).listen(PORT, () => {
  console.log(`🌐 Servidor escuchando en el puerto ${PORT} (panel de vinculación en /qr)`)
})

// --- BLINDAJE GLOBAL: evita que errores no capturados tumben el bot ---
process.on('uncaughtException', (err) => {
  console.error('⚠️ Error no capturado (uncaughtException):', err)
})

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ Promesa rechazada no manejada (unhandledRejection):', reason)
})
// -----------------------------------------------------------------------

async function startBot() {
  const commit = (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7)
  const instancia = process.env.RENDER_INSTANCE_ID || 'local'
  console.log(`🚀 Iniciando bot | sesión: ${SESSION_ID} | commit: ${commit} | instancia: ${instancia}`)
  // Para comprobar en los logs de Render qué identidad quedó activa
  console.log(`🪪 Identidad: ${JSON.stringify(IDENTIDAD_BOT)} | ${modoChrome ? 'Ubuntu/Chrome (.vv puede no funcionar)' : 'Android (activa: .vv funciona)'}`)

  // 👇 Antes: useMultiFileAuthState('./session') — se perdía en cada
  // redeploy de Render porque el disco es efímero.
  // Ahora: la sesión se lee/escribe directamente en MongoDB, así que
  // sobrevive a reinicios y redeploys.
  // ⚡ SIN_SINCRONIZACION=si en Render => arranque instantáneo.
  // Al revincular, Baileys bufferiza todos los mensajes hasta recibir el
  // historial de chats o agotar 20 s. En grupos grandes eso es la demora
  // inicial. Con esto pasa a Online al instante y responde sin esperar.
  const SIN_SINC = process.env.SIN_SINCRONIZACION === 'si'
  const { state, saveCreds } = await useMongoAuthState(SESSION_ID, { sinSincronizacion: SIN_SINC })

  const { version } = await fetchLatestWaWebVersion()

  const groupCache = new NodeCache({ stdTTL: 5 * 60, useClones: false })

  recalcularIdentidad()

  const sock = makeWASocket({
    version,
    // Para diagnosticar el código de vinculación pon LOG_LEVEL=trace en Render
    // (muestra todo lo que se envía y recibe; quítalo después, llena los logs).
    logger: pino({ level: process.env.LOG_LEVEL || 'silent' }),
    auth: state,
    browser: IDENTIDAD_BOT,
    cachedGroupMetadata: async (jid) => groupCache.get(jid),
    // No pedir ni procesar el historial de chats: el bot no lo usa
    // (sus datos viven en MongoDB) y descargarlo en grupos grandes
    // congela la CPU del contenedor mientras llega chunk por chunk.
    shouldSyncHistoryMessage: () => false
  })

  sockActual = sock

  let avisoQRMostrado = false

  // Guarda las credenciales en orden. Así se puede esperar a que terminen de
  // escribirse en Mongo antes de reconectar.
  let guardado = Promise.resolve()
  sock.ev.on('creds.update', () => {
    guardado = guardado
      .then(() => saveCreds())
      .catch((err) => console.error('❌ No se pudo guardar la sesión en Mongo:', err?.message || err))
  })

  // Diagnóstico: WhatsApp pide una clave de acceso (passkey) para vincular.
  for (const tipo of ['passkey_prologue_request', 'crsc_continuation']) {
    sock.ws.on('CB:notification,type:' + tipo, () => {
      console.log('🔐 WhatsApp pide PASSKEY (' + tipo + '). Baileys todavía no puede completar este paso.')
    })
  }

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update

    // Siempre guardamos el QR para el panel /qr. El código de vinculación
    // se pide desde el mismo panel, sin consola.
    if (qr) {
      ultimoQR = qr
      if (!avisoQRMostrado) {
        avisoQRMostrado = true
        inicioCicloQR = Date.now()
        console.log('📲 Bot sin vincular. Abre (tu URL de Render)/qr para vincular con QR o con código.')
      }
      // El QR en ASCII llena los logs; solo si pones QR_EN_LOGS=si en Render
      if (process.env.QR_EN_LOGS === 'si') qrcode.generate(qr, { small: true })
    }

    if (connection === 'close') {
      botConectado = false
      ultimoQR = null

      if (cerrandoApp) return

      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut
      const motivo = lastDisconnect?.error?.message || lastDisconnect?.error
      console.log('❌ Conexión cerrada. Código:', statusCode, '| Motivo:', motivo)

      // 515: es NORMAL justo después de escanear. Se guarda la sesión y se
      // reconecta enseguida, sin contarlo como fallo.
      if (statusCode === DisconnectReason.restartRequired) {
        console.log('🔁 QR aceptado: reiniciando la conexión para terminar de vincular...')
        await guardado
        setTimeout(() => { if (!cerrandoApp) startBot() }, 500)
        return
      }

      // 🆕 Se acabaron los QR y nadie vinculó. Si antes pediste un código,
      // Baileys dejó guardado tu número en la sesión; al reconectar WhatsApp
      // respondería 401 y recién ahí borraría todo. Como el bot NO está
      // vinculado (creds.registered solo existe tras un emparejamiento real),
      // limpiamos aquí y reconectamos limpio. Un bot vinculado nunca muestra
      // QR, así que si estuviera vinculado esto sería falso y no se borra.
      if (/QR refs attempts ended/i.test(String(motivo)) && !sock?.authState?.creds?.registered) {
        await clearMongoAuthState(SESSION_ID)
      }

      // 440 = conflicto (otra instancia usando la misma sesión, típico en
      // un deploy). Esperamos con backoff y NO borramos nada de Mongo.
      // También entra aquí un 401 cuyo motivo es "conflict": es un choque
      // de conexiones disfrazado de logout (típico justo después de
      // vincular o durante un deploy). Borrar credenciales ahí destruía
      // una sesión perfectamente válida.
      if (statusCode === DisconnectReason.connectionReplaced ||
          (statusCode === DisconnectReason.loggedOut && /conflict/i.test(String(motivo)))) {
        conflictosSeguidos++
        const espera = Math.min(10000 * conflictosSeguidos, 60000)
        console.log(`⚠️ Conflicto de conexiones #${conflictosSeguidos} (deploy o doble conexión). Reintento en ${espera / 1000}s. La sesión NO se borra.`)
        setTimeout(() => { if (!cerrandoApp) startBot() }, espera)
        return
      }
      conflictosSeguidos = 0

      if (shouldReconnect) {
        intentosFallidosSeguidos++
        console.log(`Reconectando... (intento fallido ${intentosFallidosSeguidos}/${MAX_INTENTOS_ANTES_DE_RESET})`)

        if (intentosFallidosSeguidos >= MAX_INTENTOS_ANTES_DE_RESET) {
          // ⚠️ Antes esto borraba la sesión de Mongo. Era EL motivo por el
          // que el bot "se desvinculaba solo": una caída de red de ~2
          // minutos (o un reinicio de Render) sumaba 5 reintentos fallidos
          // y borraba credenciales perfectamente válidas. Ahora NUNCA se
          // borran credenciales por caídas transitorias: se reintenta para
          // siempre con espera máxima de 60 s. La sesión solo se pierde con
          // un logout REAL de WhatsApp (401 sin "conflict"), que de todos
          // modos exige volver a escanear el QR.
          console.log('⏳ Muchos intentos fallidos seguidos (red inestable o WhatsApp caído).')
          console.log('Se sigue reintentando cada 60 s. La sesión NO se borra.')
          intentosFallidosSeguidos = MAX_INTENTOS_ANTES_DE_RESET // se mantiene en el tope
        }

        // Espera creciente entre intentos: evita martillar a WhatsApp y
        // caer en el límite de ciclos de QR (rate-overlimit). Con el tope
        // de intentos alcanzado, la espera queda fija en 60 s.
        const esperaReintento = Math.min(3000 * intentosFallidosSeguidos, 60000)
        setTimeout(() => { if (!cerrandoApp) startBot() }, esperaReintento)
      } else if (statusCode === 401 && !llegoAConectarse && fallos401Seguidos === 0 && !modoChrome) {
        // Primer 401 sin que el bot haya llegado a conectarse nunca en esta
        // corrida: WhatsApp rechazó la vinculación con esta identidad. No
        // esperamos a que se repita: cambiamos YA a Ubuntu/Chrome (identidad
        // que WhatsApp sí acepta) y borramos las credenciales para que el QR
        // nuevo salga con la otra identidad. Aquí NO hay nada válido que
        // perder: el bot nunca llegó a conectarse.
        modoChrome = true
        fallos401Seguidos = 1
        console.log('──────────────────────────────────────────────────────')
        console.log('⚠️ WhatsApp rechazó la sesión con identidad Android (401).')
        console.log('🔄 Cambiando a identidad Ubuntu/Chrome y generando QR nuevo...')
        console.log('⚠️ OJO: con esta identidad el comando .vv (ver una vez) deja de funcionar.')
        console.log('──────────────────────────────────────────────────────')
        ultimoQR = null
        intentosFallidosSeguidos = 0
        await clearMongoAuthState(SESSION_ID)
        setTimeout(() => { if (!cerrandoApp) startBot() }, 10000)
      } else if (statusCode === 401 && llegoAConectarse && sock?.authState?.creds?.registered) {
        // 401 con el bot ya conectado antes y credenciales registradas =
        // logout REAL: alguien cerró la sesión desde el teléfono
        // (Dispositivos vinculados). Las credenciales ya no sirven para
        // nada, se borran y se pide QR nuevo. Único caso que desvincula.
        fallos401Seguidos++
        console.log('🔓 Logout real de WhatsApp (cerrado desde el teléfono). Borrando credenciales y generando QR nuevo...')
        ultimoQR = null
        intentosFallidosSeguidos = 0
        await clearMongoAuthState(SESSION_ID)
        const espera401 = modoChrome ? 10000 : 3000
        setTimeout(() => { if (!cerrandoApp) startBot() }, espera401)
      } else {
        // 401 en cualquier otra combinación (sin credenciales registradas
        // o sin haberse conectado): lo más probable es que las creds sean
        // provisionales/incompletas. NO se borra Mongo para no destruir una
        // sesión válida; se reintenta y se deja que WhatsApp decida.
        fallos401Seguidos++
        console.log('⚠️ 401 sin sesión confirmada. Reintentando SIN borrar la sesión guardada...')
        ultimoQR = null
        const espera401 = modoChrome ? 10000 : 3000
        setTimeout(() => { if (!cerrandoApp) startBot() }, espera401)
      }
    } else if (connection === 'open') {
      botConectado = true
      llegoAConectarse = true
      ultimoQR = null
      console.log(`✅ ${botConfig.botName} conectado correctamente | commit: ${commit} | instancia: ${instancia}`)
      intentosFallidosSeguidos = 0
      fallos401Seguidos = 0
      conflictosSeguidos = 0
    }
  })

  sock.ev.on('messages.upsert', async (m) => {
    // Guarda los "ver una sola vez" de TODOS los mensajes del lote
    // (notify y append), antes de cualquier filtro. Es para el comando .vv
    for (const x of m.messages || []) {
      // Si WhatsApp no entrega el contenido de un "ver una sola vez", el mensaje
      // llega SIN x.message. Este aviso te dice que el problema es de WhatsApp
      // (identidad del dispositivo) y no del código de vvCache.js.
      if (!x.message && (x.key?.isViewOnce || x.messageStubParameters?.[0] === 'Message absent from node')) {
        console.log('📭 Llegó un "ver una vez" VACÍO (WhatsApp no entregó el contenido a este dispositivo). id:', x.key?.id)
      }
      guardarViewOnce(sock, x).catch((err) => console.error('Error guardando view-once:', err.message))
    }

    if (m.type !== 'notify') return

    // ⚡ DESPACHO DE TODO EL LOTE (arreglo de lentitud / mensajes ignorados)
    // Antes solo se atendía m.messages[0]: si Baileys entregaba varios
    // mensajes juntos (típico al reconectar o en grupos activos), el resto
    // se perdía hasta el siguiente evento. Ahora se recorre el lote completo.
    for (const msg of m.messages || []) {
      if (!msg?.message) continue

      // Chats personales: WhatsApp envuelve mensajes (efímeros, ver-una-vez, etc.)
      // en un sobre interior. Sin desenvolver, el texto/comandos llegan "vacíos".
      const desnudo = normalizeMessageContent(msg.message)
      if (desnudo && desnudo !== msg.message) msg.message = desnudo

      // Si tocó un botón, lo convertimos en texto (ej. ".cmds") para que el handler lo trate como comando
      const idBoton = leerBoton(msg.message)
      if (idBoton) msg.message = { conversation: idBoton }

      try {
        if (msg.message.protocolMessage?.type === 0 /* REVOKE */) {
          // 🔥 ANTI-DELETE NO BLOQUEANTE (cuello de botella principal)
          // manejarMensajeEliminado descarga multimedia y envía avisos; si se
          // espera con await, cada borrado en un grupo grande frena el despacho
          // de comandos. Se dispara en segundo plano.
          // Sin tercer argumento: el aviso va al chat personal del bot.
          Promise.resolve(manejarMensajeEliminado(sock, msg)).catch((err) => console.error('Error antidelete:', err.message))
          continue
        }

        // Cachado del mensaje también en segundo plano (descarga medios)
        cachearMensaje(msg).catch((err) => console.error('Error cacheando mensaje:', err.message))

        // Handler en segundo plano: un comando lento (IA, audio, API externa)
        // ya no bloquea los mensajes siguientes del lote ni del listener.
        const lote = { ...m, messages: [msg] }
        setImmediate(() => {
          Promise.resolve(handler(sock, lote)).catch((err) => console.error('Error en handler:', err))
        })
      } catch (err) {
        console.error('Error en listener de mensajes:', err)
      }
    }
  })

  sock.ev.on('group-participants.update', async (update) => {
    try {
      await handleGroupParticipantsUpdate(sock, update)
    } catch (err) {
      console.error('Error en evento de bienvenida:', err)
    }
  })

  // Práctica psicométrica: el receptor de PDF se registra en cada socket nuevo;
  // el programador diario arranca una sola vez.
  initPractica(sock)
  if (!programadorIniciado) {
    programadorIniciado = true
    iniciarProgramador(socketVigente)
    iniciarProgramadorCultura(socketVigente)
  }
}
let programadorIniciado = false

// Siempre apunta al socket actual, aunque el bot se haya reconectado.
const socketVigente = new Proxy({}, {
  get: (_, prop) => {
    const valor = sockActual?.[prop]
    return typeof valor === 'function' ? valor.bind(sockActual) : valor
  }
})

// -----------------------------------------------------------------------
// PRÁCTICA PSICOMÉTRICA: recepción del PDF y arranque del programador.
// -----------------------------------------------------------------------
const practicaConSocket = (sock) => ({
  async recibirPDF(msg, from) {
    const doc = msg.message.documentMessage
    if (!/\.pdf$/i.test(doc.fileName || '')) return false

    fs.mkdirSync(CARPETA_PAGINAS, { recursive: true })
    const destino = path.join(CARPETA_PAGINAS, 'material.pdf')
    const buffer = await downloadContentFromMessage(doc, 'document')
    let chunks = []
    for await (const c of buffer) chunks.push(c)
    fs.writeFileSync(destino, Buffer.concat(chunks))

    await sock.sendMessage(from, { text: '📥 PDF recibido. Convirtiendo a imágenes... (esto toma un minuto, son muchas páginas)' })

    const { nuevas, total } = await convertirPDF(destino)
    const p = await Practica.findOne({ clave: 'global' })
    if (p) {
      p.totalPaginas = total
      await p.save()
    }

    await sock.sendMessage(from, {
      text: `✅ Listo: *${total}* páginas convertidas (${nuevas} nuevas).\n\nEscribe *${botConfig.prefix}practica* para empezar. Antes revisa la clave de respuestas con *${botConfig.prefix}practica clave*.`
    })
    return true
  }
})

async function initPractica(sock) {
  const api = practicaConSocket(sock)
  sock.ev.on('messages.upsert', async (m) => {
    try {
      const msg = m.messages?.[0]
      const doc = msg?.message?.documentMessage
      if (!doc) return
      const from = msg.key.remoteJid
      // Solo el dueño del bot o un admin puede subir el material (en cualquier chat)
      const num = String(msg.key.participantAlt || msg.key.participant || from).split('@')[0].split(':')[0]
      const esDelAdmin = botConfig.admins.some((a) => String(a).split('@')[0] === num)
      if (!esDelAdmin && num !== botConfig.ownerNumber) return
      await api.recibirPDF(msg, from)
    } catch (err) {
      console.error('[practica] error recibiendo PDF:', err.message)
    }
  })
}

startBot()
setTimeout(() => {
  restoreAllSessions(listRegisteredSessions)
}, 5000)
