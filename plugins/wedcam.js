// plugins/webcam.js
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuración de multer para recibir archivos
const upload = multer({ dest: 'uploads/' });

// Mapa para guardar la relación: capture_id -> chat_id
const captureSessions = new Map();

// Servidor Express para recibir las fotos/videos
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Endpoint para que la página web envíe las fotos/videos
app.post('/api/webcam/upload', upload.single('file'), async (req, res) => {
  try {
    const { capture_id, type } = req.body;
    const file = req.file;

    if (!capture_id || !file) {
      return res.status(400).json({ error: 'Falta capture_id o archivo' });
    }

    const chatId = captureSessions.get(capture_id);
    if (!chatId) {
      return res.status(404).json({ error: 'Sesión no encontrada' });
    }

    // Leer el archivo
    const fileBuffer = fs.readFileSync(file.path);

    // Enviar según el tipo
    if (type === 'video') {
      await global.sock.sendMessage(chatId, {
        video: fileBuffer,
        caption: '📹 Video capturado'
      });
    } else {
      await global.sock.sendMessage(chatId, {
        image: fileBuffer,
        caption: '📸 Foto capturada'
      });
    }

    // Eliminar el archivo temporal
    fs.unlinkSync(file.path);

    res.json({ success: true });
  } catch (error) {
    console.error('Error en webhook webcam:', error);
    res.status(500).json({ error: error.message });
  }
});

// Iniciar servidor en puerto 3001
const PORT = 3001;
app.listen(PORT, () => {
  console.log(`🌐 Servidor webcam escuchando en puerto ${PORT}`);
});

export default {
  command: ['webcam', 'cam'],
  cost: 0,
  exec: async ({ sock, msg, from, args, sender }) => {
    // Guardar la sesión: capture_id -> chat_id
    const captureId = args[0];
    if (!captureId) {
      await sock.sendMessage(from, { text: '⚠️ Uso: .webcam <capture_id>' }, { quoted: msg });
      return false;
    }

    captureSessions.set(captureId, from);
    await sock.sendMessage(from, { text: `✅ Sesión activada para capture_id: ${captureId}` }, { quoted: msg });
    return false;
  }
};

export { captureSessions };