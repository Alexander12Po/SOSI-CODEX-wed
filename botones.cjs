// botones.cjs: fachada CommonJS del sistema de botones interactivos de SOSI CODEX.
// Delega en botones-core.js (misma implementación que botones.js) para que ambos
// wrappers sean siempre idénticos y no se desincronicen.
const core = require('./botones-core.js')
const { normalizeMessageContent } = require('@whiskeysockets/baileys')

module.exports = {
  rapido: core.rapido,
  enlace: core.enlace,
  copiar: core.copiar,
  lista: core.lista,
  enviarBotones: core.enviarBotones,
  enviarImagenConBotones: core.enviarImagenConBotones,
  // Wrapper con la firma histórica: leerBoton(message)
  leerBoton: (message) => core.leerBoton(message, normalizeMessageContent)
}
