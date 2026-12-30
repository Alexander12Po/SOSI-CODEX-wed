// Prueba del ciclo de vinculación por código SIN WhatsApp real.
// Simula: pedido de código -> requestPairingCode deja creds.me provisional ->
// cierre (408 / 401 con me provisional / 515) -> decisión -> reconexión ->
// pair-success (creds.registered=true, creds.account) -> 515 -> open.
import { decidirCierre, credencialesVinculadas } from './sessionManager.js'
import { DisconnectReason } from '@whiskeysockets/baileys'

let fallos = 0
function check(nombre, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${nombre}${extra ? ' — ' + extra : ''}`)
  if (!cond) fallos++
}

// ---------------------------------------------------------------------
// 1. Credenciales provisionales de requestPairingCode NO cuentan como vinculadas
// ---------------------------------------------------------------------
const entryFalsa = { abrioAlgunaVez: false }
const credsProvisionales = { me: { id: '51987654321@s.whatsapp.net', name: '~' }, registered: false }
check('creds.me provisional NO es sesión vinculada',
  credencialesVinculadas(entryFalsa, credsProvisionales) === false)

const credsPairSuccess = { me: { id: '51987654321@s.whatsapp.net', name: 'Ana' }, registered: true, account: { deviceSignature: new Uint8Array(64) } }
check('creds.registered + creds.account SÍ son sesión vinculada',
  credencialesVinculadas(entryFalsa, credsPairSuccess) === true)
check('abrioAlgunaVez cuenta como vinculada',
  credencialesVinculadas({ abrioAlgunaVez: true }, {}) === true)

// ---------------------------------------------------------------------
// 2. Cierre ANTES de escribir el código (408 QR refs / red) con me provisional:
//    NO debe borrar la sesión, debe limpiar y reconectar.
// ---------------------------------------------------------------------
let d = decidirCierre({
  statusCode: DisconnectReason.loggedOut, // 401
  motivo: 'Stream Errored (conflict)',
  vinculada: credencialesVinculadas(entryFalsa, credsProvisionales),
  reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('401 con creds provisionales (login falso) NO borra la sesión', d.accion === 'reconectar' && d.limpiar === true)
check('401 con creds provisionales arranca ciclo 1', d.ciclosQR === 1, `ciclosQR=${d.ciclosQR}`)

d = decidirCierre({
  statusCode: DisconnectReason.timedOut, // 408
  motivo: 'QR refs attempts ended',
  vinculada: false, reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('408 QR refs con sesión no vinculada limpia y reconecta', d.accion === 'reconectar' && d.limpiar === true)

// ---------------------------------------------------------------------
// 3. Agotamiento de ciclos: después de MAX ciclos, rendirse y borrar.
// ---------------------------------------------------------------------
d = decidirCierre({
  statusCode: DisconnectReason.timedOut,
  motivo: 'QR refs attempts ended',
  vinculada: false, reemplazos: 0, ciclosQR: 5, intentos: 0
})
check('tras 5 ciclos sin vincular se rinde y borra', d.accion === 'terminar' && d.borrar === true)

// ---------------------------------------------------------------------
// 4. 401 real (ya vinculada, sin "conflict") SÍ borra.
// ---------------------------------------------------------------------
d = decidirCierre({
  statusCode: DisconnectReason.loggedOut,
  motivo: 'Stream Errored (unknown)',
  vinculada: true, reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('401 real con sesión vinculada borra la sesión', d.accion === 'terminar' && d.borrar === true)

// ---------------------------------------------------------------------
// 5. 401 "conflict" ya vinculada: choque de conexiones, NO borrar.
// ---------------------------------------------------------------------
d = decidirCierre({
  statusCode: DisconnectReason.loggedOut,
  motivo: 'Stream Errored (conflict)',
  vinculada: true, reemplazos: 2, ciclosQR: 0, intentos: 0
})
check('401 conflict vinculada: reconectar sin borrar', d.accion === 'reconectar' && d.limpiar === undefined && d.reemplazos === 3)

// ---------------------------------------------------------------------
// 6. 515 (restartRequired) tras escribir el código: reconectar a los 2 s.
// ---------------------------------------------------------------------
d = decidirCierre({
  statusCode: DisconnectReason.restartRequired,
  motivo: 'Restart Required',
  vinculada: true, reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('515 reconecta en 2 s sin borrar', d.accion === 'reconectar' && d.ms === 2000 && !d.limpiar)

// ---------------------------------------------------------------------
// 7. 440 y caídas de red.
// ---------------------------------------------------------------------
d = decidirCierre({
  statusCode: DisconnectReason.connectionReplaced,
  motivo: 'Stream Errored (replaced)',
  vinculada: true, reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('440 reconecta con espera creciente', d.accion === 'reconectar' && d.ms === 15000)

d = decidirCierre({
  statusCode: 428, motivo: 'Connection Closed',
  vinculada: true, reemplazos: 0, ciclosQR: 0, intentos: 0
})
check('428 reintento con backoff', d.accion === 'reconectar' && d.ms === 2000 && d.intentos === 1)

// ---------------------------------------------------------------------
// 8. Verificación directa del código fuente de Baileys instalado (7.2.4).
// ---------------------------------------------------------------------
import fs from 'fs'
const src = fs.readFileSync('./node_modules/@whiskeysockets/baileys/lib/Socket/socket.js', 'utf8')
check('Baileys: requestPairingCode escribe creds.me provisional',
  /authState\.creds\.me = me/.test(src) && /name: '~'/.test(src))
check('Baileys: handshake hace REGISTRO mientras el pairing esté pendiente',
  /const pendingPairing = creds\.pairingCode && !creds\.account && !creds\.signalIdentities\?\.length/.test(src) &&
  /if \(!creds\.me \|\| pendingPairing\) \{\s*node = generateRegistrationNode/.test(src))
check('Baileys 7.2.4: requestPairingCode espera confirmación del servidor (companion_hello)',
  /await sendCompanionHello\(me\.id, pairingCode\)/.test(src))
check('Baileys 7.2.4: si el servidor rechaza, revierte creds.me y lanza error',
  /authState\.creds\.me = previous\.me/.test(src))
const recv = fs.readFileSync('./node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js', 'utf8')
check('Baileys: creds.registered solo se pone true en pair-success',
  recv.includes('authState.creds.registered = true;') &&
  recv.split('authState.creds.registered = true;').length === 2)

console.log(fallos === 0 ? '\nTODAS LAS PRUEBAS PASARON' : `\n${fallos} PRUEBAS FALLARON`)
process.exit(fallos === 0 ? 0 : 1)
