import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

let handler = async (m, { conn, text }) => {
    if (!text) {
        return m.reply('❌ Ingresa un número. Ejemplo: .ban 9876543210');
    }

    const number = text.trim();

    try {
        const { stdout } = await execFileAsync('python3', [
            'python/ultimate_test.py',
            number
        ]);

        await m.reply(stdout || '✅ Proceso ejecutado.');
    } catch (error) {
        await m.reply('❌ Error al ejecutar Python.');
    }
};

handler.command = ['ban'];
export default handler;