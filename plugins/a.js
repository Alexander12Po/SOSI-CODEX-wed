import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import { buscarViewOnce } from '../vvCache.js'

// Descarga directa del archivo citado (foto/video/audio), sin pasar por
// la caché de view-once. Sirve para medios normales citados en el chat.
async function descargarCitado(quoted, type) {
  const clase = type === 'imageMessage' ? 'image' : type === 'videoMessage' ? 'video' : 'audio'
  const stream = await downloadContentFromMessage(quoted[type], clase)
  const partes = []
  for await (const parte of stream) partes.push(parte)
  return Buffer.concat(partes)
}

export default {
  command: ['a'],
  description: 'Guarda la foto, video o audio citado en tu chat personal (sin botones, ideal para chats privados)',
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

    try {
      const { buffer, type, mimetype, ptt, caption } = registro
      const pie = 'SOSI CODEX • Guardado con .a'
      const miJid = sock.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net'

      if (type === 'imageMessage') {
        await sock.sendMessage(miJid, {
          image: buffer,
          caption: `${caption ? caption + '\n\n' : ''}🔓 *Foto guardada de una sola vez*\n${pie}`
        })
      } else if (type === 'videoMessage') {
        await sock.sendMessage(miJid, {
          video: buffer,
          caption: `🔓 *Video guardado de una sola vez*\n${pie}`
        })
      } else if (type === 'audioMessage') {
        await sock.sendMessage(miJid, {
          audio: buffer,
          mimetype: mimetype || 'audio/ogg; codecs=opus',
          ptt
        })
        await sock.sendMessage(miJid, { text: `🔓 *Audio guardado de una sola vez*\n${pie}` })
      }

      return sock.sendMessage(
        from,
        { text: '✅ *Listo:* el archivo se guardó y ya aparece en tu chat personal.' },
        { quoted: msg }
      )
    } catch (err) {
      console.error('Error en comando a.js:', err)
      return sock.sendMessage(
        from,
        { text: '❌ *Error:* No se pudo guardar el archivo en tu chat personal.' },
        { quoted: msg }
      )
    }
  }
}
