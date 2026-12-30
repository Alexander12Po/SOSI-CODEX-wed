// Prueba offline del sistema de botones de SOSI CODEX
// Simula un socket de Baileys y verifica:
//  - .menu y .cmds envían UN solo mensaje con imagen arriba + botones debajo
//  - callback_data (ids) únicos y que apuntan a comandos registrados
//  - leerBoton convierte la pulsación en el comando correcto
import { EventEmitter } from 'events'
import Module from 'module'

// Stub de mongoose para no requerir DB
const origRequire = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'mongoose') {
    return {
      default: {
        connect: async () => ({}),
        model: () => ({ findOne: async () => null }),
        Schema: function () {},
        models: {}
      },
      connect: async () => ({}),
      model: () => ({ findOne: async () => null }),
      Schema: function () {},
      models: {}
    }
  }
  return origRequire.apply(this, arguments)
}

const B = await import('@whiskeysockets/baileys')
const { normalizeMessageContent, proto } = B

let relayed = []
const sock = {
  user: { id: '51924894999@s.whatsapp.net' },
  waUploadToServer: async ({ media }) => ({ mediaKey: 'KEY_' + media.length.toString(36) }),
  relayMessage: async (jid, message, opts) => {
    relayed.push({ jid, message, opts })
  },
  sendMessage: async (jid, content) => { relayed.push({ jid, content, sendMessage: true }) }
}

// --- Importar módulos bajo prueba ---
const botones = await import('../botones.js')
const menuPlugin = (await import('../plugins/menu.js')).default
const cmdsPlugin = (await import('../plugins/cmds.js')).default

// Usuario simulado registrado
const sender = '51999888777@s.whatsapp.net'
const User = (await import('../models/User.js')).default
User.findOne = async () => ({ nombre: 'Alex PRUEBA', creditos: 42 })

const msg = { key: { remoteJid: sender, id: 'MSG1', fromMe: false }, message: { conversation: '.menu' }, pushName: 'Alex' }
const from = sender

// ============ PRUEBA 1: .menu ============
relayed = []
await menuPlugin.exec({ sock, from, msg, sender, args: [] })
console.log('MENÚ: mensajes enviados =', relayed.length)
if (relayed.length !== 1) throw new Error('.menu debe enviar UN solo mensaje')
const imenu = relayed[0].message.viewOnceMessage.message.interactiveMessage
console.log('  header title:', imenu.header.title)
console.log('  body:', JSON.stringify(imenu.body.text))
console.log('  hero image asset:', imenu.header.imageMessage?.file?.asset_url || '(sin imagen)')
if (!imenu.header.imageMessage) throw new Error('.menu sin imagen hero')
const idsMenu = imenu.nativeFlowMessage.buttons.map(b => {
  const p = JSON.parse(b.buttonParamsJson)
  return b.name === 'single_select' ? p.sections.flatMap(s => s.rows.map(r => r.id)) : [p.id]
}).flat().filter(Boolean)
console.log('  ids de botones/lista:', idsMenu.join(', '))
const setMenu = new Set(idsMenu)
if (setMenu.size !== idsMenu.length) throw new Error('callback_data duplicado en .menu')

// ============ PRUEBA 2: .cmds ============
relayed = []
await cmdsPlugin.exec({ sock, from, msg: { ...msg, message: { conversation: '.cmds' } }, sender, args: [] })
console.log('CMDS: mensajes enviados =', relayed.length)
if (relayed.length !== 1) throw new Error('.cmds debe enviar UN solo mensaje')
const icmds = relayed[0].message.viewOnceMessage.message.interactiveMessage
console.log('  header title:', icmds.header.title)
console.log('  body:', JSON.stringify(icmds.body.text))
console.log('  hero image asset:', icmds.header.imageMessage?.file?.asset_url || '(sin imagen)')
if (!icmds.header.imageMessage) throw new Error('.cmds sin imagen hero')
const idsCmds = icmds.nativeFlowMessage.buttons.map(b => {
  const p = JSON.parse(b.buttonParamsJson)
  return b.name === 'single_select' ? p.sections.flatMap(s => s.rows.map(r => r.id)) : [p.id]
}).flat().filter(Boolean)
console.log('  ids de categorías:', idsCmds.join(', '))
const setCmds = new Set(idsCmds)
if (setCmds.size !== idsCmds.length) throw new Error('callback_data duplicado en .cmds')

// ============ PRUEBA 3: cada id corresponde a un plugin real ============
const handlerMod = await import('../handler.js')
for (const id of [...setMenu, ...setCmds]) {
  const cmd = id.replace(/^[./]/, '').split(' ')[0].toLowerCase()
  if (!handlerMod.plugins.has(cmd)) throw new Error(`Botón apunta a comando inexistente: ${id}`)
}
console.log('OK: todos los ids de botones corresponden a comandos registrados')

// ============ PRUEBA 4: leerBoton (flujo de pulsación) ============
const makePress = (id) => ({
  interactiveResponseMessage: {
    body: { text: '' },
    nativeFlowResponseMessage: { paramsJson: JSON.stringify({ single_select_reply: { id } }), version: 1 }
  }
})
const makePressQR = (id) => ({
  viewOnceMessage: { message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id }) } } } }
})
const casos = [
  ['🔎 Consultas', '.cmds'],
  ['👤 Mi perfil', '.credito'],
  ['💎 Comprar créditos', '.comprar'],
  ['📝 Registrarse', '.registrar']
]
for (const [, esperado] of casos) {
  const leido = botones.leerBoton(makePressQR(esperado))
  if (leido !== esperado) throw new Error(`leerBoton quick_reply falló: ${esperado} -> ${leido}`)
}
const leidoLista = botones.leerBoton(makePress('.dni'))
if (leidoLista !== '.dni') throw new Error('leerBoton single_select falló')
console.log('OK: leerBoton extrae el comando correcto de quick_reply y single_select')

// ============ PRUEBA 5: flujo zen.js -> handler (pulsación ejecuta plugin) ============
let ejecutado = null
const pluginDni = handlerMod.plugins.get('dni')
const execOriginal = pluginDni.exec
pluginDni.exec = async (ctx) => { ejecutado = ctx.args; return execOriginal.call(pluginDni, { ...ctx, sock: { ...sock, sendMessage: async () => ({}) } }) }
const pressedMsg = { key: { remoteJid: from, id: 'MSG2', fromMe: false }, message: makePressQR('.dni') }
const idBoton = botones.leerBoton(pressedMsg.message)
pressedMsg.message = { conversation: idBoton } // réplica exacta de la línea de zen.js
await handlerMod.handler(sock, { messages: [pressedMsg], type: 'notify' })
console.log('OK: pulsación .dni llegó al handler. args =', JSON.stringify(ejecutado))
if (!ejecutado) throw new Error('El botón no ejecutó el plugin')

// ============ PRUEBA 6: fallback sin imagen (upload falla) ============
const sockFail = { ...sock, waUploadToServer: async () => { throw new Error('upload caído') } }
relayed = []
await menuPlugin.exec({ sock: sockFail, from, msg, sender, args: [] })
const imenu2 = relayed[0]?.message?.viewOnceMessage?.message?.interactiveMessage
if (!relayed.length || !imenu2?.nativeFlowMessage?.buttons?.length) throw new Error('Fallback sin imagen falló: los botones deben enviarse igualmente')
console.log('OK: si la imagen falla, se envían los botones igual (fallback). total mensajes =', relayed.length)

console.log('\n✅ TODAS LAS PRUEBAS PASARON')
