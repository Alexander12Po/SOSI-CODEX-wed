// webcam.js - Servidor web para captura de cámara
import express from 'express';
import multer from 'multer';
import fs from 'fs';

const app = express();
const upload = multer({ dest: 'uploads/' });

// Crear carpeta uploads si no existe
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

// Mapa de sesiones: capture_id -> { chatId, sock }
const captureSessions = new Map();

// Función para registrar una sesión desde el bot
export function registrarSesionWebcam(captureId, chatId, sock) {
  captureSessions.set(captureId, { chatId, sock });
  console.log(`📸 Sesión webcam registrada: ${captureId} -> ${chatId}`);
  
  // Auto-expirar sesión después de 30 minutos
  setTimeout(() => {
    captureSessions.delete(captureId);
    console.log(`⏰ Sesión expirada: ${captureId}`);
  }, 30 * 60 * 1000);
}

// Función para obtener la URL pública
export function getWebcamUrl() {
  return process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`;
}

// Ruta principal
app.get('/', (req, res) => {
  res.send('✅ Servidor de captura SOSI CODEX activo');
});

// Ruta de la página de captura
app.get('/capture/:captureId', (req, res) => {
  const { captureId } = req.params;
  
  if (!captureSessions.has(captureId)) {
    return res.status(404).send('❌ Sesión no válida o expirada. Pide un nuevo enlace desde el bot.');
  }

  const html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>📸 Captura SOSI CODEX</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; 
            background: #0a0a0a; 
            color: #fff; 
            text-align: center; 
            padding: 20px;
            min-height: 100vh;
        }
        h1 { color: #00ff88; margin-bottom: 20px; font-size: 24px; }
        video { 
            width: 100%; 
            max-width: 500px; 
            border-radius: 15px; 
            border: 2px solid #00ff88;
            margin-bottom: 20px;
        }
        .btn-group { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-bottom: 20px; }
        button { 
            padding: 15px 25px; 
            font-size: 16px; 
            border: none; 
            border-radius: 10px; 
            cursor: pointer; 
            font-weight: bold;
            transition: transform 0.2s;
        }
        button:active { transform: scale(0.95); }
        .btn-photo { background: #00ff88; color: #000; }
        .btn-video { background: #ff4444; color: #fff; }
        .btn-stop { background: #666; color: #fff; }
        #status { 
            margin-top: 20px; 
            padding: 15px; 
            border-radius: 10px; 
            background: #1a1a1a;
            min-height: 50px;
        }
        .success { color: #00ff88; }
        .error { color: #ff4444; }
    </style>
</head>
<body>
    <h1>📸 SOSI CODEX - Captura</h1>
    <video id="video" autoplay playsinline muted></video>
    <div class="btn-group">
        <button class="btn-photo" onclick="takePhoto()">📷 Foto</button>
        <button class="btn-video" onclick="startRecording()" id="recBtn">🎥 Grabar</button>
        <button class="btn-stop" onclick="stopRecording()" id="stopBtn" disabled>⏹️ Parar</button>
    </div>
    <div id="status">Iniciando cámara...</div>

    <script>
        const captureId = "${captureId}";
        let stream, mediaRecorder, recordedChunks = [];

        async function initCamera() {
            try {
                stream = await navigator.mediaDevices.getUserMedia({ 
                    video: { facingMode: 'user', width: { ideal: 1280 } }, 
                    audio: true 
                });
                document.getElementById('video').srcObject = stream;
                document.getElementById('status').innerHTML = '<span class="success">✅ Cámara lista</span>';
            } catch (err) {
                document.getElementById('status').innerHTML = '<span class="error">❌ Error: ' + err.message + '</span>';
            }
        }

        async function sendFile(blob, filename, type) {
            const formData = new FormData();
            formData.append('file', blob, filename);
            formData.append('capture_id', captureId);
            formData.append('type', type);

            try {
                document.getElementById('status').innerHTML = '⏳ Enviando...';
                const response = await fetch('/upload', { method: 'POST', body: formData });
                const result = await response.json();
                document.getElementById('status').innerHTML = result.success 
                    ? '<span class="success">✅ Enviado correctamente</span>' 
                    : '<span class="error">❌ Error: ' + result.error + '</span>';
            } catch (err) {
                document.getElementById('status').innerHTML = '<span class="error">❌ ' + err.message + '</span>';
            }
        }

        async function takePhoto() {
            const video = document.getElementById('video');
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            canvas.getContext('2d').drawImage(video, 0, 0);
            
            canvas.toBlob((blob) => {
                if (blob) sendFile(blob, 'photo.jpg', 'photo');
            }, 'image/jpeg', 0.9);
        }

        function startRecording() {
            recordedChunks = [];
            mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
            
            mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) recordedChunks.push(e.data);
            };

            mediaRecorder.onstop = () => {
                const blob = new Blob(recordedChunks, { type: 'video/webm' });
                sendFile(blob, 'video.webm', 'video');
            };

            mediaRecorder.start();
            document.getElementById('stopBtn').disabled = false;
            document.getElementById('recBtn').disabled = true;
            document.getElementById('status').innerHTML = '<span class="error">🔴 Grabando...</span>';
        }

        function stopRecording() {
            if (mediaRecorder && mediaRecorder.state !== 'inactive') {
                mediaRecorder.stop();
                document.getElementById('stopBtn').disabled = true;
                document.getElementById('recBtn').disabled = false;
                document.getElementById('status').innerHTML = '⏳ Procesando video...';
            }
        }

        initCamera();
    </script>
</body>
</html>`;
  
  res.send(html);
});

// Endpoint para recibir archivos desde la página web
app.post('/upload', upload.single('file'), async (req, res) => {
  try {
    const { capture_id, type } = req.body;
    const file = req.file;

    if (!capture_id || !file) {
      return res.status(400).json({ error: 'Faltan datos' });
    }

    const session = captureSessions.get(capture_id);
    if (!session) {
      return res.status(404).json({ error: 'Sesión no encontrada o expirada' });
    }

    const { chatId, sock } = session;
    const fileBuffer = fs.readFileSync(file.path);
    const fileExt = file.originalname.toLowerCase();

    // Detectar tipo real
    const esVideo = type === 'video' || fileExt.endsWith('.webm') || fileExt.endsWith('.mp4');

    if (esVideo) {
      await sock.sendMessage(chatId, {
        video: fileBuffer,
        mimetype: 'video/mp4',
        caption: '🎥 *Video capturado*\n📸 SOSI CODEX'
      });
    } else {
      await sock.sendMessage(chatId, {
        image: fileBuffer,
        caption: '📸 *Foto capturada*\n📸 SOSI CODEX'
      });
    }

    // Limpiar archivo temporal
    fs.unlinkSync(file.path);
    console.log(`✅ Archivo enviado a WhatsApp: ${chatId}`);

    res.json({ success: true });
  } catch (error) {
    console.error('❌ Error en upload:', error);
    res.status(500).json({ error: error.message });
  }
});

// Exportar la app
export { app as webcamApp, captureSessions };