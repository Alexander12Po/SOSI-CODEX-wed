import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getActiveSessionIds, pedirCodigoSubBot, getEstadoSesion } from '../sessionManager.js'
import { registerSession } from '../mongoAuthState.js'
import { MAX_SESSIONS } from './conectar.js'
import { enviarImagenConBotones, enviarBotones, rapido, copiar, enlace } from '../botones.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function bannerBot() {
  try {
    const p = path.resolve(__dirname, '..', 'media', 'menu.png')
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['bot'],
  description: 'Conecta tu número como bot: elige QR o código de vinculación',
  exec: async ({ sock, from, msg, sender, args }) => {
    const modo = (args[0] || '').toLowerCase()

    const menuBot = async (aviso = '') => {
      const conImagen = await enviarImagenConBotones(sock, from, {
        titulo: '🤖 CONECTAR TU BOT',
        cuerpo: `${aviso ? `⚠️ ${aviso}\n\n` : ''}Vincula tu número como bot con una de estas opciones:\n\n📷 *Con QR* — escanea el código desde WhatsApp.\n🔢 *Con código* — escribe *.bot codigo* seguido de tu número de WhatsApp (ej: *.bot codigo 51987654321*) y te daremos un código de 8 dígitos.`,
        pie: 'SOSI CODEX • Vinculación de bots',
        botones: [
          rapido('📷 Conectar con QR', '.bot qr'),
          copiar('📋 Copiar ejemplo', '.bot codigo 51987654321'),
          enlace('📖 Guía de WhatsApp', 'https://faq.whatsapp.com/660794416569512')
        ],
        imagenBuffer: bannerBot()
      }).catch(() => false)

      if (!conImagen) {
        await enviarBotones(sock, from, {
          texto: '🤖 *Conectar tu bot*\n\nElige cómo quieres vincular tu número:',
          pie: 'SOSI CODEX • Vinculación de bots',
          botones: [
            rapido('📷 Conectar con QR', '.bot qr'),
            copiar('📋 Copiar ejemplo', '.bot codigo 51987654321')
          ]
        }, msg)
      }
    }

    if (!modo || !['qr', 'codigo', 'código'].includes(modo)) {
      return menuBot(modo ? 'Opción no reconocida.' : '')
    }

    // El número a vincular: para el código se escribe junto al comando
    // (.bot codigo 51987654321); si no viene, se asume el número de quien
    // escribió el comando.
    let numero = (args[1] || '').replace(/\D/g, '')
    if (!numero) numero = sender.split('@')[0]
    if (numero.length < 8 || numero.length > 15) {
      return sock.sendMessage(from, {
        text: '❌ *Número inválido.* Escríbelo con código de país y sin espacios, por ejemplo: *.bot codigo 51987654321*'
      }, { quoted: msg })
    }

    const sessionId = numero
    const activeIds = getActiveSessionIds()

    if (activeIds.includes(sessionId)) {
      return sock.sendMessage(from, { text: `✅ El número *${numero}* ya tiene una sesión conectada como bot.` }, { quoted: msg })
    }
    if (activeIds.length >= MAX_SESSIONS) {
      return sock.sendMessage(from, {
        text: `⚠️ Ya se alcanzó el límite de ${MAX_SESSIONS} bots conectados al mismo tiempo. Pídele a alguien que se desconecte primero.`
      }, { quoted: msg })
    }

    const onOpen = async () => {
      // Solo se registra como sesión persistente cuando la conexión es real,
      // igual que en .conectar (evita revivir QRs no escaneados al reiniciar).
      await registerSession(sessionId)
      await sock.sendMessage(from, { text: `✅ ¡El bot de *${numero}* quedó conectado correctamente! Ya puedes usarlo desde ese número.` })
    }

    if (modo === 'qr') {
      await sock.sendMessage(from, { text: '⏳ Generando tu código QR, espera un momento...' }, { quoted: msg })

      let qrEnviado = false
      await getOrCreateSession(sessionId, {
        onQR: async (dataUrl) => {
          if (qrEnviado) return
          qrEnviado = true
          const buffer = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
          await sock.sendMessage(from, {
            image: buffer,
            caption: '📲 Escanea este código con *WhatsApp > Dispositivos vinculados*. Expira en unos 20 segundos; si no alcanzas, usa *.bot* de nuevo o pide el código.'
          }, { quoted: msg })
        },
        onOpen
      })
      return
    }

    // Modo código de vinculación (8 caracteres).
    // FIX: NO llamar a getOrCreateSession() antes de pedir el código. Antes
    // eso abría un socket y enseguida pedirCodigoSubBot() lo reemplazaba con
    // otro arranque limpio (dos sockets y dos borrados de auth en ~1 s para
    // el mismo número), y el código quedaba sin dueño. Ahora pedirCodigoSubBot
    // hace el único arranque limpio y devolvemos el callback onOpen para que
    // se avise al chat cuando la sesión abra de verdad.
    await sock.sendMessage(from, { text: `⏳ Generando el código de vinculación para *${numero}*, espera unos segundos...` }, { quoted: msg })

    const st = getEstadoSesion(sessionId)
    if (st.estado === 'caido' || st.estado === 'desconocida') {
      // Reutilizamos la entrada y dejamos listo el onOpen de esta vinculación.
      const entryCb = { onOpen }
      // getOrCreateSession arranca la sesión si no existe; con onOpen ya
      // registrado, el aviso de "conectado" llegará al chat correcto.
      const { getOrCreateSession } = await import('../sessionManager.js')
      // Solo registra el callback si la sesión aún no está abierta.
      if (!getActiveSessionIds().includes(sessionId)) {
        getOrCreateSession(sessionId, entryCb).catch(() => {})
      }
    }

    const r = await pedirCodigoSubBot(sessionId, { forzar: true })
    if (!r.ok) {
      return sock.sendMessage(from, {
        text: `❌ ${r.error || 'No se pudo generar el código. Intenta otra vez o usa *.bot qr*.'}`
      }, { quoted: msg })
    }

    await enviarBotones(sock, from, {
      texto: `🔢 *Código de vinculación para ${numero}*\n\n*${r.codigo}*\n\nEn ese teléfono abre: *WhatsApp > Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono* y escribe el código. Dura unos 2 minutos.`,
      pie: 'SOSI CODEX • Vinculación de bots',
      botones: [
        copiar('📋 Copiar código', r.codigo.replace(/-/g, '')),
        rapido('📷 Prefiero usar QR', `.bot qr ${numero}`)
      ]
    }, msg)
  }
}
