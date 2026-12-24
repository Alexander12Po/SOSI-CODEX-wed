import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { buscarViewOnce } from '../vvCache.js'
import { getActiveSessionIds, getSession } from '../sessionManager.js'

// Descarga directa del archivo citado (foto/video/audio), sin pasar por
// la caché de view-once. Sirve para medios normales citados en el chat.
async function descargarCitado(quoted, type) {
  const clase = type === 'imageMessage' ? 'image' : type === 'videoMessage' ? 'video' : 'audio'
  const stream = await downloadContentFromMessage(quoted[type], clase)
  const partes = []
  for await (const parte of stream) partes.push(parte)
  return Buffer.concat(partes)
}

// Envía el medio guardado a un chat. Devuelve true si salió bien.
async function enviarMedio(sock, jid, { buffer, type, mimetype, ptt, caption }) {
  const pie = 'SOSI CODEX • Guardado con .a'

  if (type === 'imageMessage') {
    await sock.sendMessage(jid, {
      image: buffer,
      caption: `${caption ? caption + '\n\n' : ''}🔓 *Foto guardada de una sola vez*\n${pie}`
    })
  } else if (type === 'videoMessage') {
    await sock.sendMessage(jid, {
      video: buffer,
      caption: `🔓 *Video guardado de una sola vez*\n${pie}`
    })
  } else if (type === 'audioMessage') {
    await sock.sendMessage(jid, {
      audio: buffer,
      mimetype: mimetype || 'audio/ogg; codecs=opus',
      ptt
    })
    await sock.sendMessage(jid, { text: `🔓 *Audio guardado de una sola vez*\n${pie}` })
  } else {
    return false
  }
  return true
}

export default {
  command: ['a'],
  description: 'Guarda la foto, video o audio citado en el chat personal de TODOS los números conectados al bot (dueño y sub-bots vinculados con .conectar)',
  exec: async ({ sock, from, msg }) => {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo
    const quoted = contextInfo?.quotedMessage
    const quotedId = (contextInfo?.stanzaId || '').trim()

    if (!quoted) {
      return sock.sendMessage(
        from,
        { text: '❌ *Error:* Responde a una foto, video o audio con el comando *.a* y aparecerá en tu chat personal.' },
        { quoted: msg }
      )
    }

    // Primero buscamos en la caché de view-once; si no está, lo
    // descargamos como medio normal del chat.
    let registro = quotedId ? await buscarViewOnce(quotedId) : null

    if (!registro) {
      const type = Object.keys(quoted).find((k) =>
        ['imageMessage', 'videoMessage', 'audioMessage'].includes(k)
      )
      if (!type) {
        return sock.sendMessage(
          from,
          { text: '❌ *Eso que citaste no es una foto, video ni audio.*' },
          { quoted: msg }
        )
      }
      try {
        registro = {
          buffer: await descargarCitado(quoted, type),
          type,
          mimetype: quoted[type]?.mimetype,
          ptt: quoted[type]?.ptt || false,
          caption: quoted[type]?.caption || ''
        }
      } catch (err) {
        console.error('Error descargando medio citado en a.js:', err)
        return sock.sendMessage(
          from,
          { text: '❌ *No pude descargar ese archivo.* Puede que sea muy viejo o que ya no esté disponible.' },
          { quoted: msg }
        )
      }
    }

    // Destinos: la sesión que recibió el comando (dueño o sub-bot) más
    // TODAS las sesiones conectadas con .conectar. Cada número recibe la
    // foto en su propio chat personal, enviado desde su propia sesión
    // (o desde la que recibió el comando si no tiene sesión propia).
    const destinos = new Map()
    try {
      const miNumero = sock.user.id.split(':')[0].split('@')[0]
      destinos.set(miNumero, sock)
    } catch {}
    for (const id of getActiveSessionIds()) {
      if (destinos.has(id)) continue
      const s = getSession(id)
      if (s) destinos.set(id, s)
    }

    let ok = 0
    for (const [numero, sockDestino] of destinos) {
      try {
        const jid = numero.includes('@') ? numero : numero + '@s.whatsapp.net'
        if (await enviarMedio(sockDestino, jid, registro)) ok++
      } catch (err) {
        console.error(`Error enviando medio guardado a ${numero} en a.js:`, err)
      }
    }

    if (ok === 0) {
      return sock.sendMessage(
        from,
        { text: '❌ *Error:* No se pudo guardar el archivo en ningún chat personal.' },
        { quoted: msg }
      )
    }

    const extra = ok > 1 ? ` (se envió a ${ok} chats conectados)` : ''
    return sock.sendMessage(
      from,
      { text: `✅ *Listo:* el archivo se guardó y ya aparece en tu chat personal${extra}.` },
      { quoted: msg }
    )
  }
}
