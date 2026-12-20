import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as sdk from '@whiskeysockets/baileys';
import { BridgeStore } from '../src/store.mjs';
import { BotConversation } from '../src/bot-conversation.mjs';
import { probeIncomingAudio } from '../src/incoming-media.mjs';
import { encodeOpus } from '../src/media.mjs';
import { incomingStickerFields, installSoundStickerDecoder, withSoundSticker } from '../src/sound-adapter.mjs';
import { parseReverseMessage } from '../src/transport.mjs';

const sender = '33687654321@s.whatsapp.net';
const incoming = (message, id = randomBytes(8).toString('hex')) => ({ key: { id, remoteJid: sender, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message });
/** A sticker with sound as it arrives from a phone: encoded by our sender, read by our receiver. */
async function received(audio) {
  installSoundStickerDecoder(sdk.proto);
  const content = sdk.proto.Message.fromObject({ stickerMessage: { fileSha256: Buffer.alloc(32, 1), mediaKey: Buffer.alloc(32, 2), fileLength: 4321, mimetype: 'image/webp', isAnimated: true, width: 512, height: 512 } });
  let encoded;
  await withSoundSticker({ proto: sdk.proto, message: content, audio }, async () => { encoded = Buffer.from(sdk.proto.Message.encode(content).finish()); });
  return sdk.proto.Message.decode(encoded);
}
const nativeAudio = { url: 'https://fixture.invalid/a', mimetype: 'audio/ogg; codecs=opus', fileSha256: Buffer.alloc(32, 3), fileLength: 26375, seconds: 3, mediaKey: Buffer.alloc(32, 4), fileEncSha256: Buffer.alloc(32, 5), directPath: '/a', mediaKeyTimestamp: 1, streamingSidecar: Buffer.alloc(10, 6), waveform: Buffer.alloc(64, 7) };

test('a received sticker keeps the numbers of the fields it travelled with', async () => {
  const event = parseReverseMessage(incoming(await received(nativeAudio)));
  assert.equal(event.kind, 'sticker');
  assert.deepEqual(event.wrappers, ['audioStickerMessage']);
  // StickerMessage: hash 2, key 4, mimetype 5, height 6, width 7, length 9, animated 13, then 24 and the audio in 26.
  assert.deepEqual(event.fields.sticker, [2, 4, 5, 6, 7, 9, 13, 24, 26]);
  assert.deepEqual(event.fields.audio, [1, 2, 3, 4, 5, 7, 8, 9, 10, 18, 19]);
  const silent = parseReverseMessage(incoming(sdk.proto.Message.decode(sdk.proto.Message.encode({ stickerMessage: { fileSha256: Buffer.alloc(32, 1), isAnimated: true } }).finish())));
  assert.deepEqual(silent.wrappers, []);
  assert.deepEqual(incomingStickerFields(silent.sticker), { sticker: [2, 13] });
  assert.deepEqual(parseReverseMessage(incoming({ conversation: '/diag' })).command, 'diag');
});

test('the inspection command describes the next sticker and nothing else', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zapstick-inspect-')), key = randomBytes(32);
  const store = new BridgeStore({ dir, key, botNumber: '33612345678' });
  const replies = [], imported = [], downloads = [];
  const transport = {
    async sendText({ recipient, text }) { replies.push({ recipient, text }); },
    async downloadIncoming(request) { downloads.push(request); return Buffer.from('OggSfixture'); },
  };
  const bot = new BotConversation({ store, transport, key, reverse: { siteUrl: undefined, receive: event => imported.push(event) },
    probe: async ({ bytes }) => ({ container: 'ogg', codec: 'opus', sampleRate: 48000, channels: 1, bitRate: 70181, duration: 3.0065, bytes: bytes.length, magic: 'OggSfixture' }) });
  t.after(async () => { await bot.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const send = async message => { bot.receive(parseReverseMessage(incoming(message))); await bot.running; };

  await send({ conversation: '/diag' });
  assert.match(replies.at(-1).text, /Send the sticker to inspect/);
  await send(await received({ ...nativeAudio, ptt: true }));
  assert.equal(imported.length, 0, 'an inspected sticker is not imported into the editor');
  assert.equal(downloads[0].type, 'audio');
  assert.deepEqual(replies.at(-1), { recipient: sender, text: [
    'wrapper: audioStickerMessage',
    'sticker: animated, 512x512, 4321 B, image/webp, fields 2,4,5,6,7,9,13,24,26',
    'audio: audio/ogg; codecs=opus, seconds 3, 26375 B, voice note true, sidecar 10 B, waveform 64 B, fields 1,2,3,4,5,6,7,8,9,10,18,19',
    'file: ogg / opus, 48000 Hz, 1 ch, 70 kb/s, 3.01 s, 11 B, starts "OggSfixture"',
  ].join('\n') });
  // One sticker per command: the next one follows the usual path.
  await send(await received(nativeAudio));
  assert.equal(imported.length, 1);
  assert.equal(replies.length, 2);
});

const ffmpeg = spawnSync('ffprobe', ['-version']).status === 0 && spawnSync('ffmpeg', ['-version']).status === 0;
test('the probe reads the real file our encoder produces', { skip: !ffmpeg && 'FFmpeg is not installed.' }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zapstick-probe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const frames = 48000, wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF'); wav.writeUInt32LE(36 + frames * 4, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(48000 * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) { const value = Math.round(9000 * Math.sin(i / 20)); wav.writeInt16LE(value, 44 + i * 4); wav.writeInt16LE(value, 46 + i * 4); }
  writeFileSync(path.join(dir, 'in.wav'), wav);
  await encodeOpus({ inputPath: path.join(dir, 'in.wav'), outputPath: path.join(dir, 'out.ogg') });
  const file = await probeIncomingAudio({ bytes: readFileSync(path.join(dir, 'out.ogg')) });
  assert.deepEqual({ ...file, bitRate: 0, duration: 0, bytes: 0 }, { container: 'ogg', codec: 'opus', sampleRate: 48000, channels: 1, bitRate: 0, duration: 0, bytes: 0, magic: 'OggS........' });
  assert.ok(Math.abs(file.duration - 1) < .05 && file.bitRate > 20_000 && file.bitRate < 100_000, JSON.stringify(file));
  await assert.rejects(probeIncomingAudio({ bytes: Buffer.from('not audio at all') }), { reason: 'audio_probe' });
});
