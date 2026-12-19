import { buscarViewOnce } from '../vvCache.js'
import { enviarImagenConBotones, enviarBotones, rapido } from '../botones.js'

export default {
  command: ['vv', 'viewonce'],
  description: 'Descarga fotos, videos y audios enviados para ver una sola vez (duran 24 h guardados)',
  exec: async ({ sock, from, msg, args }) => {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo
    const quotedId = (args[0] || contextInfo?.stanzaId || '').trim()

    if (!contextInfo?.quotedMessage && !args[0]) {
      return sock.sendMessage(
        from,
        { text: '❌ *Error:* Responde a una foto, video o audio de "una sola vez" con el comando *.vv*' },
        { quoted: msg }
      )
    }

    const cached = await buscarViewOnce(quotedId)

    if (!cached) {
      return sock.sendMessage(
        from,
        { text: '❌ *No tengo guardado ese archivo.* Solo puedo recuperar los que llegaron después de activar esta función y tienen menos de 24 horas.' },
        { quoted: msg }
      )
    }

    try {
      const { buffer, type, mimetype, ptt, caption } = cached
      const pie = 'SOSI CODEX • Recuperador .vv'
      const botonesArchivo = (palabra) => [
        rapido(`🔁 Ver ${palabra} de nuevo`, `.vv ${quotedId}`),
        rapido('🏠 Menú principal', '.menu')
      ]

      if (type === 'imageMessage') {
        // La foto va como cabecera del mensaje interactivo: queda con los
        // botones justo debajo, en un solo mensaje.
        return await enviarImagenConBotones(sock, from, {
          titulo: '🔓 Foto desbloqueada',
          cuerpo: caption || 'Aquí está tu foto recuperada.',
          pie,
          botones: botonesArchivo('la foto'),
          imagenBuffer: buffer
        })
      }

      if (type === 'videoMessage') {
        await sock.sendMessage(
          from,
          { video: buffer, caption: '🔓 *Video desbloqueado con éxito*' },
          { quoted: msg }
        )
        return await enviarBotones(sock, from, {
          texto: '✅ *Video recuperado*\n\n¿Qué más quieres hacer?',
          pie,
          botones: botonesArchivo('el video')
        }, msg)
      }

      if (type === 'audioMessage') {
        await sock.sendMessage(
          from,
          { text: '🔓 *Audio desbloqueado con éxito*' },
          { quoted: msg }
        )
        await sock.sendMessage(from, {
          audio: buffer,
          mimetype: mimetype || 'audio/ogg; codecs=opus',
          ptt
        })
        return await enviarBotones(sock, from, {
          texto: '✅ *Audio recuperado*\n\n¿Qué más quieres hacer?',
          pie,
          botones: botonesArchivo('el audio')
        }, msg)
      }
    } catch (err) {
      console.error('Error en comando vv.js:', err)
      return sock.sendMessage(
        from,
        { text: '❌ *Error:* No se pudo reenviar el archivo.' },
        { quoted: msg }
      )
    }
  }
}
