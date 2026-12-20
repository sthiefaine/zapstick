// Experimental wire-format adapter, isolated from the normal sticker path.
// Baileys 7.0.0-rc14 declares neither field. The official applications send a
// sticker with sound as Message field 134 (a FutureProofMessage) whose inner
// message holds the StickerMessage, itself carrying the AudioMessage in field
// 26 and a zero in field 24. WhatsApp Web builds the same wrapper when sending
// (WhiskeySockets/Baileys issue 2932, pull requests 3064 and 3105). A sticker
// sent bare, with field 26 alone, shows its sound icon on an iPhone and stays
// silent. A successful encoding is not evidence of native playback on a phone.
import {createCipheriv, createHash, createHmac} from 'node:crypto';

const INSTALLATION = Symbol.for('zapstick.sticker-audio.v2');
const AUDIO_TAG = (26 << 3) | 2, PREMIUM_TAG = 24 << 3;
const ENVELOPE_TAG = (134 << 3) | 2, INNER_MESSAGE_TAG = (1 << 3) | 2;

export function installSoundStickerEncoder(proto) {
  const schema = proto.Message.StickerMessage, root = proto.Message;
  if (schema.encode[INSTALLATION]) return schema.encode[INSTALLATION];
  const bindings = new WeakMap(), original = schema.encode, originalMessage = root.encode;
  function encode(message, writer) {
    const result = original.call(this, message, writer);
    const audio = message && bindings.get(message);
    if (audio) result.uint32(PREMIUM_TAG).uint32(0).uint32(AUDIO_TAG).bytes(audio);
    return result;
  }
  // The JavaScript object keeps its stickerMessage, so the SDK still labels the
  // stanza as a sticker; only the bytes move it into the wrapper. The copy sent
  // to the account's own devices nests a Message and takes the same path.
  function encodeMessage(message, writer) {
    const sticker = message?.stickerMessage;
    if (!sticker || !bindings.has(sticker)) return originalMessage.call(this, message, writer);
    const rest = {...message};
    delete rest.stickerMessage;
    const result = originalMessage.call(this, rest, writer);
    result.uint32(ENVELOPE_TAG).fork().uint32(INNER_MESSAGE_TAG).fork();
    originalMessage.call(this, {stickerMessage: sticker}, result);
    return result.ldelim().ldelim();
  }
  const installation = {
    attach(sticker, audioBytes) {
      if (!sticker || typeof sticker !== 'object' || !audioBytes?.length) throw new Error('Invalid sound sticker binding.');
      if (bindings.has(sticker)) throw new Error('Sound sticker is already bound.');
      bindings.set(sticker, Buffer.from(audioBytes));
      return () => bindings.delete(sticker);
    }
  };
  Object.defineProperty(encode, INSTALLATION, { value: installation });
  schema.encode = encode;
  root.encode = encodeMessage;
  return installation;
}

function varint(bytes, cursor) {
  let value = 0, shift = 0;
  for (let count = 0; count < 10; count++) {
    if (cursor.at >= bytes.length) throw new Error('Truncated protobuf.');
    const byte = bytes[cursor.at++];
    if (shift < 49) value += (byte & 127) * 2 ** shift;
    else if (byte & 127) value = Number.POSITIVE_INFINITY;
    if (!(byte & 128)) return value;
    shift += 7;
  }
  throw new Error('Invalid protobuf varint.');
}

function bytesField(bytes, field) {
  const cursor = { at: 0 };
  let found;
  while (cursor.at < bytes.length) {
    const tag = varint(bytes, cursor), wire = tag % 8, number = Math.floor(tag / 8);
    if (!Number.isSafeInteger(tag) || number < 1) throw new Error('Invalid protobuf field.');
    if (wire === 0) varint(bytes, cursor);
    else if (wire === 1) cursor.at += 8;
    else if (wire === 5) cursor.at += 4;
    else if (wire === 2) {
      const length = varint(bytes, cursor);
      if (!Number.isSafeInteger(length) || length < 0 || cursor.at + length > bytes.length) throw new Error('Invalid protobuf length.');
      if (number === field) {
        if (found) throw new Error('Duplicate protobuf field.');
        found = bytes.subarray(cursor.at, cursor.at + length);
      }
      cursor.at += length;
    } else throw new Error('Unsupported protobuf wire type.');
    if (cursor.at > bytes.length) throw new Error('Truncated protobuf.');
  }
  return found;
}

/** The audio of a sticker sent in its wrapper: Message 134, message 1,
 * StickerMessage 26, AudioMessage 26. A bare sticker has none. */
export function embeddedAudioBytes(encodedMessage) {
  const envelope = bytesField(Buffer.from(encodedMessage), 134), inner = envelope && bytesField(envelope, 1);
  const sticker = inner && bytesField(inner, 26);
  return sticker ? bytesField(sticker, 26) : undefined;
}

const SIDECAR_CHUNK = 64 * 1024;
/** The streaming sidecar that the audio of a native sticker carries: one
 * 10-byte HMAC-SHA256 for each 64 KiB of the encrypted file, each over the
 * chunk and the 16 bytes before it (the IV for the first). A phone that
 * streams the sound instead of downloading it whole checks every chunk against
 * it, and reports a download error when there is none.
 * The SDK encrypts and uploads without keeping the ciphertext, so the same
 * bytes are encrypted again with the same key. Nothing is returned unless that
 * ciphertext hashes to the uploaded one: a sidecar describing other bytes makes
 * the phone refuse the sound. */
export async function streamingSidecar({sdk, audio, mediaKey, fileEncSha256}) {
  if (!audio?.length || mediaKey?.length !== 32 || fileEncSha256?.length !== 32) return undefined;
  const {iv, cipherKey, macKey} = await sdk.getMediaKeys(Buffer.from(mediaKey), 'audio');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  if (!createHash('sha256').update(encrypted).update(mac).digest().equals(Buffer.from(fileEncSha256))) return undefined;
  const parts = [];
  for (let start = 0; start < encrypted.length; start += SIDECAR_CHUNK) {
    const previous = start ? encrypted.subarray(start - 16, start) : iv;
    parts.push(createHmac('sha256', macKey).update(previous).update(encrypted.subarray(start, start + SIDECAR_CHUNK)).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

/** Bind by the actual generated StickerMessage instance, never by WebP hash.
 * Two identical visuals with different audio cannot overwrite one another. */
export async function withSoundSticker({ proto, message, audio }, work) {
  const sticker = message?.stickerMessage;
  const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(proto.Message.AudioMessage.create(audio)).finish());
  const detach = installSoundStickerEncoder(proto).attach(sticker, audioBytes);
  try {
    const encoded = Buffer.from(proto.Message.encode(message).finish());
    if (!embeddedAudioBytes(encoded)?.equals(audioBytes) || bytesField(encoded, 26)) throw new Error('Sound sticker encoding did not preserve its audio.');
    return await work();
  } finally { detach(); }
}

/** The numbers of the fields present in an encoded message, whatever the schema knows. */
function fieldNumbers(bytes) {
  const cursor = { at: 0 }, numbers = new Set();
  while (cursor.at < bytes.length && numbers.size < 64) {
    const tag = varint(bytes, cursor), wire = tag % 8, number = Math.floor(tag / 8);
    if (!Number.isSafeInteger(tag) || number < 1) throw new Error('Invalid protobuf field.');
    if (wire === 0) varint(bytes, cursor);
    else if (wire === 1) cursor.at += 8;
    else if (wire === 5) cursor.at += 4;
    else if (wire === 2) { const length = varint(bytes, cursor); if (!Number.isSafeInteger(length) || cursor.at + length > bytes.length) throw new Error('Invalid protobuf length.'); cursor.at += length; }
    else throw new Error('Unsupported protobuf wire type.');
    numbers.add(number);
  }
  return [...numbers].sort((a, b) => a - b);
}

const DECODER = Symbol.for('zapstick.sticker-audio.decode.v1');
const ENVELOPE_DECODER = Symbol.for('zapstick.audio-sticker-envelope.decode.v1');
const incomingAudio = new WeakMap(), incomingFields = new WeakMap();
// Android's audio sticker envelope is Message field 134 (FutureProofMessage).
// rc14 does not declare it, so its generated decoder would skip the sticker.
// Keep this isolated from encoding: normal outgoing stickers stay unchanged.
function installAudioStickerEnvelopeDecoder(proto) {
  const schema = proto.Message;
  if (schema.decode[ENVELOPE_DECODER]) return;
  const original = schema.decode;
  let envelopeDepth = 0;
  function decode(reader, length) {
    const start = reader?.buf ? reader.pos : 0, source = reader?.buf ?? reader;
    const end = length === undefined ? source.length : start + length;
    const result = original.call(this, reader, length);
    if (!result.audioStickerMessage && source && start >= 0 && end <= source.length && end - start <= 128 * 1024 && envelopeDepth < 5) {
      try {
        const bytes = bytesField(Buffer.from(source.buffer, source.byteOffset + start, end - start), 134);
        if (bytes) {
          envelopeDepth++;
          try { result.audioStickerMessage = proto.Message.FutureProofMessage.decode(bytes); }
          finally { envelopeDepth--; }
        }
      } catch { /* Ignore malformed or oversized unknown envelopes. */ }
    }
    return result;
  }
  Object.defineProperty(decode, ENVELOPE_DECODER, {value: true});
  schema.decode = decode;
}
/** Capture only StickerMessage field 26. The normal schema stays untouched and
 * neither ordinary messages nor later fromObject calls inherit an attachment. */
export function installSoundStickerDecoder(proto) {
  installAudioStickerEnvelopeDecoder(proto);
  const schema = proto.Message.StickerMessage;
  if (schema.decode[DECODER]) return;
  const original = schema.decode;
  function decode(reader, length) {
    const start = reader?.buf ? reader.pos : 0, source = reader?.buf ?? reader;
    const end = length === undefined ? source.length : start + length;
    const result = original.call(this, reader, length);
    if (end - start <= 128 * 1024 && source && start >= 0 && end <= source.length) {
      try {
        const encoded = Buffer.from(source.buffer, source.byteOffset + start, end - start), bytes = bytesField(encoded, 26);
        if (bytes) {
          if (bytes.length > 16 * 1024) throw new Error();
          incomingAudio.set(result, proto.Message.AudioMessage.decode(bytes));
        }
        // Numbers only, for the private inspection command: no value is kept.
        try { incomingFields.set(result, {sticker: fieldNumbers(encoded), ...(bytes ? {audio: fieldNumbers(bytes)} : {})}); } catch {}
      } catch { incomingAudio.set(result, {invalid: true}); }
    }
    return result;
  }
  Object.defineProperty(decode, DECODER, {value: true});
  schema.decode = decode;
}
export function incomingStickerAudio(sticker) { return incomingAudio.get(sticker); }
/** Field numbers of a received sticker and of its audio, as they travelled. */
export function incomingStickerFields(sticker) { return incomingFields.get(sticker); }
