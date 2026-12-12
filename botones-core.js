// botones-core.js
// Núcleo del sistema de botones interactivos de SOSI CODEX (compartido por .js y .cjs)
// Baileys oficial (@whiskeysockets/baileys 7.x, sin fork).
//
// Realidad de la API: WhatsApp NO permite combinar imagen + botones nativos en un
// mismo payload. Lo que sí permite es un mensaje interactivo (native flow) cuyo
// "hero image" aparece arriba y los botones justo debajo, en UN SOLO MENSAJE.
// Ese es el formato que implementa enviarImagenConBotones().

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

// Imagen "hero" del mensaje interactivo (arriba de los botones)
const imagenHero = (assetId) => ({
  type: 'hero',
  file: { asset_url: assetId },
  id: 'hero_sosi'
})

// Deja solo el mensaje citado "plano" que Baileys sabe procesar.
// Si viene undefined o con un tipo raro (buttonsMessage, viewOnce...), se descarta
// para no romper generateWAMessageFromContent (que lanza TypeError con msgType undefined).
function citaSegura(quoted, normalizeMessageContent) {
  if (!quoted?.message || !quoted?.key) return undefined
  const m = normalizeMessageContent(quoted.message)
  const tipo = m ? Object.keys(m)[0] : null
  const simples = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage']
  return tipo && simples.includes(tipo) ? { ...quoted, message: m } : undefined
}

// Nodos extra que WhatsApp exige para mostrar los botones native flow
function nodosNativeFlow(jid) {
  const nodos = [{
    tag: 'biz', attrs: {},
    content: [{
      tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
      content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
    }]
  }]
  if (!jid.endsWith('@g.us')) nodos.push({ tag: 'bot', attrs: { biz_bot: '1' } })
  return nodos
}

async function baseBaileys() {
  const B = await import('@whiskeysockets/baileys')
  return {
    B,
    generateWAMessageFromContent: B.generateWAMessageFromContent,
    proto: B.proto,
    normalizeMessageContent: B.normalizeMessageContent
  }
}

// --- Sube una imagen local y devuelve su mediaKey/assetId (para usarla como hero) ---
async function subirImagen(sock, buffer, msgOptions = {}) {
  const upload = sock.waUploadToServer
  if (typeof upload !== 'function') throw new Error('waUploadToServer no disponible')
  const res = await upload({
    product: 'linked_device',
    media: buffer,
    messageType: 'image',
    ...msgOptions
  })
  if (!res?.mediaKey) throw new Error('La subida de imagen no devolvió mediaKey')
  return res.mediaKey
}

// --- Mensaje interactivo con IMAGEN ARRIBA + BOTONES DEBAJO (un solo mensaje) ---
// opts: { titulo, cuerpo, pie, botones, quoted, imagenBuffer?, imagenUrl? }
// Estrategia robusta:
//   1) Si hay imagen (buffer o URL), se sube como media de WhatsApp y se envía
//      el mensaje interactivo con hero image => foto + botones juntos.
//   2) Si la subida o el envío fallan, reintenta SIN imagen (solo botones),
//      para que los botones NUNCA dejen de funcionar.
// Devuelve true si se envió con imagen.
export async function enviarImagenConBotones(sock, jid, opts) {
  const { titulo = '', cuerpo = '', pie = '', botones = [], quoted, imagenBuffer, imagenUrl } = opts
  if (!botones.length) throw new Error('enviarImagenConBotones requiere al menos un botón')

  const { generateWAMessageFromContent, proto } = await baseBaileys()
  const IM = proto.Message.InteractiveMessage

  let assetId = null
  try {
    if (imagenBuffer) {
      assetId = await subirImagen(sock, imagenBuffer)
    } else if (imagenUrl) {
      const axios = (await import('axios')).default
      const r = await axios.get(imagenUrl, { responseType: 'arraybuffer', timeout: 20000 })
      assetId = await subirImagen(sock, Buffer.from(r.data))
    }
  } catch (err) {
    console.error('No se pudo preparar la imagen del menú, reintentando sin imagen:', err.message)
    assetId = null
  }

  const construir = () => {
    const interactive = IM.create({
      header: IM.Header.create({
        title: titulo || undefined,
        hasMediaAttachment: !!assetId,
        ...(assetId ? { imageMessage: imagenHero(assetId) } : {})
      }),
      body: IM.Body.create({ text: cuerpo || '.' }),
      footer: IM.Footer.create({ text: pie || '' }),
      nativeFlowMessage: IM.NativeFlowMessage.create({ buttons: botones })
    })
    return generateWAMessageFromContent(jid, {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: interactive
        }
      }
    }, { userJid: sock.user?.id, messageId: undefined })
  }

  const enviar = async (conImagen) => {
    const msg = construir()
    if (conImagen) msg.message.viewOnceMessage.message.interactiveMessage.header.imageMessage.mediaCount = 1
    await sock.relayMessage(jid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: nodosNativeFlow(jid)
    })
  }

  try {
    await enviar(!!assetId)
    return !!assetId
  } catch (err) {
    console.error('Falló el mensaje con imagen, reintentando solo botones:', err.message)
    // Reintento SIN imagen para garantizar que los botones respondan siempre
    const msgSin = construir()
    delete msgSin.message.viewOnceMessage.message.interactiveMessage.header.imageMessage
    msgSin.message.viewOnceMessage.message.interactiveMessage.header.hasMediaAttachment = false
    await sock.relayMessage(jid, msgSin.message, {
      messageId: msgSin.key.id,
      additionalNodes: nodosNativeFlow(jid)
    })
    return false
  }
}

// --- Mensaje interactivo SOLO con botones (sin imagen) ---
export async function enviarBotones(sock, jid, { texto, pie = '', botones }, quoted) {
  const { generateWAMessageFromContent, proto, normalizeMessageContent } = await baseBaileys()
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
  }, { quoted: citaSegura(quoted, normalizeMessageContent), userJid: sock.user.id })

  await sock.relayMessage(jid, msg.message, {
    messageId: msg.key.id,
    additionalNodes: nodosNativeFlow(jid)
  })
}

// Lee el botón que tocó el usuario y devuelve su id (o null)
// Cubre los formatos reales de paramsJson según el tipo de botón:
//   quick_reply    -> { id }
//   single_select  -> { single_select_reply: { id } }
//   cta_url        -> { url_button_reply: { id } }
export function leerBoton(message, normalizeMessageContent) {
  let m = message
  if (normalizeMessageContent) {
    try { m = normalizeMessageContent(message) } catch { /* se usa el crudo */ }
  }
  const r = m?.interactiveResponseMessage
  const json = r?.nativeFlowResponseMessage?.paramsJson || r?.paramsJson
  if (!json) return null
  try {
    const p = JSON.parse(json)
    return p.id || p.single_select_reply?.id || p.url_button_reply?.id || null
  } catch { return null }
}
