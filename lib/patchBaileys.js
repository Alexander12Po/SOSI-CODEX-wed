// Parche en runtime para sound stickers (Baileys 7.0.0-rc14).
// Envuelve proto.Message.encode: si el mensaje trae un sticker registrado,
// lo reescribe como Message.134 { 1 { 26 { StickerMessage + campo 24 + campo 26 (AudioMessage) } } }.
// Cualquier otro mensaje se codifica exactamente igual que antes.
import { proto } from '@whiskeysockets/baileys';

const FLAG = Symbol.for('zen.soundSticker.patched');
const MAX_REGISTERED = 100;
const registry = new Map(); // sha256 (hex) del sticker -> bytes del AudioMessage

const varint = (n) => {
  const out = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
};
const tag = (num, wire) => varint((num << 3) | wire);
const lenField = (num, buf) => Buffer.concat([tag(num, 2), varint(buf.length), buf]);
const hex = (b) => Buffer.from(b).toString('hex');

// Se guarda un tiempo (no se borra al enviar) para que los reintentos de
// entrega, que vuelven a codificar el mensaje, sigan llevando el audio.
export function registerSoundSticker(stickerMessage, audioMessage) {
  const key = hex(stickerMessage.fileSha256);
  registry.set(key, Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish()));
  while (registry.size > MAX_REGISTERED) registry.delete(registry.keys().next().value);
}

function patch() {
  const M = proto.Message;
  if (M.encode[FLAG]) return;
  const original = M.encode;

  const patched = function (m, w) {
    const sha = m && m.stickerMessage && m.stickerMessage.fileSha256;
    const audio = sha ? registry.get(hex(sha)) : undefined;
    if (!audio) return original.call(this, m, w);

    const { stickerMessage, ...rest } = m;
    const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(stickerMessage).finish());
    const sticker = Buffer.concat([
      stickerBytes,
      tag(24, 0), varint(0), // campo 24 = 0
      lenField(26, audio), // campo 26 = AudioMessage
    ]);
    const futureProof = lenField(1, lenField(26, sticker)); // { message: { stickerMessage } }

    const writer = original.call(this, rest, w);
    writer.uint32((134 << 3) | 2).bytes(futureProof); // Message.audioStickerMessage = 134
    return writer;
  };

  patched[FLAG] = true;
  M.encode = patched;
}

patch();
