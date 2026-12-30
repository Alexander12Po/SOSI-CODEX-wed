import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
<<<<<<< HEAD
import { enviarImagenBotones, rapido, lista } from '../botones.js'
=======
import { enviarImagenConBotones, rapido, lista } from '../botones.js'
import { clasificar, ORDEN_CATEGORIAS, etiquetaCategoria, partirEnSecciones } from '../catalogo.js'
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function limpiarNombre(nombre) {
  if (!nombre) return 'Usuario'
  const primeraPalabra = nombre.trim().split(/\s+/)[0]
  return primeraPalabra.length > 0 ? primeraPalabra : 'Usuario'
}

<<<<<<< HEAD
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
=======
function esUrl(valor) {
  return typeof valor === 'string' && valor.startsWith('http')
}

function leerBannerMenu(imagenRelativa) {
  try {
    if (esUrl(imagenRelativa)) return null
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['menu', 'help'],
  description: 'Muestra el menú principal con acceso a todos los comandos',
  exec: async ({ sock, from, msg, sender }) => {
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb
    const usuario = await User.findOne({ numero: sender })

    // No registrado: solo texto corto, sin menú ni botones
    if (!usuario) {
      return sock.sendMessage(from, {
<<<<<<< HEAD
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
=======
        text: `╭─── REGISTRO REQUERIDO ───╮\n│ Aún no estás registrado.\n│\n│ Usa: *${botConfig.prefix}registrar nombre|password*\n╰──────────────────────────╯`
      }, { quoted: msg })
    }

    const { plugins } = await import('../handler.js')
    const grupos = clasificar(plugins)
    const nombre = limpiarNombre(usuario.nombre || msg.pushName)
    const esAdmin = botConfig.admins.some((admin) => String(admin).split('@')[0] === sender.split('@')[0])
    const categorias = ORDEN_CATEGORIAS
      .filter((id) => id !== 'admin' || esAdmin)
      .filter((id) => grupos[id].length)
      .map((id) => ({
        title: etiquetaCategoria(id).slice(0, 24),
        description: `${grupos[id].length} comandos disponibles`,
        id: `${botConfig.prefix}cmds ${id}`
      }))
    const total = categorias.reduce((sum, categoria) => sum + grupos[categoria.id.replace(`${botConfig.prefix}cmds `, '')].length, 0)

    const botones = [
      rapido('🔎 Explorar comandos', `${botConfig.prefix}cmds`),
      rapido('ℹ️ Información', `${botConfig.prefix}info`),
      rapido('⚡ Estado', `${botConfig.prefix}ping`)
    ]
    if (esAdmin) botones.push(rapido('👑 Administración', `${botConfig.prefix}cmds admin`))
    if (categorias.length) {
      botones.push(lista('📚 Todos los comandos', partirEnSecciones(categorias, 'CATEGORÍAS')))
    }

    const imagenUrl = esUrl(botConfig.menuImage) ? botConfig.menuImage : null
    await enviarImagenConBotones(sock, from, {
      titulo: `🤖 ${botConfig.botName}`,
      cuerpo: `Hola, *${nombre}*\n\n🟢 Servicio disponible\n📚 ${total} comandos organizados\n\nElige una opción para comenzar.`,
      pie: 'SOSI CODEX • Centro de comandos',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerMenu(botConfig.menuImage),
      imagenUrl
    })
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb
  }
}
