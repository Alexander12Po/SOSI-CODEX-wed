import mongoose from 'mongoose';

// Práctica de CULTURA GENERAL: totalmente independiente del modelo
// Practica.js (psicométrico). Las preguntas NO se guardan en Mongo: viven
// en cultura.json (raíz del proyecto). Mongo solo guarda el progreso.
const culturaSchema = new mongoose.Schema({
    clave: { type: String, default: 'global', unique: true },

    // Dueño de la práctica (número sin @s.whatsapp.net)
    numero: { type: String, default: '' },

    // Sesión activa del día: [{ n: número de la pregunta en cultura.json,
    // respondida: '' | 'bien' | 'mal' }]
    sesion: [{
        n: Number,
        respondida: { type: String, default: '' }
    }],
    sesionTipo: { type: String, default: '' }, // 'reto' | ''

    // Preguntas ya respondidas en el ciclo actual: "n" -> 'bien' | 'mal'.
    // No se repiten hasta agotar todo el banco; al agotarse, el ciclo reinicia.
    respondidas: { type: Map, of: String, default: {} },

    // Preguntas extra acumuladas por castigo (2-5 por fallo o día perdido)
    extrasPendientes: { type: Number, default: 0 },

    // Racha de días cumplidos
    racha: { type: Number, default: 0 },

    // Fecha (yyyy-mm-dd, hora de Lima) del último día cumplido y último envío
    ultimoDiaCumplido: { type: String, default: '' },
    ultimoEnvio: { type: String, default: '' },

    // Recordatorios del día
    recordatoriosHoy: { type: Number, default: 0 },
    ultimoRecordatorioAt: { type: Date },

    // Hora del envío diario en Lima (0-23). Por defecto 8am
    horaEnvio: { type: Number, default: 8 }
});

export default mongoose.model('Cultura', culturaSchema);
