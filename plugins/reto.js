import mongoose from 'mongoose';
import { Jimp } from 'jimp';
import { enviarImagenConBotones, rapido } from '../botones.js';

// Números de imagen [desde, hasta]. Aquí se agregan los demás tests.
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

// La letra 1 es la pregunta 1. Del 5 en adelante están SIN REVISAR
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

const col = n => mongoose.connection.getClient().db('SOSI-CODEX').collection('practica_' + n);
const dia = (atras = 0) => new Date(Date.now() - atras * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const azar = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const rango = ([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const siguiente = leidos => Object.keys(TESTS).map(Number).find(t => !leidos.includes(t));

// Caché en memoria de páginas ya comprimidas. El cuello real era subir
// PNGs enormes a WhatsApp en CADA envío (25 de los 27 segundos). Las
// páginas del libro son estáticas: se leen de Mongo y se comprimen UNA
// vez por página; después salen de la memoria al instante.
const ANCHO_MAX = 1000;   // suficiente para leer el texto del libro
const CALIDAD_JPEG = 80;
const cachePaginas = new Map(); // numero -> Buffer JPEG

async function comprimir(buf) {
  const img = await Jimp.read(buf);
  if (img.bitmap.width > ANCHO_MAX) img.resize({ w: ANCHO_MAX });
  return img.getBuffer('image/jpeg', { quality: CALIDAD_JPEG });
}

// Lee TODAS las páginas pedidas en UNA consulta a Mongo, las comprime y
// devuelve Buffers listos para enviar. La segunda vez que se pide una
// página no toca Mongo ni comprime: sale de la caché.
async function fotos(nums) {
  const t0 = Date.now();
  const faltan = nums.filter(n => !cachePaginas.has(n));
  if (faltan.length) {
    const c = col('paginas');
    const variantes = faltan.flatMap(n => [n, String(n), String(n).padStart(3, '0')]);
    const docs = await c.find({ _id: { $in: variantes } }).toArray();
    const mapa = new Map();
    for (const d of docs) {
      if (!d.img) continue;
      mapa.set(String(d._id).replace(/^0+(?=\d)/, ''), Buffer.isBuffer(d.img) ? d.img : d.img.buffer);
    }
    // Compresión en paralelo (una página por CPU, no en serie)
    await Promise.all(faltan.map(async n => {
      const original = mapa.get(String(n));
      if (!original) throw new Error(`Falta la página ${n} en Mongo (colección practica_paginas).`);
      try {
        cachePaginas.set(n, await comprimir(original));
      } catch {
        // Si Jimp falla con esta imagen, se usa el original sin comprimir
        cachePaginas.set(n, original);
      }
    }));
  }
  console.log(`[reto] ${nums.length} páginas listas en ${Date.now() - t0} ms (${cachePaginas.size} en caché)`);
  return nums.map(n => cachePaginas.get(n));
}

// Guarda en Mongo las claves de CLAVES
async function cargar(t) {
  if (!CLAVES[t]) return;
  await col('preguntas').deleteMany({ test: t, n: { $gt: CLAVES[t].length } });
  await col('preguntas').bulkWrite([...CLAVES[t]].map((clave, i) => ({
    updateOne: { filter: { test: t, n: i + 1 }, update: { $set: { clave, ok: true } }, upsert: true }
  })));
}

async function teoria(sock, from, t) {
  const t0 = Date.now();
  try {
    const hojas = rango(TESTS[t].teoria);
    const ultima = hojas.pop();
    const bufs = await fotos(hojas.concat(ultima));
    // Las fotos se envían EN PARALELO (antes una por una)
    await Promise.all(bufs.slice(0, -1).map(buf => sock.sendMessage(from, { image: buf })));
    const mensaje = await enviarImagenConBotones(sock, from, {
      titulo: `📘 Teoría del test ${t}`,
      cuerpo: 'Lee todas las hojas.',
      pie: 'SOSI CODEX',
      botones: [rapido('✅ Ya terminé de leer', `.reto leido ${t}`)],
      imagenBuffer: bufs[bufs.length - 1]
    });
    console.log(`[reto] teoría del test ${t} enviada en ${Date.now() - t0} ms`);
    return mensaje;
  } catch (e) {
    return sock.sendMessage(from, { text: `⚠️ ${e.message} Usa *.reto check* para ver qué falta.` });
  }
}

async function preguntar(sock, from, clave, hoja) {
  const [t, n] = clave.split('-').map(Number);
  const hojas = rango(TESTS[t].test);
  const total = await col('preguntas').countDocuments({ test: t });
  // Sin número de hoja, se calcula una aproximada
  const i = Number.isInteger(hoja) ? hoja % hojas.length : Math.floor((n - 1) * hojas.length / total);
  let imagen;
  try {
    imagen = (await fotos([hojas[i]]))[0];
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
    // En grupo el avance es del grupo: cualquiera puede responder
    const quien = String(from).endsWith('@g.us') ? from : sender;
    const id = String(quien).split('@')[0].split(':')[0];
    const [sub, a, b] = (args || []).map(x => String(x).toLowerCase());
    const say = text => sock.sendMessage(from, { text }, { quoted: msg });
    const usuarios = col('usuarios');

    await usuarios.updateOne({ _id: id }, { $setOnInsert: { leidos: [], bien: [], cola: [], racha: 0 } }, { upsert: true });
    let u = await usuarios.findOne({ _id: id });
    // Usuarios antiguos pueden no tener estas listas
    u.leidos = u.leidos || [];
    u.bien = u.bien || [];
    u.cola = u.cola || [];

    // .reto check: diagnostica qué falta en Mongo
    if (sub === 'check') {
      const docs = await col('paginas').find({}, { projection: { _id: 1 } }).toArray();
      const tienen = new Set(docs.map(d => String(d._id).replace(/^0+(?=\d)/, '')));
      const lineas = [];
      for (const t of Object.keys(CLAVES)) await cargar(Number(t));
      for (const [t, x] of Object.entries(TESTS)) {
        const faltan = [...rango(x.teoria), ...rango(x.test)].filter(n => !tienen.has(String(n)));
        const qs = await col('preguntas').countDocuments({ test: Number(t), ok: true });
        lineas.push(`Test ${t}: ${qs} preguntas, ${faltan.length ? `faltan páginas ${faltan.join(', ')}` : 'páginas OK'}`);
      }
      return say(`🔎 Material en Mongo\n${lineas.join('\n')}`);
    }

    // .reto 1 -> teoría
    if (TESTS[sub]) return teoria(sock, from, Number(sub));

    // .reto sig -> teoría del siguiente test sin leer
    if (sub === 'sig') {
      const t = siguiente(u.leidos);
      return t ? teoria(sock, from, t) : say('🎉 Ya leíste todos los tests cargados.');
    }

    if (sub === 'leido' && TESTS[a]) {
      if (u.leidos.includes(Number(a))) {
        return u.cola.length ? preguntar(sock, from, u.cola[0]) : say('Ese test ya lo hiciste. Usa *.reto sig*');
      }
      await cargar(Number(a));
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
      if (!r.modifiedCount) return say('⏳ Esa pregunta ya fue respondida o no está activa. Usa *.reto*');
      const [t, n] = a.split('-').map(Number);
      const q = await col('preguntas').findOne({ test: t, n });
      if (!q?.clave) return say('❌ No encontré la clave de esa pregunta en Mongo.');
      const ok = b === q.clave.toLowerCase();
      await usuarios.updateOne({ _id: id }, ok ? { $addToSet: { bien: a } } : { $set: { falto: true } });
      const aviso = t > 4 ? '\n⚠️ Clave sin revisar: compárala con el libro.' : '';
      const resultado = (ok ? '✅ ¡Correcto!' : `❌ Era la *${q.clave}*.`) + aviso;
      if (String(from).endsWith('@g.us')) {
        // En grupo solo se reacciona: no se envía mensaje ni se revela la clave
        await sock.sendMessage(from, { react: { text: ok ? '✅' : '❌', key: msg.key } });
      } else {
        await say(resultado);
      }
      u = await usuarios.findOne({ _id: id });
      u.cola = u.cola || [];
      if (u.cola.length) return preguntar(sock, from, u.cola[0]);
      if (u.ultimo !== dia()) {
        u.racha = u.ultimo === dia(1) ? u.racha + 1 : 1;
        await usuarios.updateOne({ _id: id }, { $set: { racha: u.racha, ultimo: dia() } });
      }
      await say(`🏁 Terminado. 🔥 Racha: ${u.racha} día(s).`);
      const prox = siguiente(u.leidos || []);
      return prox ? teoria(sock, from, prox) : null;
    }

    // .reto -> reto diario
    if (u.cola.length && !u.dia) return preguntar(sock, from, u.cola[0]);
    if (!u.leidos.length) return teoria(sock, from, siguiente([]));
    if (u.dia === dia()) {
      return u.cola.length ? preguntar(sock, from, u.cola[0]) : say(`Ya cumpliste hoy. 🔥 Racha: ${u.racha}\nPara avanzar: *.reto sig*`);
    }
    const castigo = u.dia && (u.falto || u.cola.length) ? azar(2, 5) : 0;
    const libres = (await col('preguntas').find({ ok: true, test: { $in: u.leidos } }).toArray())
      .map(q => `${q.test}-${q.n}`)
      .filter(k => !u.bien.includes(k));
    if (!libres.length) return say('🎉 Ya resolviste todo. Usa *.reto sig*');
    const cola = libres.sort(() => Math.random() - 0.5).slice(0, azar(1, 10) + castigo);
    await usuarios.updateOne({ _id: id }, { $set: { cola, dia: dia(), falto: false } });
    await say(`📚 Reto de hoy: ${cola.length} preguntas`);
    return preguntar(sock, from, cola[0]);
  }
};
