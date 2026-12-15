import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
import User from '../models/User.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'
import { clasificar, ORDEN_CATEGORIAS, etiquetaCategoria, filas, partirEnSecciones } from '../catalogo.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const TAMANO_PAGINA = 8

function leerBannerCmds(imagenRelativa) {
  try {
    if (/^https?:\/\//i.test(imagenRelativa)) return null
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

function esNumero(valor) {
  return /^\d+$/.test(valor || '')
}

export default {
  command: ['cmds', 'consultas'],
  description: 'Explora todos los comandos organizados por categorías',
  exec: async ({ sock, from, msg, args, sender }) => {
    const p = botConfig.prefix
    const usuario = await User.findOne({ numero: sender })

    if (!usuario) {
      return sock.sendMessage(from, {
        text: `╭─── REGISTRO REQUERIDO ───╮\n│ Aún no estás registrado.\n│\n│ Usa: *${p}registrar nombre|password*\n╰──────────────────────────╯`
      }, { quoted: msg })
    }

    const { plugins } = await import('../handler.js')
    const grupos = clasificar(plugins)
    const esAdmin = botConfig.admins.some((admin) => String(admin).split('@')[0] === sender.split('@')[0])
    const primeraParte = (args?.[0] || '').toLowerCase()
    const categoria = ORDEN_CATEGORIAS.includes(primeraParte) ? primeraParte : null

    if (categoria === 'admin' && !esAdmin) {
      return sock.sendMessage(from, { text: 'No tienes permiso para ver los comandos de administración.' }, { quoted: msg })
    }

    if (!categoria) {
      const categorias = ORDEN_CATEGORIAS
        .filter((id) => id !== 'admin' || esAdmin)
        .filter((id) => grupos[id].length)
        .map((id) => ({
          title: etiquetaCategoria(id).slice(0, 24),
          description: `${grupos[id].length} comandos disponibles`,
          id: `${p}cmds ${id}`
        }))
      const botones = [
        rapido('🏠 Menú principal', `${p}menu`),
        rapido('💎 Mi saldo', `${p}credito`),
        rapido('🛒 Comprar', `${p}comprar`)
      ]
      botones.push(lista('📂 Seleccionar categoría', partirEnSecciones(categorias, 'CATEGORÍAS')))
      const total = categorias.reduce((sum, item) => sum + grupos[item.id.slice((p + 'cmds ').length)].length, 0)
      const imagenUrl = /^https?:\/\//i.test(botConfig.cmdsImage) ? botConfig.cmdsImage : null
      return enviarImagenConBotones(sock, from, {
        titulo: `🔎 ${botConfig.botName}`,
        cuerpo: `Centro de comandos\n\n📚 ${total} comandos disponibles\nSelecciona una categoría para ver sus botones.`,
        pie: 'SOSI CODEX • Navegación por categorías',
        botones,
        quoted: msg,
        imagenBuffer: imagenUrl ? null : leerBannerCmds(botConfig.cmdsImage) || leerBannerCmds(botConfig.menuImage),
        imagenUrl
      })
    }

    const paginaSolicitada = esNumero(args?.[1]) ? Math.max(1, Number(args[1])) : 1
    const comandos = grupos[categoria]
    const totalPaginas = Math.max(1, Math.ceil(comandos.length / TAMANO_PAGINA))
    const pagina = Math.min(paginaSolicitada, totalPaginas)
    const inicio = (pagina - 1) * TAMANO_PAGINA
    const visibles = comandos.slice(inicio, inicio + TAMANO_PAGINA)
    const botones = []

    if (pagina > 1) botones.push(rapido('◀ Anterior', `${p}cmds ${categoria} ${pagina - 1}`))
    if (pagina < totalPaginas) botones.push(rapido('Siguiente ▶', `${p}cmds ${categoria} ${pagina + 1}`))
    botones.push(rapido('📂 Categorías', `${p}cmds`))
    botones.push(rapido('🏠 Menú', `${p}menu`))
    botones.push(lista(`📖 ${etiquetaCategoria(categoria)} ${pagina}/${totalPaginas}`, partirEnSecciones(filas(visibles, p), 'COMANDOS')))

    const imagenUrl = /^https?:\/\//i.test(botConfig.cmdsImage) ? botConfig.cmdsImage : null
    return enviarImagenConBotones(sock, from, {
      titulo: etiquetaCategoria(categoria),
      cuerpo: `Página ${pagina} de ${totalPaginas}\n\nToca un comando para ejecutarlo.\nMostrando ${inicio + 1}-${Math.min(inicio + TAMANO_PAGINA, comandos.length)} de ${comandos.length}.`,
      pie: 'SOSI CODEX • Cada fila es un botón',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerCmds(botConfig.cmdsImage) || leerBannerCmds(botConfig.menuImage),
      imagenUrl
    })
  }
}
