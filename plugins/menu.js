import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'
import { clasificar, ORDEN_CATEGORIAS, etiquetaCategoria, partirEnSecciones } from '../catalogo.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function limpiarNombre(nombre) {
  if (!nombre) return 'Usuario'
  const primeraPalabra = nombre.trim().split(/\s+/)[0]
  return primeraPalabra.length > 0 ? primeraPalabra : 'Usuario'
}

function leerBannerMenu(imagenRelativa) {
  try {
    if (/^https?:\/\//i.test(imagenRelativa)) return null
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['menu', 'help'],
  description: 'Muestra el menú principal con acceso a todos los comandos',
  exec: async ({ sock, from, msg, sender }) => {
    const usuario = await User.findOne({ numero: sender })

    if (!usuario) {
      return sock.sendMessage(from, {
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
      rapido('💎 Mi saldo', `${botConfig.prefix}credito`),
      rapido('🛒 Comprar créditos', `${botConfig.prefix}comprar`),
      rapido('ℹ️ Información', `${botConfig.prefix}info`),
      rapido('⚡ Estado', `${botConfig.prefix}ping`)
    ]
    if (esAdmin) botones.push(rapido('👑 Administración', `${botConfig.prefix}cmds admin`))
    if (categorias.length) {
      botones.push(lista('📚 Todos los comandos', partirEnSecciones(categorias, 'CATEGORÍAS')))
    }

    const imagenUrl = /^https?:\/\//i.test(botConfig.menuImage) ? botConfig.menuImage : null
    await enviarImagenConBotones(sock, from, {
      titulo: `🤖 ${botConfig.botName}`,
      cuerpo: `Hola, *${nombre}*\n\n🟢 Servicio disponible\n📚 ${total} comandos organizados\n💎 Créditos: ${usuario.creditos}\n\nElige una opción para comenzar.`,
      pie: 'SOSI CODEX • Centro de comandos',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerMenu(botConfig.menuImage),
      imagenUrl
    })
  }
}
