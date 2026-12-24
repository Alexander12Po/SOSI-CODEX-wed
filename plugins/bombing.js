export default {
  command: ['bomb', 'bom'],
  description: 'Comando desactivado por seguridad',
  exec: async ({ sock, from, msg }) => {
    await sock.sendMessage(from, {
      text: 'Este comando está desactivado porque el envío masivo puede bloquear cuentas o molestar a otras personas.'
    }, { quoted: msg });
  }
};
