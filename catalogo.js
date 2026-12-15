// catalogo.js
// Agrupa los comandos REALES registrados en el handler (cada alias cuenta) por categoría.
// Lo usan plugins/menu.js (lista "Ver comandos") y plugins/cmds.js (categorías → comandos).
// Si un comando cae en la categoría equivocada, cámbialo aquí. Lo que no esté listado va a EXTRAS.

export const CATEGORIAS = {
  reniec:      { titulo: '🪪 RENIEC',                cmds: ['dni', 'dniamarillo', 'dniazul', 'dnielectronico', 'nm'], prefijos: ['dni'] },
  arbol:       { titulo: '🌳 Árbol genealógico',     cmds: ['ag'] },
  facial:      { titulo: '📸 Reconocimiento facial', cmds: ['rfm'] },
  direcciones: { titulo: '🏠 Direcciones',           cmds: ['dir'] },
  vehiculos:   { titulo: '🚗 Vehículos',             cmds: ['placa', 'soat'] },
  telefonos:   { titulo: '📱 Teléfonos',             cmds: ['telp'] },
  sueldos:     { titulo: '💼 Sueldos',               cmds: ['sueldo'] },
  legal:       { titulo: '⚖️ Legal',                 cmds: ['denuncias', 'fiscalia'] },
  extras:      { titulo: '✨ Extras',                cmds: [] } // recibe todo lo que no encaja arriba
}

const NAVEGACION = new Set(['menu', 'help', 'cmds', 'comandos'])
const USUARIO = new Set(['registrar', 'credito', 'perfil', 'comprar'])
const GENERAL = new Set(['info', 'ping'])
const ADMIN = new Set(['addcredito', 'setcredito', 'listausuarios', 'usuarios', 'verusuario'])

let avisado = false

// plugins = el Map del handler (alias → plugin). Devuelve { reniec: [...], ..., usuario, general, admin }
// cada fila = { cmd, desc }. TODOS los alias cuentan (dni, dnix, dnivirtual...), no solo el primero.
export function clasificar(plugins) {
  const out = { usuario: [], general: [], admin: [] }
  for (const id of Object.keys(CATEGORIAS)) out[id] = []

  for (const [cmd, pl] of plugins) {
    if (NAVEGACION.has(cmd)) continue
    const fila = { cmd, desc: String(pl?.description || '').trim() }
    if (USUARIO.has(cmd)) out.usuario.push(fila)
    else if (GENERAL.has(cmd)) out.general.push(fila)
    else if (ADMIN.has(cmd)) out.admin.push(fila)
    else {
      const id = Object.keys(CATEGORIAS).find(k =>
        CATEGORIAS[k].cmds.includes(cmd) || (CATEGORIAS[k].prefijos || []).some(p => cmd.startsWith(p))
      ) || 'extras'
      out[id].push(fila)
    }
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.cmd.localeCompare(b.cmd))

  if (!avisado) {
    avisado = true
    console.log('[catalogo] comandos en EXTRAS (revisa si alguno va en otra categoría):',
      out.extras.map(f => f.cmd).join(', ') || '(ninguno)')
  }
  return out
}

// Filas para una lista de WhatsApp: { id, title, description } con ids = comandos reales
export function filas(items, prefijo) {
  return items.map(({ cmd, desc }) => ({
    id: `${prefijo}${cmd}`,
    title: `${prefijo}${cmd}`.slice(0, 24),
    description: (desc || 'Sin descripción').slice(0, 72)
  }))
}
