import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { botConfig } from '../config.js'
<<<<<<< HEAD
import { enviarImagenBotones, lista } from '../botones.js'
=======
import User from '../models/User.js'
import { enviarImagenConBotones, rapido, lista } from '../botones.js'
import { clasificar, ORDEN_CATEGORIAS, etiquetaCategoria, filas, partirEnSecciones } from '../catalogo.js'
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const TAMANO_PAGINA = 8

function esUrl(valor) {
  return typeof valor === 'string' && valor.startsWith('http')
}

function leerBannerCmds(imagenRelativa) {
  try {
    if (esUrl(imagenRelativa)) return null
    const p = path.resolve(__dirname, '..', imagenRelativa)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  } catch { return null }
}

function esNumero(valor) {
  return /^\d+$/.test(valor || '')
}

const categoriasBotones = [
  ['reniec',      '\u{1FAAA} RENIEC'],
  ['arbol',       '\u{1F333} \u00c1RBOL GENEAL.'],
  ['facial',      '\u{1F4F8} RECONOC. FACIAL'],
  ['direcciones', '\u{1F3E0} DIRECCIONES'],
  ['vehiculos',   '\u{1F697} VEH\u00cdCULOS'],
  ['telefonos',   '\u{1F4F1} TEL\u00c9FONOS'],
  ['sueldos',     '\u{1F4BC} SUELDOS'],
  ['legal',       '\u2696\uFE0F LEGAL'],
  ['extras',      '\u2728 EXTRAS']
]

export default {
  command: ['cmds', 'consultas'],
<<<<<<< HEAD
  description: 'Muestra las consultas disponibles por categor\u00eda (DNI, SOAT, placa, \u00e1rbol geneal\u00f3gico y m\u00e1s)',
  exec: async ({ sock, from, msg, args }) => {
    const p = botConfig.prefix
    const sub = getSub(msg, args)

    // Sub-categor\u00eda: foto + botones (volver al centro + ir a otra categor\u00eda)
    if (categorias[sub]) {
      const texto = categorias[sub]()
      const filasOtras = categoriasBotones
        .filter(([id]) => id !== sub)
        .map(([id, titulo]) => ({ title: titulo.slice(0, 24), description: `Ver ${id}`, id: `${p}cmds ${id}` }))
      try {
        await enviarImagenBotones(sock, from, {
          imagen: botConfig.cmdsImage,
          caption: texto,
          pie: `${botConfig.botName} \xb7 Consultas`,
          botones: [
            { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: '\u{1F519} Volver', id: `${p}cmds` }) },
            lista('\u{1F4C2} Otras categor\u00edas', [{ title: 'CONSULTAS PER\u00da', rows: filasOtras }])
          ]
        }, msg)
        return
      } catch (err) {
        console.error(' cmds categoria sin botones:', err.message)
        return sock.sendMessage(from, { image: { url: botConfig.cmdsImage }, caption: texto }, { quoted: msg })
      }
    }

    // Centro de consultas: UN solo mensaje con foto arriba y categorias abajo
    const secciones = [
      { title: '\u{1F50E} CONSULTAS PER\u00da', rows: categoriasBotones.map(([id, titulo]) => ({ title: titulo.slice(0, 24), description: `Abrir ${id}`, id: `${p}cmds ${id}` })) },
      { title: '\u{1F3E0} INICIO', rows: [
        { title: '\u{1F4D6} Menu principal', description: 'Volver al menu', id: `${p}menu` },
        { title: '\u{1F464} Mi perfil', description: 'Perfil y creditos', id: `${p}perfil` },
        { title: '\u{1F6D2} Comprar creditos', description: 'Paquetes y recargas', id: `${p}comprar` }
      ] }
    ]
    try {
      await enviarImagenBotones(sock, from, {
        imagen: botConfig.cmdsImage,
        caption: `\u{1FAAA} *CENTRO DE CONSULTAS*\n\u{1F1F5}\u{1F1EA} Elige una categor\u00eda en el men\u00fa desplegable.`,
        pie: `${botConfig.botName} VIP`,
        botones: [lista('\u{1F4CB} CATEGOR\u00cdAS', secciones)]
      }, msg)
    } catch (err) {
      console.error(' cmds sin botones:', err.message)
      await sock.sendMessage(from, { image: { url: botConfig.cmdsImage }, caption: menuPrincipal() }, { quoted: msg })
    }
=======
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
        rapido('🏠 Menú principal', `${p}menu`)
      ]
      botones.push(lista('📂 Seleccionar categoría', partirEnSecciones(categorias, 'CATEGORÍAS')))
      const total = categorias.reduce((sum, item) => sum + grupos[item.id.slice((p + 'cmds ').length)].length, 0)
      const imagenUrl = esUrl(botConfig.cmdsImage) ? botConfig.cmdsImage : null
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

    const imagenUrl = esUrl(botConfig.cmdsImage) ? botConfig.cmdsImage : null
    return enviarImagenConBotones(sock, from, {
      titulo: etiquetaCategoria(categoria),
      cuerpo: `Página ${pagina} de ${totalPaginas}\n\nToca un comando para ejecutarlo.\nMostrando ${inicio + 1}-${Math.min(inicio + TAMANO_PAGINA, comandos.length)} de ${comandos.length}.`,
      pie: 'SOSI CODEX • Cada fila es un botón',
      botones,
      quoted: msg,
      imagenBuffer: imagenUrl ? null : leerBannerCmds(botConfig.cmdsImage) || leerBannerCmds(botConfig.menuImage),
      imagenUrl
    })
>>>>>>> 7d2534c1e4dd829fd4b4382fabd13e2867a5e1bb
  }
}
