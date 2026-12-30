<<<<<<< HEAD
// botones.js: botones y menú de lista para Baileys oficial (sin fork)
// Va en la raíz del proyecto, junto a zen.js
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { generateWAMessageFromContent, proto, normalizeMessageContent } from '@whiskeysockets/baileys'

const __dirnameBot = path.dirname(fileURLToPath(import.meta.url))

// Resuelve la ruta de una imagen local (relativa al proyecto) o URL
export function resolverImagen(imagen) {
  if (!imagen) return null
  if (/^https?:\/\//i.test(imagen)) return imagen
  const p = path.isAbsolute(imagen) ? imagen : path.join(__dirnameBot, imagen)
  return fs.existsSync(p) ? p : null
}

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

// Envía foto + botones interactivos en UN SOLO mensaje (interactiveMessage con header image).
// Si la imagen falla o no existe, manda el mensaje de botones sin foto (no revienta).
export async function enviarImagenBotones(sock, jid, { imagen, caption = '', pie = '', botones }, quoted) {
  let imgBuffer = null
  if (imagen) {
    try {
      if (/^https?:\/\//i.test(imagen)) {
        const res = await fetch(imagen)
        if (res.ok) imgBuffer = Buffer.from(await res.arrayBuffer())
      } else if (fs.existsSync(imagen)) {
        imgBuffer = fs.readFileSync(imagen)
      }
    } catch { imgBuffer = null }
  }

  const IM = proto.Message.InteractiveMessage
  const interactive = IM.create({
    header: imgBuffer ? IM.Header.create({
      hasMediaAttachment: true,
      imageMessage: await sock.prepareMessageMedia(imgBuffer, 'imageMessage')
    }) : undefined,
    body: caption ? IM.Body.create({ text: caption }) : undefined,
    footer: IM.Footer.create({ text: pie || 'SOSI CODEX' }),
    contextInfo: { externalAdReply: { title: 'SOSI CODEX', body: 'Consultas Peru', mediaType: 1, renderLargerThumbnail: true } },
    nativeFlowMessage: IM.NativeFlowMessage.create({ buttons: botones })
  })

  const msg = generateWAMessageFromContent(jid, {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: interactive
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
=======
// botones.js: pasarela al núcleo compartido (botones-core.js).
export * from './botones-core.js'
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb
