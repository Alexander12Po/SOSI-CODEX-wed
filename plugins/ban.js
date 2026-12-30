import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export default {
    command: ['ban'],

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

        try {
            const { stdout } = await execFileAsync(
                'python3',
                ['ultimate_test.py', number],
                { timeout: 30000 }
            );

            await sock.sendMessage(from, {
                text: stdout || '✅ Python ejecutado.'
            }, { quoted: msg });

        } catch (error) {
            console.error('Error Python:', error);

            await sock.sendMessage(from, {
                text: '❌ Error ejecutando Python. Revisa los logs de Render.'
            }, { quoted: msg });
        }
    }
};