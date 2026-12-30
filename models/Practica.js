import mongoose from 'mongoose';

// Práctica psicotécnica por TESTS (libro de 374 páginas): una sola configuración global.
const practicaSchema = new mongoose.Schema({
    clave: { type: String, default: 'global', unique: true },

    // Dueño de la práctica (número sin @s.whatsapp.net)
    numero: { type: String, default: '' },

    // Tests del libro, armados desde indice.json:
    // [{ id: 1, titulo: 'Test 1', paginas: '001-004',
    //    pagInicio: 1, pagFin: 4, pagExplicacion: 1,
    //    claves: { '1': 'B', '2': 'C' } (clave por NÚMERO de pregunta, no por página),
    //    preguntaInicio: { '1': 3 } (número de pregunta global al iniciar cada página) }]
    tests: [{
        id: Number,
        titulo: String,
        paginas: String,          // etiqueta legible, ej. "001-004"
        pagInicio: Number,
        pagFin: Number,
        pagExplicacion: Number,   // página donde empieza la explicación (primera del test)
        claves: { type: Map, of: String }, // "número de pregunta" -> letra
        preguntaInicio: { type: Map, of: Number } // página -> número de pregunta global al entrar
    }],

    // Preguntas ya respondidas: "testId-numeroPregunta" -> 'bien' | 'mal'
    hechas: { type: Map, of: String, default: {} },

    // Test en lectura (modo guiado): se marca "leído" al tocar el botón
    testLeyendo: { type: Number, default: 0 }, // 0 = no está leyendo ninguno
    testLeidos: { type: [Number], default: [] },

    // Reto diario: sesión activa de preguntas de tests YA LEÍDOS
    // [{ testId, numero (número de pregunta dentro del test), pagina (imagen a mostrar), respondida }]
    sesionActiva: [{
        testId: Number,
        numero: Number,
        pagina: Number,
        respondida: { type: String, default: '' } // '', 'bien', 'mal'
    }],

    // 'reto' (reto diario, afecta racha/castigos) o 'test' (sesión de un test)
    sesionTipo: { type: String, default: '' },

    // Preguntas extra acumuladas por castigo (2-5 por fallo o día perdido)
    extrasPendientes: { type: Number, default: 0 },

    // Racha de días cumplidos
    racha: { type: Number, default: 0 },

    // Fecha (yyyy-mm-dd) del último día cumplido y del último envío (hora de Lima)
    ultimoDiaCumplido: { type: String, default: '' },
    ultimoEnvio: { type: String, default: '' },

    // Cuántos recordatorios se mandaron hoy y cuándo fue el último
    recordatoriosHoy: { type: Number, default: 0 },
    ultimoRecordatorioAt: { type: Date },

    // Hora del envío diario en Lima (0-23). Por defecto 8am
    horaEnvio: { type: Number, default: 8 }
});

export default mongoose.model('Practica', practicaSchema);
