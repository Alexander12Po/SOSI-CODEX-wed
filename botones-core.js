// botones-core.js
// Núcleo del sistema de botones interactivos de SOSI CODEX (compartido por .js y .cjs)
// Baileys oficial (@whiskeysockets/baileys 7.x, sin fork).
//
// FOTO + BOTONES EN UN SOLO MENSAJE: la foto se sube con prepareWAMessageMedia y se usa como
// cabecera (header) de un mensaje interactivo (native flow); los botones quedan justo debajo.
// (Antes se llamaba a waUploadToServer con un objeto inventado: la subida fallaba siempre y el
// menú caía al reintento "solo botones", por eso la foto nunca aparecía.)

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
    prepareWAMessageMedia: B.prepareWAMessageMedia,
    proto: B.proto,
    normalizeMessageContent: B.normalizeMessageContent
  }
}

// --- Tarjetas enviadas por este proceso: id del mensaje -> número del bot que lo envió ---
// Sirve para que, si hay varios bots/sub-bots en el mismo grupo, SOLO responda el dueño del botón.
const numero = (jid) => String(jid || '').split('@')[0].split(':')[0]
const tarjetas = new Map()
function registrarTarjeta(sock, id) {
  if (!id) return
  tarjetas.set(id, numero(sock?.user?.id))
  if (tarjetas.size > 500) tarjetas.delete(tarjetas.keys().next().value)
}

// Sube la imagen y devuelve { imageMessage } listo para usar como cabecera
async function prepararImagen(sock, { imagenBuffer, imagenUrl }, prepareWAMessageMedia) {
  let buffer = imagenBuffer
  if (!buffer && imagenUrl) {
    const axios = (await import('axios')).default
    const r = await axios.get(imagenUrl, { responseType: 'arraybuffer', timeout: 12000 })
    buffer = Buffer.from(r.data)
  }
  if (!buffer) return null
  const carga = prepareWAMessageMedia({ image: buffer }, { upload: sock.waUploadToServer })
  const limite = new Promise((_, reject) => setTimeout(() => reject(new Error('Tiempo agotado subiendo la imagen')), 12000))
  const media = await Promise.race([carga, limite])
  if (!media?.imageMessage) throw new Error('prepareWAMessageMedia no devolvió imageMessage')
  return media
}

// --- Mensaje interactivo con IMAGEN ARRIBA + BOTONES DEBAJO (un solo mensaje) ---
// opts: { titulo, cuerpo, pie, botones, imagenBuffer?, imagenUrl? }
// Si la imagen falla (archivo ausente, subida rota) reintenta SIN imagen: los botones nunca se quedan mudos.
// Devuelve true si se envió con imagen.
export async function enviarImagenConBotones(sock, jid, opts) {
  const { titulo = '', cuerpo = '', pie = '', botones = [], imagenBuffer, imagenUrl } = opts
  if (!botones.length) throw new Error('enviarImagenConBotones requiere al menos un botón')

  const { generateWAMessageFromContent, prepareWAMessageMedia, proto } = await baseBaileys()
  const IM = proto.Message.InteractiveMessage

  let media = null
  if (!imagenBuffer && !imagenUrl) {
    console.warn('[botones] no hay imagen (revisa la carpeta media/): el mensaje saldrá solo con botones')
  } else {
    try {
      media = await prepararImagen(sock, { imagenBuffer, imagenUrl }, prepareWAMessageMedia)
    } catch (err) {
      console.error('No se pudo preparar la imagen, se enviará sin imagen:', err.message)
    }
  }

  const construir = (m) => {
    const interactive = IM.create({
      header: IM.Header.create(m
        ? { hasMediaAttachment: true, ...m }
        : { title: titulo || undefined, hasMediaAttachment: false }),
      // con foto, el título va en la primera línea del cuerpo (la cabecera ya es la foto)
      body: IM.Body.create({ text: (m && titulo ? `*${titulo}*\n` : '') + (cuerpo || '.') }),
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
    }, { userJid: sock.user?.id })
  }

  const enviar = async (m) => {
    const msg = construir(m)
    await sock.relayMessage(jid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: nodosNativeFlow(jid)
    })
    registrarTarjeta(sock, msg.key.id)
  }

  try {
    await enviar(media)
    return !!media
  } catch (err) {
    if (!media) throw err
    console.error('Falló el mensaje con imagen, reintentando solo botones:', err.message)
    await enviar(null)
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
  registrarTarjeta(sock, msg.key.id)
}

const normalizar = (message, normalizeMessageContent) => {
  if (!normalizeMessageContent) return message
  try { return normalizeMessageContent(message) } catch { return message }
}

// Lee el botón que tocó el usuario y devuelve su id (o null)
// Cubre los formatos reales de paramsJson según el tipo de botón:
//   quick_reply    -> { id }
//   single_select  -> { id } o { single_select_reply: { id | selectedRowId } }
//   cta_url        -> { url_button_reply: { id } }
// y los formatos antiguos (listResponse / buttonsResponse / templateButtonReply).
export function leerBoton(message, normalizeMessageContent) {
  const m = normalizar(message, normalizeMessageContent)
  const r = m?.interactiveResponseMessage
  const json = r?.nativeFlowResponseMessage?.paramsJson || r?.paramsJson
  if (json) {
    try {
      const p = JSON.parse(json)
      const id = p.id || p.single_select_reply?.id || p.single_select_reply?.selectedRowId ||
        p.single_select_reply?.selected_row_id || p.url_button_reply?.id || null
      if (id) return String(id)
    } catch { /* paramsJson inválido */ }
  }
  return m?.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m?.buttonsResponseMessage?.selectedButtonId ||
    m?.templateButtonReplyMessage?.selectedId || null
}

// ¿La pulsación es de una tarjeta de ESTE bot? (evita que 2 bots del mismo grupo respondan a la vez)
// Solo descarta cuando hay evidencia clara de que el botón es de otro; ante la duda, acepta.
export function esBotonMio(message, sock, normalizeMessageContent) {
  const m = normalizar(message, normalizeMessageContent)
  const ctx = m?.interactiveResponseMessage?.contextInfo || m?.listResponseMessage?.contextInfo ||
    m?.buttonsResponseMessage?.contextInfo || m?.templateButtonReplyMessage?.contextInfo
  if (!ctx?.stanzaId) return true
  if (tarjetas.has(ctx.stanzaId)) return tarjetas.get(ctx.stanzaId) === numero(sock?.user?.id)
  const p = ctx.participant
  if (!p) return true
  if (String(p).endsWith('@lid') && !sock?.user?.lid) return true // no se puede comparar → se acepta
  return [sock?.user?.id, sock?.user?.lid].filter(Boolean).map(numero).includes(numero(p))
}
