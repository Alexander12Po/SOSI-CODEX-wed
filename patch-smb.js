const fs = require('fs');
const path = require('path');

const baileysSocket = path.join(__dirname, 'node_modules/@whiskeysockets/baileys/lib/Socket/socket.js');

try {
    if (!fs.existsSync(baileysSocket)) {
        console.log('⚠️ No se encontró socket.js para aplicar el parche SMB.');
        return;
    }

    let content = fs.readFileSync(baileysSocket, 'utf8');

    if (content.includes('Platform.ANDROID')) {
        // Cambia Platform.ANDROID (0) por 10 (SMB_ANDROID)
        content = content.replace(/Platform\.ANDROID/g, '10');
        fs.writeFileSync(baileysSocket, content);
        console.log('✅ Parche SMB_ANDROID aplicado: Business ahora aceptará identidad Android.');
    } else {
        console.log('ℹ️ El archivo ya está parcheado o usa otra estructura.');
    }
} catch (e) {
    console.error('❌ Error aplicando parche SMB:', e.message);
}