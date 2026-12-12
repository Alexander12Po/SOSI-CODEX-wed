// botones.js: botones y menú de lista para Baileys oficial (sin fork)
// Va en la raíz del proyecto, junto a zen.js
import { generateWAMessageFromContent, proto, normalizeMessageContent } from '@whiskeysockets/baileys'

// Botón de respuesta rápida: al tocarlo, el bot recibe el id como si fuera un comando
export const rapido = (texto, id) => ({
  name: 'quick_reply',
  buttonParamsJson: JSON.stringify({ display_text: texto, id })
})

// Botón que abre un enlace
export const enlace = (texto, url) => ({
  name: 'cta_url',
  buttonParamsJson: JSON.stringify({ display_text: texto, url, merchant_url: url })
})

// Botón que copia un texto
export const copiar = (texto, codigo) => ({
  name: 'cta_copy',
  buttonParamsJson: JSON.stringify({ display_text: texto, copy_code: codigo })
})

// Menú desplegable (las "tres rayitas")
// secciones = [{ title: 'GENERAL', rows: [{ title, description, id }] }]
export const lista = (titulo, secciones) => ({
  name: 'single_select',
  buttonParamsJson: JSON.stringify({ title: titulo, sections: secciones })
})

// Deja solo el mensaje citado "plano" que Baileys sabe procesar.
// Si viene undefined o con un tipo raro (buttonsMessage, viewOnce...), se descarta
// para no romper generateWAMessageFromContent (que lanza TypeError con msgType undefined).
function citaSegura(quoted) {
  if (!quoted?.message || !quoted?.key) return undefined
  const m = normalizeMessageContent(quoted.message)
  const tipo = m ? Object.keys(m)[0] : null
  const simples = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage']
  return tipo && simples.includes(tipo) ? { ...quoted, message: m } : undefined
}

export async function enviarBotones(sock, jid, { texto, pie = '', botones }, quoted) {
  const IM = proto.Message.InteractiveMessage

  const msg = generateWAMessageFromContent(jid, {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: IM.create({
          body: IM.Body.create({ text: texto }),
          footer: IM.Footer.create({ text: pie }),
          nativeFlowMessage: IM.NativeFlowMessage.create({ buttons: botones })
        })
      }
    }
  }, { quoted: citaSegura(quoted), userJid: sock.user.id })

  // Nodos extra que WhatsApp exige para mostrar los botones
  const nodos = [{
    tag: 'biz', attrs: {},
    content: [{
      tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
      content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
    }]
  }]
  if (!jid.endsWith('@g.us')) nodos.push({ tag: 'bot', attrs: { biz_bot: '1' } })

  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: nodos })
}

// Lee el botón que tocó el usuario y devuelve su id (o null)
// Cubre los formatos reales de paramsJson según el tipo de botón:
//   quick_reply    -> { id }
//   single_select  -> { single_select_reply: { id } }
//   cta_url        -> { url_button_reply: { id } }
export function leerBoton(message) {
  const m = normalizeMessageContent(message)
  const r = m?.interactiveResponseMessage
  const json = r?.nativeFlowResponseMessage?.paramsJson || r?.paramsJson
  if (!json) return null
  try {
    const p = JSON.parse(json)
    return p.id || p.single_select_reply?.id || p.url_button_reply?.id || null
  } catch { return null }
}
