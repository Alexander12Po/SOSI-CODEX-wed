import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Banner de la categoría (media/cmds.png o la que indique botConfig.cmdsImage)
function leerBannerCmds(imagenRelativa) {
  try {
    if (/^https?:\/\//i.test(imagenRelativa)) return null // se maneja por URL dentro del core
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['cmds', 'consultas'],
  description: 'Centro de consultas: categorías con botones interactivos',
  exec: async ({ sock, from, msg, args, sender }) => {
    const p = botConfig.prefix

    // --- Verificar registro (igual que .menu) ---
    const usuario = await User.findOne({ numero: sender })
    if (!usuario) {
      return sock.sendMessage(from, {
        text: `╔═══📝 *REGISTRO REQUERIDO* 📝═══\n║ Aún no estás registrado.\n║ 👉 Usa: *${p}registrar nombre|password*\n╚══════════════════════╝`
      }, { quoted: msg })
    }

    // Si llega con subcategoría (ej: ".cmds reniec" escrito a mano),
    // se delega al comando correspondiente para NO duplicar lógica ni respuestas.
    const sub = (args?.[0] || '').toLowerCase()
    const atajo = {
      reniec: `${p}dni`,
      arbol: `${p}ag`,
      facial: `${p}facial`,
      direcciones: `${p}dir`,
      vehiculos: `${p}placa`,
      telefonos: `${p}telp`,
      sueldos: `${p}sueldo`,
      legal: `${p}den`,
      extras: `${p}vv`
    }
    if (sub && atajo[sub]) {
      return sock.sendMessage(from, { text: atajo[sub] }, { quoted: msg })
    }

    // --- Categorías: cada botón ejecuta un comando real y único ---
    const categorias = [
      { emoji: '🪪', nombre: 'RENIEC', id: `${p}dni` },
      { emoji: '🌳', nombre: 'ÁRBOL GENEALÓGICO', id: `${p}ag` },
      { emoji: '📸', nombre: 'RECONOCIMIENTO FACIAL', id: `${p}facial` },
      { emoji: '🏠', nombre: 'DIRECCIONES', id: `${p}dir` },
      { emoji: '🚗', nombre: 'VEHÍCULOS', id: `${p}placa` },
      { emoji: '📱', nombre: 'TELÉFONOS', id: `${p}telp` },
      { emoji: '💼', nombre: 'SUELDOS', id: `${p}sueldo` },
      { emoji: '⚖️', nombre: 'LEGAL', id: `${p}den` },
      { emoji: '✨', nombre: 'EXTRAS', id: `${p}vv` }
    ]

    // WhatsApp permite máximo 10 quick_reply + 1 single_select por mensaje.
    // Botones rápidos: las 9 categorías. Lista desplegable: navegación extra.
    const botones = categorias.map(c => rapido(`${c.emoji} ${c.nombre}`, c.id))

    const secciones = [{
      title: '🧭 NAVEGACIÓN',
      rows: [
        { title: `${p}menu`, description: '🏠 Volver al menú principal', id: `${p}menu` },
        { title: `${p}credito`, description: '💎 Ver mis créditos', id: `${p}credito` },
        { title: `${p}comprar`, description: '🛒 Comprar créditos', id: `${p}comprar` },
        { title: `${p}registrar`, description: '📝 Registrarse', id: `${p}registrar` }
      ]
    }]
    botones.push(lista('🧭 MÁS OPCIONES', secciones))

    // --- UN SOLO MENSAJE: fotografía arriba + botones debajo ---
    // Sin listas de texto ni descripciones largas.
    const imagenUrl = /^https?:\/\//i.test(botConfig.cmdsImage) ? botConfig.cmdsImage : null
    await enviarImagenConBotones(sock, from, {
      titulo: `🤖 ${botConfig.botName} 🇵🇪`,
      cuerpo: '🔎 CENTRO DE CONSULTAS\nElige una categoría 👇',
      pie: 'CONSULTAS PERÚ • Verde Premium',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerCmds(botConfig.cmdsImage) || leerBannerCmds(botConfig.menuImage),
      imagenUrl
    })
  }
}
