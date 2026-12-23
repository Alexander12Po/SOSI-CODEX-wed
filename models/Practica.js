import mongoose from 'mongoose';

// Práctica psicométrica diaria: configuración global (una sola).
const practicaSchema = new mongoose.Schema({
    clave: { type: String, default: 'global', unique: true },

    // Dueño de la práctica (número sin @s.whatsapp.net)
    numero: { type: String, default: '' },

    // Páginas totales detectadas del PDF (ej. 146)
    totalPaginas: { type: Number, default: 0 },

    // Clave de respuestas por página: { "1": "B", "2": "C", ... }
    respuestas: { type: Map, of: String, default: {} },

    // Páginas ya practicadas y su resultado: { "1": "bien", "3": "mal" }
    hechas: { type: Map, of: String, default: {} },

    // Preguntas extra acumuladas por castigo (2-5 por fallo o día perdido)
    extrasPendientes: { type: Number, default: 0 },

    // Racha de días cumplidos
    racha: { type: Number, default: 0 },

    // Fecha de la última sesión cumplida (yyyy-mm-dd hora de Lima)
    ultimoDiaCumplido: { type: String, default: '' },

    // Fecha (yyyy-mm-dd) del último día con envío, para saber si ya se envió hoy
    ultimoEnvio: { type: String, default: '' },

    // Cuántos recordatorios se mandaron hoy
    recordatoriosHoy: { type: Number, default: 0 },

    // Última vez que se mandó un recordatorio (para espaciarlos)
    ultimoRecordatorioAt: { type: Date },

    // Hora del envío diario en Lima (0-23). Por defecto 8am
    horaEnvio: { type: Number, default: 8 },

    // Preguntas de la sesión activa: [{ pagina, respondida }]
    sesionActiva: [{
        pagina: Number,
        respondida: { type: String, default: '' } // '', 'bien', 'mal'
    }]
});

export default mongoose.model('Practica', practicaSchema);
