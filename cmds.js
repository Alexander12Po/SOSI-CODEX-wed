import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'
import { CATEGORIAS, clasificar, filas } from '../catalogo.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Foto del centro de consultas: media/cmds.png (o la que indique botConfig.cmdsImage)
function leerBanner(rel) {
  try {
    if (/^https?:\/\//i.test(rel)) return null // se maneja por URL dentro del core
    const p = path.resolve(__dirname, '..', rel)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

export default {
  command: ['cmds', 'comandos'],
  description: 'Centro de consultas: categorías y sus comandos',
  exec: async ({ sock, from, args }) => {
    const { plugins } = await import('../handler.js')
    const px = botConfig.prefix
    const grupos = clasificar(plugins)
    const cat = String(args[0] || '').toLowerCase()

    let cuerpo, botones
    if (CATEGORIAS[cat]) {
      // ── Vista de UNA categoría: "Ver comandos" = los comandos de ESA categoría ──
      const c = CATEGORIAS[cat]
      const rows = filas(grupos[cat], px)
      cuerpo = rows.length
        ? `*${c.titulo}*\n${rows.length} comando(s) 👇`
        : `*${c.titulo}*\nNo hay comandos en esta categoría.`
      botones = []
      if (rows.length) botones.push(lista('📖 Ver comandos', [{ title: c.titulo.slice(0, 24), rows }]))
      botones.push(rapido('⬅️ Categorías', `${px}cmds`))
    } else {
      // ── Vista principal: un solo desplegable con las categorías ──
      const rows = Object.entries(CATEGORIAS)
        .filter(([id]) => grupos[id].length)
        .map(([id, c]) => ({
          id: `${px}cmds ${id}`,
          title: c.titulo.slice(0, 24),
          description: `${grupos[id].length} comando(s)`
        }))
      cuerpo = 'Elige una categoría 👇'
      botones = [
        lista('📂 Categorías', [{ title: 'CONSULTAS', rows }]),
        rapido('⬅️ Menú', `${px}menu`)
      ]
    }

    const imagen = botConfig.cmdsImage || 'media/cmds.png'
    const imagenUrl = /^https?:\/\//i.test(imagen) ? imagen : null
    await enviarImagenConBotones(sock, from, {
      titulo: `🔎 CENTRO DE CONSULTAS 🇵🇪`,
      cuerpo,
      pie: 'CONSULTAS PERÚ • Verde Premium',
      botones,
      imagenBuffer: imagenUrl ? null : leerBanner(imagen),
      imagenUrl
    })
  }
}
