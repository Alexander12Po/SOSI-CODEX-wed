// plugins/cam.js
import crypto from 'crypto';
import { registrarSesionWebcam, getWebcamUrl } from '../webcam.js';

export default {
  command: ['cam', 'webcam'],
  cost: 0,
  exec: async ({ sock, msg, from, args, sender }) => {
    const captureId = crypto.randomBytes(8).toString('hex');
    
    registrarSesionWebcam(captureId, from, sock);
    
    const baseUrl = getWebcamUrl();
    const enlace = `${baseUrl}/capture/${captureId}`;
    
    const mensaje = `╔═══════════════════════════════╗
║   📸 *SOSI CODEX | CÁMARA*   ║
╚═══════════════════════════════╝

✅ Sesión creada correctamente

🔗 *Enlace de captura:*
${enlace}

📋 *Instrucciones:*
1. Abre el enlace en tu navegador
2. Permite el acceso a la cámara
3. Toma fotos 📷 o graba videos 🎥
4. Se enviarán automáticamente a este chat

⏰ *La sesión expira en 30 minutos*

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🚀 *SOSI CODEX* | Webcam Tool`;

    await sock.sendMessage(from, { text: mensaje }, { quoted: msg });
    return false;
  }
}