import mongoose from 'mongoose';
import { enviarImagenConBotones, rapido } from '../botones.js';

// Números de imagen [desde, hasta]. Aquí se agregan los demás tests.
const TESTS = {
  1: { teoria: [5, 12], test: [13, 16] }
};

const col = n => mongoose.connection.getClient().db('SOSI-CODEX').collection('practica_' + n);
const dia = (atras = 0) => new Date(Date.now() - atras * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const azar = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const rango = ([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// La página puede estar guardada con _id numérico, como texto o con ceros
// a la izquierda ("5", "005"). Se prueban las variantes antes de fallar.
async function foto(n) {
  const c = col('paginas');
  const variantes = [n, String(n), String(n).padStart(3, '0')];
  for (const id of variantes) {
    const doc = await c.findOne({ _id: id });
    if (doc?.img) {
      const img = doc.img;
      return Buffer.isBuffer(img) ? img : img.buffer;
    }
  }
  throw new Error(`Falta la página ${n} en Mongo (colección practica_paginas).`);
}

async function preguntar(sock, from, clave, hoja) {
  const [t, n] = clave.split('-').map(Number);
  const hojas = rango(TESTS[t].test);
  const total = await col('preguntas').countDocuments({ test: t });
  // Sin número de hoja, se calcula una aproximada
  const i = Number.isInteger(hoja) ? hoja % hojas.length : Math.floor((n - 1) * hojas.length / total);
  let imagen;
  try {
    imagen = await foto(hojas[i]);
  } catch (e) {
    return sock.sendMessage(from, { text: `⚠️ ${e.message} Usa *.reto check* para ver qué falta.` });
  }
  const botones = ['A', 'B', 'C', 'D', 'E'].map(l => rapido(l, `.reto r ${clave} ${l}`));
  botones.push(rapido('📄 Otra hoja', `.reto hoja ${i + 1}`));
  return enviarImagenConBotones(sock, from, {
    titulo: `Test ${t} · Pregunta ${n}`,
    cuerpo: `Hoja ${i + 1}/${hojas.length}. Toca tu respuesta:`,
    pie: 'SOSI CODEX',
    botones,
    imagenBuffer: imagen
  });
}

export default {
  command: ['reto'],
  description: 'Teoría, test y reto diario',
  exec: async ({ sock, msg, from, args, sender }) => {
    const id = String(sender).split('@')[0].split(':')[0];
    const [sub, a, b] = (args || []).map(x => String(x).toLowerCase());
    const say = text => sock.sendMessage(from, { text }, { quoted: msg });
    const usuarios = col('usuarios');

    await usuarios.updateOne({ _id: id }, { $setOnInsert: { leidos: [], bien: [], cola: [], racha: 0 } }, { upsert: true });
    let u = await usuarios.findOne({ _id: id });
    // Usuarios antiguos pueden no tener estas listas
    u.leidos = u.leidos || [];
    u.bien = u.bien || [];
    u.cola = u.cola || [];

    // .reto check: diagnostica si las imágenes del material están en Mongo
    if (sub === 'check') {
      const docs = await col('paginas').find({}, { projection: { _id: 1 } }).toArray();
      if (!docs.length) return say('❌ La colección practica_paginas está VACÍA: las imágenes del Drive no se subieron a Mongo. Usa *.reto check* de nuevo después de subirlas.');
      const tienen = new Set(docs.map(d => String(d._id).replace(/^0+(?=\d)/, '')));
      const necesarias = [...rango(TESTS[1].teoria), ...rango(TESTS[1].test)].map(String);
      const faltan = necesarias.filter(n => !tienen.has(n));
      return say(`🔎 Material en Mongo: ${docs.length} página(s).\n${faltan.length ? `❌ Faltan páginas: ${faltan.join(', ')}` : '✅ Todas las páginas del test 1 están disponibles.'}`);
    }

    // .reto 1 -> teoría
    if (TESTS[sub]) {
      const hojas = rango(TESTS[sub].teoria);
      const ultima = hojas.pop();
      for (const n of hojas) {
        try {
          await sock.sendMessage(from, { image: await foto(n) });
        } catch (e) {
          return say(`⚠️ ${e.message} Usa *.reto check* para ver qué falta.`);
        }
      }
      let imagenUltima;
      try {
        imagenUltima = await foto(ultima);
      } catch (e) {
        return say(`⚠️ ${e.message} Usa *.reto check* para ver qué falta.`);
      }
      return enviarImagenConBotones(sock, from, {
        titulo: `📘 Teoría del test ${sub}`,
        cuerpo: 'Lee todas las hojas.',
        pie: 'SOSI CODEX',
        botones: [rapido('✅ Ya terminé de leer', `.reto leido ${sub}`)],
        imagenBuffer: imagenUltima
      });
    }

    if (sub === 'leido' && TESTS[a]) {
      if (u.leidos.includes(Number(a))) {
        return u.cola.length ? preguntar(sock, from, u.cola[0]) : say('Ese test ya lo hiciste. Usa *.reto*');
      }
      const qs = await col('preguntas').find({ test: Number(a), ok: true }).sort({ n: 1 }).toArray();
      const cola = qs.map(q => `${q.test}-${q.n}`);
      if (!cola.length) return say('❌ No hay preguntas cargadas para ese test en Mongo (colección practica_preguntas).');
      await usuarios.updateOne({ _id: id }, { $addToSet: { leidos: Number(a) }, $set: { cola } });
      return preguntar(sock, from, cola[0]);
    }

    if (sub === 'hoja') return u.cola.length ? preguntar(sock, from, u.cola[0], Number(a)) : null;

    if (sub === 'r') {
      // Solo vale el primer clic
      const r = await usuarios.updateOne({ _id: id, 'cola.0': a }, { $pop: { cola: -1 } });
      if (!r.modifiedCount) return;
      const [t, n] = a.split('-').map(Number);
      const q = await col('preguntas').findOne({ test: t, n });
      if (!q?.clave) return say('❌ No encontré la clave de esa pregunta en Mongo.');
      const ok = b === q.clave.toLowerCase();
      await usuarios.updateOne({ _id: id }, ok ? { $addToSet: { bien: a } } : { $set: { falto: true } });
      await say(ok ? '✅ ¡Correcto!' : `❌ Era la *${q.clave}*.`);
      u = await usuarios.findOne({ _id: id });
      u.cola = u.cola || [];
      if (u.cola.length) return preguntar(sock, from, u.cola[0]);
      if (u.ultimo !== dia()) {
        u.racha = u.ultimo === dia(1) ? u.racha + 1 : 1;
        await usuarios.updateOne({ _id: id }, { $set: { racha: u.racha, ultimo: dia() } });
      }
      return say(`🏁 Terminado. 🔥 Racha: ${u.racha} día(s).`);
    }

    // .reto -> reto diario
    if (!u.leidos.length) return say('Empieza con *.reto 1*');
    if (u.dia === dia()) {
      return u.cola.length ? preguntar(sock, from, u.cola[0]) : say(`Ya cumpliste hoy. 🔥 Racha: ${u.racha}`);
    }
    const castigo = u.dia && (u.falto || u.cola.length) ? azar(2, 5) : 0;
    const libres = (await col('preguntas').find({ ok: true, test: { $in: u.leidos } }).toArray())
      .map(q => `${q.test}-${q.n}`)
      .filter(k => !u.bien.includes(k));
    if (!libres.length) return say('🎉 Ya resolviste todo. Lee otro test.');
    const cola = libres.sort(() => Math.random() - 0.5).slice(0, azar(1, 10) + castigo);
    await usuarios.updateOne({ _id: id }, { $set: { cola, dia: dia(), falto: false } });
    await say(`📚 Reto de hoy: ${cola.length} preguntas`);
    return preguntar(sock, from, cola[0]);
  }
};
