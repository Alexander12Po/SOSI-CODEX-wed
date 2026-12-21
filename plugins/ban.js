export default {
    command: ['ban'],
    description: 'Prueba de conexión',

    exec: async ({ sock, from, msg, args }) => {
        const number = args[0];

        if (!number) {
            return sock.sendMessage(from, {
                text: '❌ Uso: .ban +519XXXXXXXX'
            }, { quoted: msg });
        }

        if (!/^\+?\d{10,15}$/.test(number)) {
            return sock.sendMessage(from, {
                text: '❌ Número inválido.'
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            text: '✅ Comando .ban reconocido. El plugin funciona.'
        }, { quoted: msg });
    }
};