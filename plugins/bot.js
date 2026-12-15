import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getActiveSessionIds, getOrCreateSession, pedirCodigoSubBot } from '../sessionManager.js'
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
    const sessionId = sender.split('@')[0]
    const modo = (args[0] || '').toLowerCase()
    const activeIds = getActiveSessionIds()

    if (activeIds.includes(sessionId)) {
      return sock.sendMessage(from, { text: '✅ Ya tienes una sesión conectada como bot.' }, { quoted: msg })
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
      await sock.sendMessage(from, { text: '✅ ¡Tu bot quedó conectado correctamente! Ya puedes usarlo desde tu propio número.' })
    }

    const menuBot = async (aviso = '') => {
      const conImagen = await enviarImagenConBotones(sock, from, {
        titulo: '🤖 CONECTAR TU BOT',
        cuerpo: `${aviso ? `⚠️ ${aviso}\n\n` : ''}Vincula tu número como bot con una de estas opciones:\n\n📷 *Con QR* — escanea el código desde WhatsApp.\n🔢 *Con código* — recibe un código de 8 dígitos para escribirlo en tu teléfono.`,
        pie: 'SOSI CODEX • Vinculación de bots',
        botones: [
          rapido('📷 Conectar con QR', '.bot qr'),
          rapido('🔢 Conectar con código', '.bot codigo'),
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
            rapido('🔢 Conectar con código', '.bot codigo')
          ]
        }, msg)
      }
    }

    if (!modo || !['qr', 'codigo', 'código'].includes(modo)) {
      return menuBot(modo ? 'Opción no reconocida.' : '')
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

    // Modo código de vinculación (8 caracteres)
    await sock.sendMessage(from, { text: '⏳ Generando tu código de vinculación, espera unos segundos...' }, { quoted: msg })

    await getOrCreateSession(sessionId, { onOpen })
    const r = await pedirCodigoSubBot(sessionId, { forzar: true })
    if (!r.ok) {
      return sock.sendMessage(from, {
        text: `❌ ${r.error || 'No se pudo generar el código. Intenta otra vez o usa *.bot qr*.'}`
      }, { quoted: msg })
    }

    await enviarBotones(sock, from, {
      texto: `🔢 *Tu código de vinculación*\n\n*${r.codigo}*\n\nEscríbelo en: *WhatsApp > Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono*. Dura unos 2 minutos.`,
      pie: 'SOSI CODEX • Vinculación de bots',
      botones: [
        copiar('📋 Copiar código', r.codigo.replace(/-/g, '')),
        rapido('📷 Prefiero usar QR', '.bot qr')
      ]
    }, msg)
  }
}
