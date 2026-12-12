// botones.cjs: botones y menú de lista para Baileys oficial (sin fork)
// En zen.js:  const { enviarBotones, leerBoton, rapido, enlace, copiar, lista } = require('./botones.cjs')
// Si zen.js usa import:  import botones from './botones.cjs'

// Botón de respuesta rápida: al tocarlo, el bot recibe el id como si fuera un comando
const rapido = (texto, id) => ({
  name: 'quick_reply',
  buttonParamsJson: JSON.stringify({ display_text: texto, id })
})

// Botón que abre un enlace
const enlace = (texto, url) => ({
  name: 'cta_url',
  buttonParamsJson: JSON.stringify({ display_text: texto, url, merchant_url: url })
})

// Botón que copia un texto
const copiar = (texto, codigo) => ({
  name: 'cta_copy',
  buttonParamsJson: JSON.stringify({ display_text: texto, copy_code: codigo })
})

// Menú desplegable (las "tres rayitas"). filas = [{ title, description, id }]
const lista = (titulo, filas, seccion = 'Comandos') => ({
  name: 'single_select',
  buttonParamsJson: JSON.stringify({ title: titulo, sections: [{ title: seccion, rows: filas }] })
})

async function enviarBotones(sock, jid, { texto, pie = '', botones }, quoted) {
  const { generateWAMessageFromContent, normalizeMessageContent, proto } = await import('@whiskeysockets/baileys')
  const IM = proto.Message.InteractiveMessage

  // Deja solo el mensaje citado "plano" que Baileys sabe procesar; si viene
  // undefined o con un tipo raro, se descarta para no romper generateWAMessageFromContent.
  function citaSegura(q) {
    if (!q?.message || !q?.key) return undefined
    const m = normalizeMessageContent(q.message)
    const tipo = m ? Object.keys(m)[0] : null
    const simples = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage']
    return tipo && simples.includes(tipo) ? { ...q, message: m } : undefined
  }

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
// Cubre quick_reply ({id}), single_select ({single_select_reply:{id}}) y cta_url ({url_button_reply:{id}})
function leerBoton(message) {
  const r = message?.viewOnceMessage?.message?.interactiveResponseMessage ||
           message?.interactiveResponseMessage
  const json = r?.nativeFlowResponseMessage?.paramsJson || r?.paramsJson
  if (!json) return null
  try {
    const p = JSON.parse(json)
    return p.id || p.single_select_reply?.id || p.url_button_reply?.id || null
  } catch { return null }
}

// Envía foto + botones interactivos en UN SOLO mensaje (interactiveMessage con header image)
async function enviarImagenBotones(sock, jid, { imagen, caption = '', pie = '', botones }, quoted) {
  const fs = require('fs')
  const path = require('path')
  const { generateWAMessageFromContent, normalizeMessageContent, proto } = await import('@whiskeysockets/baileys')
  const IM = proto.Message.InteractiveMessage

  let imgBuffer = null
  if (imagen) {
    try {
      if (/^https?:\/\//i.test(imagen)) {
        const res = await fetch(imagen)
        if (res.ok) imgBuffer = Buffer.from(await res.arrayBuffer())
      } else {
        const p = path.isAbsolute(imagen) ? imagen : path.join(__dirname, imagen)
        if (fs.existsSync(p)) imgBuffer = fs.readFileSync(p)
      }
    } catch { imgBuffer = null }
  }

  function citaSegura(q) {
    if (!q?.message || !q?.key) return undefined
    const m = normalizeMessageContent(q.message)
    const tipo = m ? Object.keys(m)[0] : null
    const simples = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage']
    return tipo && simples.includes(tipo) ? { ...q, message: m } : undefined
  }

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

module.exports = { enviarBotones, enviarImagenBotones, leerBoton, rapido, enlace, copiar, lista }
