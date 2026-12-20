import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import * as sdk from '@whiskeysockets/baileys';
import { createWhatsAppTransport, parseClaimMessage } from '../src/transport.mjs';
import { embeddedAudioBytes, incomingStickerAudio, installSoundStickerDecoder, streamingSidecar, withSoundSticker } from '../src/sound-adapter.mjs';

const code = randomBytes(16).toString('base64url');
const jid = '33000000001@lid';
const message = (overrides = {}) => ({ key: { id: 'incoming-test-id', remoteJid: jid, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: `ZAP ${code}` }, ...overrides });
const turn = () => new Promise(resolve => setImmediate(resolve));
/** Every field of an encoded protobuf message, in order: [number, wire type, value]. */
function fields(bytes) {
  const out = [];
  const varint = cursor => { let value = 0, shift = 0, byte; do { byte = bytes[cursor.at++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128); return value; };
  for (const cursor = { at: 0 }; cursor.at < bytes.length;) {
    const tag = varint(cursor), wire = tag % 8, number = Math.floor(tag / 8);
    if (wire === 0) out.push([number, wire, varint(cursor)]);
    else if (wire === 2) { const length = varint(cursor); out.push([number, wire, bytes.subarray(cursor.at, cursor.at + length)]); cursor.at += length; }
    else if (wire === 1 || wire === 5) cursor.at += wire === 1 ? 8 : 4;
    else throw new Error('Unexpected wire type.');
  }
  return out;
}
const field = (bytes, number) => fields(bytes).find(entry => entry[0] === number)?.[2];

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'zapstick-transport-test-'));
  const webpPath = join(directory, 'visual.webp'), oggPath = join(directory, 'sound.ogg');
  await writeFile(webpPath, Buffer.from('RIFFfixture-WEBP'));
  await writeFile(oggPath, Buffer.from('OggSfixture-opus'));
  const sockets = [], prepared = [], relayed = [], order = [], claims = [], receipts = [];
  let closed = 0, config;
  const authStore = { state: { creds: options.creds ?? { registered: false, me: { id: '33000000000@s.whatsapp.net' } }, keys: {} }, async saveCreds(update) { Object.assign(this.state.creds, update); }, close() { closed++; } };
  const fake = {
    ...sdk,
    async fetchLatestWaWebVersion() { return {version: sdk.DEFAULT_CONNECTION_CONFIG.version, isLatest: true}; },
    default(value) {
      config = value;
      const socket = { ev: new EventEmitter(), user: { id: '33000000000@s.whatsapp.net', lid: '33000000000@lid' },
        end() {}, waUploadToServer: async () => ({ directPath: '/fixture' }),
        async relayMessage(recipient, content, { messageId }) {
          order.push('relay');
          const encoded = Buffer.from(sdk.proto.Message.encode(content).finish());
          relayed.push({ recipient, content, messageId, encoded });
          if (options.relay) return options.relay({ recipient, content, messageId, encoded });
        }
      };
      sockets.push(socket); return socket;
    },
    async prepareWAMessageMedia(content) {
      prepared.push(content);
      if (options.prepare) await options.prepare(content);
      if (content.audio && options.encryptAudio) {
        const upload = await sdk.encryptedStream(content.audio, 'audio');
        await rm(upload.encFilePath, { force: true });
        return sdk.proto.Message.fromObject({ audioMessage: { url: 'https://fixture.invalid/audio', directPath: '/audio', fileSha256: upload.fileSha256, fileEncSha256: upload.fileEncSha256, mediaKey: upload.mediaKey, mimetype: content.mimetype, seconds: content.seconds } });
      }
      if (content.audio) return sdk.proto.Message.fromObject({ audioMessage: { url: 'https://fixture.invalid/audio', directPath: '/audio', fileSha256: Buffer.alloc(32, 2), mediaKey: Buffer.alloc(32, 3), mimetype: content.mimetype, seconds: content.seconds } });
      return sdk.proto.Message.fromObject({ stickerMessage: { url: 'https://fixture.invalid/sticker', directPath: '/sticker', fileSha256: Buffer.alloc(32, 1), mediaKey: Buffer.alloc(32, 4), isAnimated: content.isAnimated, width: 512, height: 512 } });
    }
  };
  const transport = createWhatsAppTransport({ authDir: directory, authKey: randomBytes(32), onClaim: claim => { claims.push(claim); }, onReceipt: receipt => { receipts.push(receipt); }, soundEnabled: true, reconnect: false, readyDelayMs: 0,
    loadBaileys: async () => fake, authStoreFactory: () => authStore, ...options.transport });
  t.after(async () => { await transport.close(); await rm(directory, { recursive: true, force: true }); });
  return { transport, sockets, prepared, relayed, order, claims, receipts, webpPath, oggPath, get config() { return config; }, get closed() { return closed; },
    async open() { await transport.connect(); sockets.at(-1).ev.emit('connection.update', { connection: 'open' }); } };
}

test('claim parser accepts canonical codes from individual PN/LID chats only', () => {
  assert.deepEqual(parseClaimMessage(message()), { providerMessageId: 'incoming-test-id', recipient: jid, code, senderAliases: [jid] });
  assert.equal(parseClaimMessage(message({ key: { id: 'id', remoteJid: '33000000001@s.whatsapp.net', fromMe: false } })).recipient, '33000000001@s.whatsapp.net');
  for (const invalid of [message({ key: { id: 'id', remoteJid: jid, fromMe: true } }), message({ key: { id: 'id', remoteJid: '123@g.us' } }), message({ key: { id: 'id', remoteJid: 'status@broadcast' } }), message({ message: { conversation: `ZAP ${code} extra` } }), message({ messageTimestamp: 0 }), message({ message: { conversation: 'ZAP ' + 'B'.repeat(22) } })]) assert.equal(parseClaimMessage(invalid, Date.now() / 1000), undefined);
});

test('a new regular session requires private pairing without creating a network socket', async t => {
  const f = await fixture(t, { creds: sdk.initAuthCreds() });
  await f.transport.connect();
  assert.equal(f.transport.getState(), 'needs_pairing');
  assert.equal(f.transport.isReady(), false);
  assert.equal(f.sockets.length, 0);
});

test('a persisted QR-linked identity reconnects even while registered is false', async t => {
  const creds = { ...sdk.initAuthCreds(), me: { id: '33000000000@s.whatsapp.net' } };
  assert.equal(creds.registered, false);
  const f = await fixture(t, { creds });
  await f.open();
  assert.equal(f.sockets.length, 1);
  assert.equal(f.transport.isReady(), true);
  assert.equal(f.config.auth.creds, creds);
});

test('readiness requires the configured dedicated account rather than an accidentally scanned personal account', async t => {
  const wrong=await fixture(t,{transport:{expectedNumber:'33000000099'}});await wrong.open();
  assert.equal(wrong.transport.getState(),'wrong_account');assert.equal(wrong.transport.isReady(),false);
  await assert.rejects(wrong.transport.send({recipient:jid,webpPath:wrong.webpPath,kind:'static'}),{code:'unavailable'});
  assert.equal(wrong.relayed.length,0);
  const correct=await fixture(t,{transport:{expectedNumber:'33000000000'}});await correct.open();
  assert.equal(correct.transport.isReady(),true);
});

test('claims ignore history, own messages, groups and request replay', async t => {
  const f = await fixture(t); await f.open();
  const ev = f.sockets[0].ev;
  ev.emit('messages.upsert', { type: 'append', messages: [message()] });
  ev.emit('messages.upsert', { type: 'notify', requestId: 'history-request', messages: [message()] });
  ev.emit('messages.upsert', { type: 'notify', messages: [message({ key: { id: 'a', remoteJid: jid, fromMe: true } }), message({ key: { id: 'b', remoteJid: '123@g.us' } }), message({ messageTimestamp: 1 }), message()] });
  await turn();
  assert.equal(f.claims.length, 1);
  assert.equal(f.claims[0].recipient, jid);
  assert.equal(f.config.syncFullHistory, false);
  assert.equal(f.config.enableRecentMessageCache, false);
  assert.equal(f.config.logger.level, 'silent');
});

test('non-interactive transport never publishes a QR and disconnect clears readiness', async t => {
  const f = await fixture(t); await f.open();
  assert.equal(f.transport.isReady(), true);
  f.sockets[0].ev.emit('connection.update', { qr: 'private-qr-fixture' });
  assert.equal(f.transport.getState(), 'needs_pairing');
  assert.equal(f.transport.isReady(), false);
  await f.transport.close();
  assert.equal(f.closed, 1);
});

test('sound survives final Message encoding, and identical visuals keep independent audio', async () => {
  function visual() { return sdk.generateWAMessageFromContent(jid, sdk.proto.Message.fromObject({ stickerMessage: { fileSha256: Buffer.alloc(32, 1), isAnimated: true } }), { userJid: '33000000000@lid' }).message; }
  const first = visual(), second = visual(), unrelated = visual();
  await withSoundSticker({ proto: sdk.proto, message: first, audio: { url: 'https://fixture.invalid/one', seconds: 2 } }, async () => {
    const one = embeddedAudioBytes(sdk.proto.Message.encode(first).finish());
    assert.equal(sdk.proto.Message.AudioMessage.decode(one).url, 'https://fixture.invalid/one');
    assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(unrelated).finish()), undefined);
    await withSoundSticker({ proto: sdk.proto, message: second, audio: { url: 'https://fixture.invalid/two', seconds: 3 } }, async () => {
      assert.equal(sdk.proto.Message.AudioMessage.decode(embeddedAudioBytes(sdk.proto.Message.encode(second).finish())).url, 'https://fixture.invalid/two');
      assert.deepEqual(embeddedAudioBytes(sdk.proto.Message.encode(first).finish()), one);
      const clone = sdk.proto.Message.fromObject(sdk.proto.Message.toObject(first));
      assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(clone).finish()), undefined);
    });
    assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(second).finish()), undefined);
  });
  assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(first).finish()), undefined);
});

test('a sticker with sound travels as the official applications send it', async () => {
  const content = sdk.generateWAMessageFromContent(jid, sdk.proto.Message.fromObject({ stickerMessage: { fileSha256: Buffer.alloc(32, 7), isAnimated: true }, messageContextInfo: { messageSecret: Buffer.alloc(32, 9) } }), { userJid: '33000000000@lid' }).message;
  await withSoundSticker({ proto: sdk.proto, message: content, audio: { url: 'https://fixture.invalid/sound', mimetype: 'audio/ogg; codecs=opus', seconds: 2 } }, async () => {
    const encoded = Buffer.from(sdk.proto.Message.encode(content).finish());
    // Message 134 (wrapper) > 1 (message) > 26 (sticker): never a bare sticker beside it.
    assert.equal(field(encoded, 26), undefined);
    assert.deepEqual(field(encoded, 35), Buffer.from(sdk.proto.MessageContextInfo.encode(content.messageContextInfo).finish()));
    const inner = field(field(encoded, 134), 1);
    assert.deepEqual(fields(field(encoded, 134)).map(entry => entry[0]), [1]);
    assert.deepEqual(fields(inner).map(entry => entry[0]), [26]);
    const sticker = field(inner, 26);
    assert.equal(sdk.proto.Message.StickerMessage.decode(sticker).isAnimated, true);
    // The sticker ends with field 24 at zero, then its AudioMessage in field 26.
    assert.deepEqual(fields(sticker).slice(-2).map(entry => entry.slice(0, 2)), [[24, 0], [26, 2]]);
    assert.equal(field(sticker, 24), 0);
    assert.equal(sdk.proto.Message.AudioMessage.decode(field(sticker, 26)).url, 'https://fixture.invalid/sound');
    // The copy for the account's own devices nests the message and is wrapped as well.
    const own = Buffer.from(sdk.proto.Message.encode({ deviceSentMessage: { destinationJid: jid, message: content } }).finish());
    assert.deepEqual(embeddedAudioBytes(field(field(own, 31), 2)), field(sticker, 26));
    // The decoder written from stickers received from phones reads it back.
    installSoundStickerDecoder(sdk.proto);
    const received = sdk.proto.Message.decode(encoded);
    assert.equal(received.stickerMessage ?? null, null);
    assert.equal(incomingStickerAudio(received.audioStickerMessage.message.stickerMessage).seconds, 2);
    // The object the SDK reads to label the stanza still names a sticker.
    assert.ok(content.stickerMessage);
  });
  assert.ok(field(Buffer.from(sdk.proto.Message.encode(content).finish()), 26), 'a silent sticker stays bare');
});

test('sound attachment is removed even when work fails', async () => {
  const content = sdk.proto.Message.fromObject({ stickerMessage: { fileSha256: Buffer.alloc(32, 5) } });
  await assert.rejects(withSoundSticker({ proto: sdk.proto, message: content, audio: { seconds: 1 } }, async () => { throw new Error('fixture failure'); }));
  assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(content).finish()), undefined);
  assert.throws(() => embeddedAudioBytes(Buffer.from([0xd2, 0x01, 0xff])), /protobuf/);
});

test('fixed/animated send is native, handoff is persisted first, real JID remains unchanged', async t => {
  const f = await fixture(t); await f.open();
  const result = await f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'animated', onHandoff: async ({ messageId }) => { assert.ok(messageId); f.order.push('persist'); } });
  assert.ok(result.messageId);
  assert.deepEqual(f.order, ['persist', 'relay']);
  assert.equal(f.relayed[0].recipient, jid);
  assert.equal(f.relayed[0].content.stickerMessage.isAnimated, true);
  assert.equal(embeddedAudioBytes(f.relayed[0].encoded), undefined);
});

test('sound send uploads both media and embeds an AudioMessage in the final native sticker', async t => {
  const f = await fixture(t); await f.open();
  await f.transport.send({ recipient: jid, webpPath: f.webpPath, oggPath: f.oggPath, kind: 'animated', duration: 2.3 });
  assert.equal(f.prepared.length, 2);
  const audio = sdk.proto.Message.AudioMessage.decode(embeddedAudioBytes(f.relayed[0].encoded));
  assert.equal(audio.mimetype, 'audio/ogg; codecs=opus');
  // A voice-note flag makes an iPhone show the sound icon and play nothing.
  assert.equal(Object.hasOwn(audio, 'ptt'), false);
  assert.equal(audio.seconds, 3);
  assert.equal(field(f.relayed[0].encoded, 26), undefined);
  assert.equal(f.relayed[0].content.stickerMessage.isAnimated, true);
  assert.equal(embeddedAudioBytes(sdk.proto.Message.encode(f.relayed[0].content).finish()), undefined);
});

test('the streaming sidecar authenticates each 64 KiB of the ciphertext the SDK uploads', async () => {
  for (const size of [1, 4096, 65_536, 70_000, 200_000]) {
    const audio = randomBytes(size), upload = await sdk.encryptedStream(audio, 'audio');
    // The uploaded file: the ciphertext, then its 10-byte authentication code.
    const body = (await readFile(upload.encFilePath)).subarray(0, -10);
    await rm(upload.encFilePath, { force: true });
    const sidecar = await streamingSidecar({ sdk, audio, mediaKey: upload.mediaKey, fileEncSha256: upload.fileEncSha256 });
    assert.equal(sidecar.length, 10 * Math.ceil(body.length / 65_536), `${size} bytes`);
    // What a streaming reader does with chunk n alone: authenticate it with the
    // 16 bytes before it, which are also all it needs to decrypt it.
    const { iv, cipherKey, macKey } = await sdk.getMediaKeys(upload.mediaKey, 'audio');
    const plain = [];
    for (let start = 0, index = 0; start < body.length; start += 65_536, index++) {
      const previous = start ? body.subarray(start - 16, start) : iv, chunk = body.subarray(start, start + 65_536), last = start + 65_536 >= body.length;
      assert.deepEqual(sidecar.subarray(index * 10, index * 10 + 10), createHmac('sha256', macKey).update(previous).update(chunk).digest().subarray(0, 10), `${size} bytes, chunk ${index}`);
      const decipher = createDecipheriv('aes-256-cbc', cipherKey, previous).setAutoPadding(last);
      plain.push(decipher.update(chunk), decipher.final());
    }
    assert.deepEqual(Buffer.concat(plain), audio, `${size} bytes decrypt chunk by chunk`);
    // A sidecar is only ever given for the exact bytes that were uploaded.
    assert.equal(await streamingSidecar({ sdk, audio: Buffer.concat([audio, Buffer.from([0])]), mediaKey: upload.mediaKey, fileEncSha256: upload.fileEncSha256 }), undefined);
    assert.equal(await streamingSidecar({ sdk, audio, mediaKey: randomBytes(32), fileEncSha256: upload.fileEncSha256 }), undefined);
  }
  assert.equal(await streamingSidecar({ sdk, audio: Buffer.from('OggS'), mediaKey: Buffer.alloc(32, 3) }), undefined);
});

test('a sent sound carries the sidecar of its upload, and goes without one when it cannot be proved', async t => {
  const proved = await fixture(t, { encryptAudio: true }); await proved.open();
  await proved.transport.send({ recipient: jid, webpPath: proved.webpPath, oggPath: proved.oggPath, kind: 'animated', duration: 2 });
  const audio = sdk.proto.Message.AudioMessage.decode(embeddedAudioBytes(proved.relayed[0].encoded));
  assert.equal(audio.streamingSidecar.length, 10);
  assert.deepEqual(Buffer.from(audio.streamingSidecar), await streamingSidecar({ sdk, audio: Buffer.from('OggSfixture-opus'), mediaKey: audio.mediaKey, fileEncSha256: audio.fileEncSha256 }));
  const unknown = await fixture(t); await unknown.open();
  await unknown.transport.send({ recipient: jid, webpPath: unknown.webpPath, oggPath: unknown.oggPath, kind: 'animated', duration: 2 });
  assert.equal(Object.hasOwn(sdk.proto.Message.AudioMessage.decode(embeddedAudioBytes(unknown.relayed[0].encoded)), 'streamingSidecar'), false);
});

test('disabled sound fails explicitly instead of sending a muted sticker', async t => {
  const f = await fixture(t, { transport: { soundEnabled: false } }); await f.open();
  await assert.rejects(f.transport.send({ recipient: jid, webpPath: f.webpPath, oggPath: f.oggPath, kind: 'animated', duration: 2 }), { code: 'unsupported_sound' });
  assert.equal(f.relayed.length, 0);
});

test('abort during media preparation prevents relay and handoff', async t => {
  const controller = new AbortController();
  const f = await fixture(t, { prepare() { controller.abort(); } }); await f.open();
  await assert.rejects(f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'animated', signal: controller.signal }), { code: 'expired' });
  assert.equal(f.relayed.length, 0);
});

test('a failed handoff callback prevents relay; relay errors become delivery_unknown', async t => {
  const f = await fixture(t, { relay: () => { throw new Error('private transport trace must not escape'); } }); await f.open();
  await assert.rejects(f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'static', onHandoff() { throw Object.assign(new Error('expired'), { code: 'expired' }); } }), { code: 'expired' });
  assert.equal(f.relayed.length, 0);
  await assert.rejects(f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'static' }), error => error.code === 'delivery_unknown' && typeof error.messageId === 'string' && !error.message.includes('private transport trace'));
  assert.equal(f.relayed.length, 1);
});

test('receipts for tracked outgoing messages retain the actual recipient chat', async t => {
  const f = await fixture(t); await f.open();
  const { messageId } = await f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'static' });
  const ev = f.sockets[0].ev;
  ev.emit('messages.update', [{ key: { id: messageId, fromMe: true, remoteJid: 'other@lid' }, update: { status: 3 } }]);
  ev.emit('messages.update', [{ key: { id: messageId, fromMe: true, remoteJid: jid }, update: { status: 2 } }]);
  assert.equal(f.receipts.length, 0);
  ev.emit('messages.update', [{ key: { id: messageId, fromMe: true, remoteJid: jid }, update: { status: 3 } }]);
  await turn();
  assert.deepEqual(f.receipts, [{ messageId, recipient: jid, state: 'delivered' }]);
});

test('own private receipts survive an empty send cache for durable store reconciliation', async t => {
  const f = await fixture(t); await f.open();
  const ev = f.sockets[0].ev, messageId = 'persisted-before-restart';
  for (const key of [{id:messageId,fromMe:false,remoteJid:jid},{id:messageId,fromMe:true,remoteJid:'123@g.us'},{id:'x'.repeat(161),fromMe:true,remoteJid:jid}]) ev.emit('messages.update', [{key,update:{status:3}}]);
  assert.equal(f.receipts.length,0);
  ev.emit('messages.update', [{key:{id:messageId,fromMe:true,remoteJid:jid},update:{status:3}}]);
  await turn();
  assert.deepEqual(f.receipts,[{messageId,recipient:jid,state:'delivered'}]);
});

test('transport serializes sends until each handoff completes', { timeout: 2000 }, async t => {
  let release, didEnter;
  const pending = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { didEnter = resolve; });
  let relays = 0;
  const f = await fixture(t, { async relay() { relays++; if (relays === 1) { didEnter(); await pending; } } }); await f.open();
  const first = f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'static' });
  const second = f.transport.send({ recipient: jid, webpPath: f.webpPath, kind: 'static' });
  await entered;
  assert.equal(relays, 1);
  release(); await Promise.all([first, second]);
  assert.equal(relays, 2);
});
