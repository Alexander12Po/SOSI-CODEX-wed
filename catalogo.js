export const CATEGORIAS = {
  usuario: {
    titulo: '👤 MI CUENTA',
    comandos: ['registrar', 'register', 'credito', 'perfil', 'perfilwa', 'pr', 'comprar']
  },
  sistema: {
    titulo: '⚙️ SISTEMA',
    comandos: ['info', 'about', 'ping', 'id', 'sosi']
  },
  ia: {
    titulo: '🧠 INTELIGENCIA ARTIFICIAL',
    comandos: ['ia', 'ai', 'chatbot', 'iaon', 'iaoff', 'sos', 'bs']
  },
  reniec: {
    titulo: '🪪 RENIEC Y PERSONAS',
    comandos: ['dni', 'dniamarillo', 'dniazul', 'dnielectronico', 'dniv', 'dnit', 'dnivel', 'dnix', 'nm', 'nmx', 'mny', 'rambi', 'nombre']
  },
  arbol: {
    titulo: '🌳 ÁRBOL GENEALÓGICO',
    comandos: ['ag', 'familia', 'arbol', 'fam', 'fam2', 'fam3', 'fam4']
  },
  facial: {
    titulo: '📸 RECONOCIMIENTO FACIAL',
    comandos: ['facial', 'rfm']
  },
  direcciones: {
    titulo: '🏠 DIRECCIONES',
    comandos: ['dir', 'direccion', 'direcciones']
  },
  vehiculos: {
    titulo: '🚗 VEHÍCULOS',
    comandos: ['placa', 'vehiculo', 'auto', 'soat', 'hsoat', 'plat', 'ficha', 'denpla']
  },
  telefonos: {
    titulo: '📱 TELÉFONOS',
    comandos: ['telp', 'telpx', 'numero', 'operador', 'nr']
  },
  sueldos: {
    titulo: '💼 SUELDOS Y TRABAJO',
    comandos: ['sueldo', 'sueldos', 'trabajo']
  },
  legal: {
    titulo: '⚖️ LEGAL',
    comandos: ['den', 'denact', 'denuncias', 'denuncia', 'fiscalia', 'rqh', 'requisitorias']
  },
  multimedia: {
    titulo: '🎨 MULTIMEDIA',
    comandos: ['cam', 'webcam', 'iqc', 'marco', 'fotoqr', 'qrfoto', 'removebg', 'rmbg', 'nobg', 'hitamin', 'negro', 'upscale', 'hd', 'enhance', 'emoji', 'reaccion', 'reaccionar', 'spamemoji']
  },
  entretenimiento: {
    titulo: '🎵 ENTRETENIMIENTO',
    comandos: ['spotify', 'spotifydl', 'sp', 'autopelis']
  },
  utilidades: {
    titulo: '🧰 UTILIDADES',
    comandos: ['sumar', 'restar', 'multiplicar', 'dividir', 'calcular', 'zip', 'descargarrepo', 'gitzip', 'bot', 'conectar', 'vincular', 'ip', 'ubicacion', 'geoip', 'pedido', 'bienvenida', 'yape', 'vv', 'viewonce', 'xf', 's2']
  },
  admin: {
    titulo: '👑 ADMINISTRACIÓN',
    comandos: ['addcredito', 'setcredito', 'listausuarios', 'usuarios', 'verusuario', 'eliminarusuarios', 'clearusers', 'purge', 'borrarusuarios', 'adminkill', 'purga', 'kill']
  },
  extras: {
    titulo: '📦 OTROS COMANDOS',
    comandos: []
  }
}

export const ORDEN_CATEGORIAS = Object.keys(CATEGORIAS)

const NAVEGACION = new Set(['menu', 'help', 'cmds', 'consultas'])
const CATEGORIAS_EXCLUIDAS = new Set(['extras'])

export function etiquetaCategoria(id) {
  return CATEGORIAS[id]?.titulo || '📦 OTROS COMANDOS'
}

export function clasificar(plugins) {
  const out = Object.fromEntries(ORDEN_CATEGORIAS.map((id) => [id, []]))

  for (const [cmd, plugin] of plugins) {
    if (NAVEGACION.has(cmd)) continue
    const fila = {
      cmd,
      desc: String(plugin?.description || '').trim() || `Ejecuta ${cmd} desde este botón`
    }
    const id = ORDEN_CATEGORIAS.find((categoria) => {
      if (CATEGORIAS_EXCLUIDAS.has(categoria)) return false
      return CATEGORIAS[categoria].comandos.includes(cmd)
    }) || 'extras'
    out[id].push(fila)
  }

  for (const id of ORDEN_CATEGORIAS) {
    out[id].sort((a, b) => a.cmd.localeCompare(b.cmd))
  }

  return out
}

export function filas(items, prefijo) {
  return items.map(({ cmd, desc }) => ({
    id: `${prefijo}${cmd}`,
    title: `${prefijo}${cmd}`.slice(0, 24),
    description: desc.slice(0, 72)
  }))
}

export function partirEnSecciones(rows, titulo, tamano = 8) {
  const secciones = []
  for (let i = 0; i < rows.length; i += tamano) {
    const numero = Math.floor(i / tamano) + 1
    const total = Math.ceil(rows.length / tamano)
    secciones.push({
      title: total > 1 ? `${titulo} ${numero}/${total}`.slice(0, 24) : titulo.slice(0, 24),
      rows: rows.slice(i, i + tamano)
    })
  }
  return secciones
}
