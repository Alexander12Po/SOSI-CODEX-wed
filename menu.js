import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function limpiarNombre(nombre) {
  if (!nombre) return 'Usuario'
  const primeraPalabra = nombre.trim().split(/\s+/)[0]
  return primeraPalabra.length > 0 ? primeraPalabra : 'Usuario'
}

// --- Mapa manual de categorías por comando (solo para la lista "Ver comandos") ---
const categoriaPorComando = {
  addcredito: 'ADMIN',
  setcredito: 'ADMIN',
  listausuarios: 'ADMIN',
  usuarios: 'ADMIN',
  verusuario: 'ADMIN',

  registrar: 'USUARIO',
  credito: 'USUARIO',
  perfil: 'USUARIO',
  comprar: 'USUARIO',

  menu: 'GENERAL',
  help: 'GENERAL',
  info: 'GENERAL',
  ping: 'GENERAL',
  cmds: 'ACCESO_RAPIDO',
  sosi: 'A_MAS_COMANDOS',

  // Los comandos de consultas se agrupan en la lista desplegable del botón 📖
  ag: 'CONSULTAS',
  denuncias: 'CONSULTAS',
  dir: 'CONSULTAS',
  dni: 'CONSULTAS',
  dniamarillo: 'CONSULTAS',
  dniazul: 'CONSULTAS',
  dnielectronico: 'CONSULTAS',
  fiscalia: 'CONSULTAS',
  nm: 'CONSULTAS',
  placa: 'CONSULTAS',
  rfm: 'CONSULTAS',
  soat: 'CONSULTAS',
  sueldo: 'CONSULTAS',
  telp: 'CONSULTAS',
  vv: 'CONSULTAS'
}

const ordenCategorias = ['ACCESO_RAPIDO', 'CONSULTAS', 'ADMIN', 'USUARIO', 'GENERAL', 'OTROS']

const emojiCategoria = {
  ACCESO_RAPIDO: '🔎',
  ADMIN: '👑',
  USUARIO: '👤',
  GENERAL: '🌐',
  CONSULTAS: '🪪',
  OTROS: '📦'
}

// Banner del sistema (media/menu.png o la que indique botConfig.menuImage)
function leerBannerMenu(imagenRelativa) {
  try {
    if (/^https?:\/\//i.test(imagenRelativa)) return null // se maneja por URL dentro del core
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['menu', 'help'],
  description: 'Muestra el menú principal con botones interactivos',
  exec: async ({ sock, from, msg, sender }) => {
    // --- Verificar registro antes de mostrar el menú ---
    const usuario = await User.findOne({ numero: sender })

    if (!usuario) {
      return sock.sendMessage(from, {
        text: `╔═══📝 *REGISTRO REQUERIDO* 📝═══
║
║ Aún no estás registrado.
║
║ 👉 Usa: *${botConfig.prefix}registrar nombre|password*
║
╚══════════════════════╝`
      }, { quoted: msg })
    }
    // ----------------------------------------------------

    const { getUniquePlugins } = await import('../handler.js')
    const nombre = limpiarNombre(usuario.nombre || msg.pushName)
    const commandList = getUniquePlugins()
    const esAdmin = botConfig.admins.some(a => String(a).split('@')[0] === sender.split('@')[0])

    // --- Lista completa de comandos agrupada SOLO dentro del botón desplegable 📖 ---
    const categorias = {}
    for (const pl of commandList) {
      const cmdPrincipal = pl.command[0]
      const cat = categoriaPorComando[cmdPrincipal] || 'OTROS'
      if (!categorias[cat]) categorias[cat] = []
      categorias[cat].push(pl)
    }

    const secciones = []
    const idsUsados = new Set()
    for (const cat of ordenCategorias) {
      const filas = (categorias[cat] || [])
        .map(pl => ({ id: `${botConfig.prefix}${pl.command[0]}`, pl }))
        .filter(({ id }) => !idsUsados.has(id)) // sin ids duplicados (callback_data único)
        .slice(0, 25)
        .map(({ id, pl }) => ({
          title: id,
          description: String(pl.description || '').slice(0, 72),
          id
        }))
      for (const f of filas) idsUsados.add(f.id)
      if (filas.length) secciones.push({ title: `${emojiCategoria[cat] || '📂'} ${cat}`.slice(0, 24), rows: filas })
    }

    // --- Botones: todos con ids únicos que apuntan a comandos reales ---
    const botonesRapidos = [
      rapido('🔎 Consultas', `${botConfig.prefix}cmds`),
      rapido('👤 Mi perfil', `${botConfig.prefix}credito`),
      rapido('💎 Comprar créditos', `${botConfig.prefix}comprar`),
      rapido('📝 Registrarse', `${botConfig.prefix}registrar`)
    ]
    // Si un comando ya tiene botón rápido, se quita de la lista desplegable
    // para que no existan callback_data repetidos en el mismo mensaje.
    for (const b of botonesRapidos) {
      idsUsados.add(JSON.parse(b.buttonParamsJson).id)
    }
    for (const s of secciones) {
      s.rows = s.rows.filter(r => !idsUsados.has(r.id))
    }
    const seccionesFiltradas = secciones.filter(s => s.rows.length)

    const botones = [...botonesRapidos]
    if (seccionesFiltradas.length) botones.push(lista('📖 Ver comandos', seccionesFiltradas))
    if (esAdmin) botones.push(rapido('👑 Panel admin', `${botConfig.prefix}listausuarios`))

    // --- UN SOLO MENSAJE: fotografía arriba + botones debajo ---
    // Sin texto largo: identidad mínima en el propio mensaje interactivo.
    const imagenUrl = /^https?:\/\//i.test(botConfig.menuImage) ? botConfig.menuImage : null
    await enviarImagenConBotones(sock, from, {
      titulo: `🤖 ${botConfig.botName} 🇵🇪`,
      cuerpo: `👤 ${nombre} • 💎 ${usuario.creditos}\n🟢 ONLINE — Elige una opción 👇`,
      pie: 'CONSULTAS PERÚ • Verde Premium',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerMenu(botConfig.menuImage),
      imagenUrl
    })
  }
}
