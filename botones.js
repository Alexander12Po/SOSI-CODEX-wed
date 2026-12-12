// botones.js: fachada ESM del sistema de botones interactivos de SOSI CODEX.
// La implementación vive en botones-core.js (compartida con botones.cjs) para que
// ambos wrappers sean siempre idénticos y no se desincronicen.
import { normalizeMessageContent } from '@whiskeysockets/baileys'

export {
  rapido,
  enlace,
  copiar,
  lista,
  enviarBotones,
  enviarImagenConBotones
} from './botones-core.js'

import { leerBoton as leerBotonCore } from './botones-core.js'

// Wrapper con la firma histórica: leerBoton(message)
export const leerBoton = (message) => leerBotonCore(message, normalizeMessageContent)
