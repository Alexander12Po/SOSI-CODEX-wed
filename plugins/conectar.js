import { getOrCreateSession, getActiveSessionIds } from '../sessionManager.js'
import { registerSession } from '../mongoAuthState.js'

const MAX_SESSIONS = 3

export default {
  command: ['conectar', 'vincular'],
  cost: 0,
  exec: async ({ sock, msg, from, sender }) => {
    const sessionId = sender.split('@')[0]
    const activeIds = getActiveSessionIds()

    if (activeIds.includes(sessionId)) {
      await sock.sendMessage(from, { text: '✅ Ya tienes una sesión conectada.' }, { quoted: msg })
      return
    }

    if (activeIds.length >= MAX_SESSIONS) {
      await sock.sendMessage(from, {
        text: `⚠️ Ya se alcanzó el límite de ${MAX_SESSIONS} sesiones conectadas al mismo tiempo. Pídele a alguien que se desconecte primero.`
      }, { quoted: msg })
      return
    }

    await sock.sendMessage(from, { text: '⏳ Generando tu código QR, espera un momento...' }, { quoted: msg })

    // FIX QR EXPIRADO: el QR de WhatsApp se renueva cada ~20-60 segundos.
    // Antes solo se enviaba el primero y los siguientes se ignoraban, así
    // que casi siempre escaneabas uno ya vencido y la vinculación fallaba.
    // Ahora cada QR nuevo se envía y el anterior se borra del chat.
    let ultimoMensajeQR = null

    const enviarQR = async (dataUrl) => {
      const base64Data = dataUrl.replace(/^data:image\/png;base64,/, '')
      const buffer = Buffer.from(base64Data, 'base64')
      if (ultimoMensajeQR) {
        await sock.sendMessage(from, { delete: ultimoMensajeQR }).catch(() => {})
        ultimoMensajeQR = null
      }
      const enviado = await sock.sendMessage(from, {
        image: buffer,
        caption: '📲 Escanea este código con WhatsApp > Dispositivos vinculados.\n\n🔄 Si el QR vence, se renueva solo: espera la nueva imagen y escanea la última.'
      }, { quoted: msg })
      ultimoMensajeQR = enviado?.key || null
    }

    await getOrCreateSession(sessionId, {
      onQR: (dataUrl) => { enviarQR(dataUrl).catch((err) => console.error('Error enviando QR:', err.message)) },
      onOpen: async () => {
        // Solo se registra como sesión "persistente" una vez que
        // realmente se conectó — así restoreAllSessions nunca vuelve a
        // intentar revivir intentos fallidos o QRs no escaneados.
        await registerSession(sessionId)
        if (ultimoMensajeQR) {
          await sock.sendMessage(from, { delete: ultimoMensajeQR }).catch(() => {})
          ultimoMensajeQR = null
        }
        await sock.sendMessage(from, { text: '✅ ¡Tu sesión quedó conectada correctamente! Ya puedes usar el bot desde tu propio número.' })
      }
    })
  }
}
