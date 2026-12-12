import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
import { enviarImagenBotones, rapido, lista } from '../botones.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function limpiarNombre(nombre) {
  if (!nombre) return 'Usuario'
  const primeraPalabra = nombre.trim().split(/\s+/)[0]
  return primeraPalabra.length > 0 ? primeraPalabra : 'Usuario'
}

// Categorías de .cmds: cada botón ejecuta su subcomando real
export const categoriasCmds = [
  ['reniec',      '🪪 RENIEC'],
  ['arbol',       '🌳 ÁRBOL GENEALÓGICO'],
  ['facial',      '📸 RECONOCIMIENTO FACIAL'],
  ['direcciones', '🏠 DIRECCIONES'],
  ['vehiculos',   '🚗 VEHÍCULOS'],
  ['telefonos',   '📱 TELÉFONOS'],
  ['sueldos',     '💼 SUELDOS'],
  ['legal',       '⚖️ LEGAL'],
  ['extras',      '✨ EXTRAS']
]

export default {
  command: ['menu', 'help'],
  description: 'Muestra el menú principal con botones',
  exec: async ({ sock, from, msg, sender }) => {
    const p = botConfig.prefix
    const usuario = await User.findOne({ numero: sender })

    // No registrado: solo texto corto, sin menú ni botones
    if (!usuario) {
      return sock.sendMessage(from, {
        text: `╔═══📝 *REGISTRO REQUERIDO* 📝═══\n║\n║ Aún no estás registrado.\n║\n║ 👉 Usa: *${p}registrar nombre|password*\n║\n╚══════════════════════╝`
      }, { quoted: msg })
    }

    const nombre = limpiarNombre(usuario.nombre || msg.pushName)

    // Texto mínimo dentro del mismo mensaje con foto+botones
    const caption = `🤖 *${botConfig.botName}*\n🇵🇪 CONSULTAS PERÚ\n\n👤 ${nombre} · 💎 ${usuario.creditos} créditos · 🟢 ONLINE`

    const imagen = path.join(__dirname, '..', botConfig.menuImage)

    try {
      await enviarImagenBotones(sock, from, {
        imagen,
        caption,
        pie: `${botConfig.botName} VIP`,
        botones: [
          rapido('🔎 Consultas', `${p}cmds`),
          rapido('👤 Mi perfil', `${p}perfil`),
          rapido('💎 Comprar créditos', `${p}comprar`),
          rapido('📝 Registrarse', `${p}registrar`),
          lista('📖 Ver comandos', [{
            title: '🤖 SOSI CODEX',
            rows: [
              { title: `${p}cmds`,    description: 'Centro de consultas por categoría', id: `${p}cmds` },
              { title: `${p}perfil`,  description: 'Tu perfil y créditos',              id: `${p}perfil` },
              { title: `${p}credito`, description: 'Créditos disponibles',              id: `${p}credito` },
              { title: `${p}comprar`, description: 'Paquetes y recargas',               id: `${p}comprar` },
              { title: `${p}registrar`, description: 'Registrarse en el sistema',       id: `${p}registrar` },
              { title: `${p}info`,    description: 'Información del bot',               id: `${p}info` },
              { title: `${p}menu`,    description: 'Volver al menú principal',          id: `${p}menu` }
            ]
          }])
        ]
      }, msg)
    } catch (err) {
      console.error('No se pudo enviar el menu con botones:', err.message)
      // Alternativa compatible: la foto sola, sin lista larga de texto
      try {
        await sock.sendMessage(from, { image: { url: imagen }, caption }, { quoted: msg })
      } catch {
        await sock.sendMessage(from, { text: caption }, { quoted: msg })
      }
    }
  }
}
