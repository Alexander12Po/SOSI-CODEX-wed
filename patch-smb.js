import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const baileysSocket = path.join(__dirname, 'node_modules/@whiskeysockets/baileys/lib/Socket/socket.js');

try {
    if (!fs.existsSync(baileysSocket)) {
        console.log('⚠️ No se encontró socket.js para aplicar el parche SMB.');
    } else {
        let content = fs.readFileSync(baileysSocket, 'utf8');

        if (content.includes('Platform.ANDROID')) {
            content = content.replace(/Platform\.ANDROID/g, '10');
            fs.writeFileSync(baileysSocket, content);
            console.log('✅ Parche SMB_ANDROID aplicado: Business ahora aceptará identidad Android.');
        } else {
            console.log('ℹ️ El archivo ya está parcheado o usa otra estructura.');
        }
    }
} catch (e) {
    console.error('❌ Error aplicando parche SMB:', e.message);
}
