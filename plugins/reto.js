import mongoose from 'mongoose';
import { Jimp } from 'jimp';
import { enviarImagenConBotones, rapido } from '../botones.js';

// Solo se usan preguntas con ok:true en practica_preguntas.
// Las páginas y respuestas de otros tests se agregan en Mongo cuando estén revisadas.
const TESTS = {
  1: { teoria: [5, 12], test: [13, 16] },
  2: { teoria: [22, 26], test: [27, 30] },
  3: { teoria: [39, 44], test: [45, 48] },
  4: { teoria: [56, 66], test: [67, 69] },
  5: { teoria: [73, 76], test: [77, 79] },
  6: { teoria: [90, 93], test: [94, 98] },
  7: { teoria: [107, 114], test: [115, 117] },
  8: { teoria: [124, 130], test: [131, 133] },
  9: { teoria: [141, 145], test: [146, 150] },
  10: { teoria: [158, 165], test: [166, 169] },
  11: { teoria: [175, 179], test: [180, 182] },
  12: { teoria: [192, 195], test: [196, 200] },
  13: { teoria: [209, 212], test: [213, 217] },
  14: { teoria: [226, 235], test: [236, 239] },
  15: { teoria: [243, 252], test: [253, 255] },
  16: { teoria: [260, 263], test: [264, 269] },
  17: { teoria: [277, 280], test: [281, 285] },
  18: { teoria: [294, 296], test: [297, 301] },
  19: { teoria: [311, 312], test: [313, 320] },
  20: { teoria: [328, 333], test: [334, 337] },
  21: { teoria: [345, 353], test: [354, 357] }
};

const CLAVES = {
  2: 'DCACDDADEBCEADBCBCDEEDEADDCEBDECACE',
  3: 'CDEACDAEEDECCCDADDACBDDDECDBBABCDBCE',
  4: 'CBEDADECAABDEADAED',
  5: 'CBBCCBDDCECBBDBACBEADBCDDDDDDBDBABBEDADCDCCCC',
  6: 'DEBBDACEEBBDACDCBDCAEDBAEBDBDCDAAEDCDBEC',
  7: 'CBBADAAAAEDAECBCCBADDDBCBBBACEEBCB',
  8: 'CABCBCCCCEEBEDDCDCDCD',
  9: 'BACCDEADBCDEDAEADBBBCDEA',
  10: 'CDDCACBEBDEDCDDADEA',
  11: 'DACECDBCEABEDD',
  12: 'BDEACDBDDCACABAECBCCDA',
  13: 'CBADECDDBCAEBEDCBCBABEDCDAEE',
  14: 'ABCBABBACBCBCBACBAC',
  15: 'CACEDACDEABAADBBDE',
  16: 'BDABCCDBBBCECACCCCCDBBBDBCBA',
  17: 'AEDCBDCCDACEADAEDBCEEDADED',
  18: 'CBBCDACCCAAABCBDCBEED',
  20: 'CDCBEEDECDEECCBDDBEDBBDEACDBACCCDCBDC',
  21: 'CCACCBBABDBBDBCAADCBDCD'
};

const col = (n) => mongoose.connection.getClient().db('SOSI-CODEX').collection(`practica_${n}`);
const dia = (atras = 0) => new Date(Date.now() - atras * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const azar = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const rango = ([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const siguiente = (leidos) => Object.keys(TESTS).map(Number).find((t) => !leidos.includes(t));

const ANCHO_MAX = 1000;
const CALIDAD_JPEG = 80;
const cachePaginas = new Map();

function aBuffer(valor) {
  if (!valor) return null;
  if (Buffer.isBuffer(valor)) return valor;
  if (valor instanceof Uint8Array) return Buffer.from(valor);
  if (valor.type === 'Buffer' && Array.isArray(valor.data)) return Buffer.from(valor.data);
  if (Buffer.isBuffer(valor.buffer)) return valor.buffer;
  if (valor.buffer instanceof ArrayBuffer) return Buffer.from(valor.buffer, valor.byteOffset || 0, valor.byteLength || valor.buffer.byteLength);
  if (typeof valor === 'string') return Buffer.from(valor, 'base64');
  return null;
}

async function comprimir(buf) {
  const img = await Jimp.read(buf);
  if (img.bitmap.width > ANCHO_MAX) img.resize({ w: ANCHO_MAX });
  return img.getBuffer('image/jpeg', { quality: CALIDAD_JPEG });
}

async function fotos(nums) {
  const faltan = nums.filter((n) => !cachePaginas.has(n));
  if (faltan.length) {
    const docs = await col('paginas').find({
      _id: { $in: faltan.flatMap((n) => [n, String(n), String(n).padStart(3, '0')]) }
    }).toArray();
    const mapa = new Map();
    for (const doc of docs) {
      const buffer = aBuffer(doc.img);
      if (buffer) mapa.set(String(doc._id).replace(/^0+(?=\d)/, ''), buffer);
    }
    for (const numero of faltan) {
      const original = mapa.get(String(numero));
      if (!original) throw new Error(`Falta la página ${numero} en Mongo. Sube p-${String(numero).padStart(3, '0')}.jpg a practica_paginas.`);
      try {
        cachePaginas.set(numero, await comprimir(original));
      } catch {
        cachePaginas.set(numero, original);
      }
    }
  }
  return nums.map((n) => cachePaginas.get(n));
}

async function cargar(t) {
  if (!CLAVES[t]) return;
  await col('preguntas').deleteMany({ test: t, n: { $gt: CLAVES[t].length } });
  await col('preguntas').bulkWrite([...CLAVES[t]].map((clave, i) => ({
    updateOne: {
      filter: { test: t, n: i + 1 },
      update: { $set: { clave, ok: true } },
      upsert: true
    }
  })));
}

async function teoria(sock, from, testId) {
  try {
    const hojas = rango(TESTS[testId].teoria);
    const ultima = hojas.pop();
    const bufs = await fotos(hojas.concat(ultima));
    for (const buffer of bufs.slice(0, -1)) {
      await sock.sendMessage(from, { image: buffer });
    }
    return enviarImagenConBotones(sock, from, {
      titulo: `Teoría del test ${testId}`,
      cuerpo: 'Lee todas las hojas. No enviaré el solucionario antes de tus respuestas.',
      pie: 'SOSI CODEX',
      botones: [rapido('Ya terminé de leer', `.reto leido ${testId}`)],
      imagenBuffer: bufs[bufs.length - 1]
    });
  } catch (error) {
    return sock.sendMessage(from, { text: `No pude cargar la teoría: ${error.message}\nUsa *.reto check* para revisar qué página falta.` });
  }
}

async function preguntar(sock, from, clave, hoja) {
  const [testId, numero] = clave.split('-').map(Number);
  const hojas = rango(TESTS[testId].test);
  const total = await col('preguntas').countDocuments({ test: testId, ok: true });
  if (!total) return sock.sendMessage(from, { text: `No hay preguntas ok:true cargadas para el test ${testId}.` });
  const indice = Number.isInteger(hoja) ? hoja % hojas.length : Math.floor((numero - 1) * hojas.length / total);
  let imagen;
  try {
    imagen = (await fotos([hojas[indice]]))[0];
  } catch (error) {
    return sock.sendMessage(from, { text: `No pude cargar la imagen: ${error.message}` });
  }
  const botones = ['A', 'B', 'C', 'D', 'E'].map((letra) => rapido(letra, `.reto r ${clave} ${letra}`));
  botones.push(rapido('Otra hoja', `.reto hoja ${indice + 1}`));
  return enviarImagenConBotones(sock, from, {
    titulo: `Test ${testId} · Pregunta ${numero}`,
    cuerpo: `Hoja ${indice + 1}/${hojas.length}. Elige una respuesta:`,
    pie: 'SOSI CODEX',
    botones,
    imagenBuffer: imagen
  });
}

export default {
  command: ['reto'],
  description: 'Teoría, preguntas y reto diario',
  exec: async ({ sock, msg, from, args, sender }) => {
    const quien = String(from).endsWith('@g.us') ? from : sender;
    const id = String(quien).split('@')[0].split(':')[0];
    const [sub, a, b] = (args || []).map((x) => String(x).toLowerCase());
    const say = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    const usuarios = col('usuarios');

    await usuarios.updateOne({ _id: id }, { $setOnInsert: { leidos: [], bien: [], cola: [], racha: 0 } }, { upsert: true });
    let u = await usuarios.findOne({ _id: id });
    u.leidos = u.leidos || [];
    u.bien = u.bien || [];
    u.cola = u.cola || [];

    if (sub === 'check') {
      const docs = await col('paginas').find({}, { projection: { _id: 1 } }).toArray();
      const tienen = new Set(docs.map((d) => String(d._id).replace(/^0+(?=\d)/, '')));
      const lineas = [];
      for (const testId of Object.keys(CLAVES)) await cargar(Number(testId));
      for (const [testId, datos] of Object.entries(TESTS)) {
        const faltan = [...rango(datos.teoria), ...rango(datos.test)].filter((n) => !tienen.has(String(n)));
        const preguntas = await col('preguntas').countDocuments({ test: Number(testId), ok: true });
        lineas.push(`Test ${testId}: ${preguntas} preguntas; ${faltan.length ? `faltan ${faltan.join(', ')}` : 'páginas OK'}`);
      }
      return say(`Material en Mongo\n${lineas.join('\n')}`);
    }

    if (TESTS[sub]) return teoria(sock, from, Number(sub));
    if (sub === 'sig') {
      const testId = siguiente(u.leidos);
      return testId ? teoria(sock, from, testId) : say('Ya leíste todos los tests cargados.');
    }

    if (sub === 'leido' && TESTS[a]) {
      if (u.leidos.includes(Number(a))) return u.cola.length ? preguntar(sock, from, u.cola[0]) : say('Ese test ya está leído. Usa *.reto* para el reto diario.');
      await cargar(Number(a));
      const preguntas = await col('preguntas').find({ test: Number(a), ok: true }).sort({ n: 1 }).toArray();
      const cola = preguntas.map((q) => `${q.test}-${q.n}`);
      if (!cola.length) return say('No hay preguntas ok:true cargadas para ese test.');
      await usuarios.updateOne({ _id: id }, { $addToSet: { leidos: Number(a) }, $set: { cola, falto: false } });
      return preguntar(sock, from, cola[0]);
    }

    if (sub === 'hoja') return u.cola.length ? preguntar(sock, from, u.cola[0], Number(a)) : say('No tienes una pregunta activa.');

    if (sub === 'r') {
      // La condición cola.0 hace que el primer clic sea el único válido.
      const reclamada = await usuarios.updateOne({ _id: id, 'cola.0': a }, { $pop: { cola: -1 } });
      if (!reclamada.modifiedCount) return;
      const [testId, numero] = a.split('-').map(Number);
      const pregunta = await col('preguntas').findOne({ test: testId, n: numero, ok: true });
      if (!pregunta?.clave) return say('No encontré la clave de esa pregunta.');
      const acierto = b === String(pregunta.clave).toLowerCase();
      await usuarios.updateOne({ _id: id }, acierto ? { $addToSet: { bien: a } } : { $set: { falto: true } });
      await say(acierto ? 'Correcto.' : `Incorrecto. La respuesta era ${pregunta.clave}.`);
      u = await usuarios.findOne({ _id: id });
      u.cola = u.cola || [];
      if (u.cola.length) return preguntar(sock, from, u.cola[0]);
      if (u.ultimo !== dia()) {
        const racha = u.falto ? 0 : (u.ultimo === dia(1) ? u.racha + 1 : 1);
        await usuarios.updateOne({ _id: id }, { $set: { racha, ultimo: dia() } });
        u.racha = racha;
      }
      await say(`Sesión terminada. Racha: ${u.racha} día(s).`);
      const siguienteTest = siguiente(u.leidos || []);
      return siguienteTest ? teoria(sock, from, siguienteTest) : null;
    }

    if (u.cola.length && u.dia !== dia()) {
      await usuarios.updateOne({ _id: id }, { $set: { racha: 0, falto: true } });
      u.racha = 0;
    }
    if (!u.leidos.length) return teoria(sock, from, siguiente([]));
    if (u.dia === dia()) return u.cola.length ? preguntar(sock, from, u.cola[0]) : say(`Ya cumpliste hoy. Racha: ${u.racha} día(s).`);

    const castigo = u.dia && (u.falto || u.cola.length) ? azar(2, 5) : 0;
    const libres = (await col('preguntas').find({ ok: true, test: { $in: u.leidos } }).toArray())
      .map((q) => `${q.test}-${q.n}`)
      .filter((key) => !u.bien.includes(key));
    if (!libres.length) return say('Ya resolviste todo. Usa *.reto sig* para leer otro test.');
    const cola = libres.sort(() => Math.random() - 0.5).slice(0, azar(1, 10) + castigo);
    await usuarios.updateOne({ _id: id }, { $set: { cola, dia: dia(), falto: false } });
    await say(`Reto de hoy: ${cola.length} preguntas.`);
    return preguntar(sock, from, cola[0]);
  }
};
