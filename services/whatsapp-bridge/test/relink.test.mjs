import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import * as sdk from '@whiskeysockets/baileys';
import { openAuthStore } from '../src/auth.mjs';
import { pairInPrivateTerminal } from '../src/pair.mjs';
import { createWhatsAppTransport } from '../src/transport.mjs';
import { TransportSafety } from '../src/transport-safety.mjs';

const BOT = '33000000000';
const linked = (number = BOT, device = 7) => ({ id: `${number}:${device}@s.whatsapp.net` });
const held = (reason, code) => ({ version: 1, paused: { reason, at: Date.now(), ...(code ? { code } : {}) }, outbound: [Date.now()], connections: [], errors: [], nextConnectAt: 0 });
async function until(check, label, limit = 6000) {
  for (const started = Date.now(); Date.now() - started < limit;) { if (check()) return; await sleep(5); }
  assert.fail(`Timed out waiting for ${label}.`);
}

/** A real encrypted session directory, as the service and the command share it. */
function session(t) {
  const authDir = mkdtempSync(join(tmpdir(), 'zapstick-relink-test-'));
  const options = { authDir, authKey: randomBytes(32).toString('base64url'), initAuthCreds: sdk.initAuthCreds, BufferJSON: sdk.BufferJSON, proto: sdk.proto };
  const closers = [];
  t.after(async () => { for (const close of closers) await close(); rmSync(authDir, { recursive: true, force: true }); });
  return {
    ...options, closers,
    env: { WHATSAPP_AUTH_DIR: authDir, WHATSAPP_AUTH_KEY: options.authKey, WHATSAPP_BOT_NUMBER: BOT },
    async edit(work) { const store = openAuthStore(options); try { return await work(store); } finally { store.close(); } },
    read() { return this.edit(store => ({ me: store.state.creds.me, hold: store.readSafetyState()?.paused ?? null, sends: store.readSafetyState()?.outbound.length })); },
  };
}

/** The SDK without a network: every socket is recorded, and may be scripted. */
function offlineSdk(onSocket = () => {}) {
  const sockets = [];
  return {
    sockets,
    module: {
      ...sdk,
      async fetchLatestWaWebVersion() { return { version: sdk.DEFAULT_CONNECTION_CONFIG.version, isLatest: true }; },
      default(config) {
        const socket = { ev: new EventEmitter(), config, ended: false, user: { id: config.auth.creds.me?.id }, end() { this.ended = true; } };
        sockets.push(socket); onSocket(socket);
        return socket;
      },
    },
  };
}

function service(t, files, fake, options = {}) {
  const states = [];
  const transport = createWhatsAppTransport({ authDir: files.authDir, authKey: files.authKey, expectedNumber: BOT, sessionWatchMs: 20,
    loadBaileys: async () => fake.module, onState: state => states.push(state), ...options });
  files.closers.push(() => transport.close());
  return { transport, states };
}

const terminal = () => { const written = []; return { isTTY: true, written, write(text) { written.push(text); } }; };
function command(files, overrides = {}) {
  const output = terminal(), errorOutput = terminal(), questions = [];
  const run = pairInPrivateTerminal({ env: files.env, input: { isTTY: true }, output, errorOutput,
    question: async text => { questions.push(text); return overrides.answer ?? 'yes'; }, ...overrides.options });
  return { run, output, errorOutput, questions };
}

test('erasing an association removes its identity and keys but keeps the transport state', async t => {
  const files = session(t), saved = held('logged_out', 401);
  await files.edit(async store => {
    await store.saveCreds({ me: linked(), registered: true });
    await store.state.keys.set({ session: { '33000000001.0': { key: Buffer.from([1, 2, 3]) } } });
    store.saveSafetyState(saved);
    const before = store.state.creds.noiseKey.private;
    store.resetSession();
    assert.equal(store.state.creds.me, undefined);
    assert.equal(store.state.creds.registered, false);
    assert.notDeepEqual(store.state.creds.noiseKey.private, before);
  });
  await files.edit(async store => {
    assert.equal(store.state.creds.me, undefined);
    assert.equal((await store.state.keys.get('session', ['33000000001.0']))['33000000001.0'], undefined);
    assert.deepEqual(store.readSafetyState(), saved);
  });
});

test('only holds about the stored association are released by a new one', () => {
  for (const [reason, code, released] of [['logged_out', 401, true], ['session_error', 500, true], ['restricted', 403, false], ['rate_limited', 429, false], ['operator', undefined, false], ['repeated_send_errors', undefined, false]]) {
    let saved;
    const safety = new TransportSafety({ write: value => { saved = structuredClone(value); } });
    safety.pause(reason, code);
    assert.equal(safety.releaseSessionHold(), released, reason);
    assert.equal(safety.isPaused(), !released, reason);
    assert.equal(saved.paused === null, released, reason);
  }
});

test('a waiting bot leaves the session free and connects by itself once it is linked', async t => {
  const files = session(t), fake = offlineSdk();
  const { transport, states } = service(t, files, fake);
  await transport.connect();
  assert.equal(transport.getState(), 'needs_pairing');
  // The lock is free: the private command can open the same session beside the bot.
  await files.edit(async store => {
    await sleep(80);
    assert.equal(transport.getState(), 'needs_pairing');
    await store.saveCreds({ me: linked() });
  });
  assert.equal(fake.sockets.length, 0);
  await until(() => fake.sockets.length === 1, 'the bot to read the new association');
  fake.sockets[0].ev.emit('connection.update', { connection: 'open' });
  assert.equal(transport.isReady(), true);
  assert.deepEqual(states, ['needs_pairing', 'connecting', 'connected']);
});

test('a held session opens no socket until the hold is lifted', { timeout: 20_000 }, async t => {
  const files = session(t), fake = offlineSdk();
  await files.edit(async store => { await store.saveCreds({ me: linked() }); store.saveSafetyState(held('session_error', 500)); });
  const { transport, states } = service(t, files, fake);
  await transport.connect();
  await sleep(120);
  assert.equal(transport.getState(), 'paused');
  assert.equal(fake.sockets.length, 0);
  await files.edit(store => { new TransportSafety({ read: () => store.readSafetyState(), write: value => store.saveSafetyState(value) }).resume(); });
  // An explicit resume is followed by the usual five seconds before a connection.
  await until(() => fake.sockets.length === 1, 'the bot to notice the lifted hold', 12_000);
  assert.deepEqual(states, ['paused', 'reconnecting', 'connecting']);
});

test('an account that was just refused is not tried again until it is replaced', { timeout: 20_000 }, async t => {
  const files = session(t), fake = offlineSdk();
  await files.edit(store => store.saveCreds({ me: linked('33000000099') }));
  const { transport } = service(t, files, fake);
  await transport.connect();
  fake.sockets[0].ev.emit('connection.update', { connection: 'open' });
  assert.equal(transport.getState(), 'wrong_account');
  await sleep(150);
  assert.equal(fake.sockets.length, 1);
  assert.equal(transport.getState(), 'wrong_account');
  await files.edit(store => { store.resetSession(); return store.saveCreds({ me: linked() }); });
  await until(() => fake.sockets.length === 2, 'the bot to read the replaced association', 8000);
  fake.sockets[1].ev.emit('connection.update', { connection: 'open' });
  assert.equal(transport.isReady(), true);
});

test('a revoked association is replaced beside the running bot, which then connects by itself', { timeout: 20_000 }, async t => {
  const files = session(t);
  await files.edit(async store => { await store.saveCreds({ me: linked(BOT, 3), registered: true }); store.saveSafetyState(held('session_error', 500)); });
  // The first socket belongs to the private command: it shows a QR, then the phone links it.
  const fake = offlineSdk(socket => {
    if (fake.sockets.length !== 1) return;
    setTimeout(() => {
      socket.ev.emit('connection.update', { qr: 'private-qr-fixture' });
      socket.ev.emit('creds.update', { me: linked(BOT, 9) });
      socket.user = { id: linked(BOT, 9).id };
      setTimeout(() => socket.ev.emit('connection.update', { connection: 'open' }), 60);
    }, 10);
  });
  const bot = service(t, files, fake);
  await bot.transport.connect();
  assert.equal(bot.transport.getState(), 'paused');

  const pairing = command(files, { options: { loadBaileys: async () => fake.module } });
  assert.deepEqual(await pairing.run, { paired: true });
  assert.match(pairing.questions[0], /no longer accepts the stored association \(session_error 500\)/);
  assert.ok(pairing.errorOutput.written.join('').length > 100, 'the QR is drawn in the private console');
  assert.match(pairing.output.written.join(''), /associated/);
  assert.equal(fake.sockets[0].ended, true);
  // While the command owned the session, the bot waited without reporting an error.
  assert.deepEqual(bot.states, ['paused']);
  assert.deepEqual(await files.read(), { me: linked(BOT, 9), hold: null, sends: 1 });

  await until(() => fake.sockets.length === 2, 'the bot to connect with the new association', 12_000);
  fake.sockets[1].ev.emit('connection.update', { connection: 'open' });
  assert.equal(bot.transport.isReady(), true);
  assert.equal(fake.sockets[1].config.auth.creds.me.id, linked(BOT, 9).id);
});

test('an account or rate hold refuses a new association and leaves the session untouched', async t => {
  const files = session(t);
  await files.edit(async store => { await store.saveCreds({ me: linked() }); store.saveSafetyState(held('restricted', 403)); });
  const pairing = command(files, { options: { createTransport() { assert.fail('No connection may be attempted.'); } } });
  await assert.rejects(pairing.run, error => error.operator === true && /safety hold is active \(restricted 403\)/.test(error.message));
  assert.equal(pairing.questions.length, 0);
  const after = await files.read();
  assert.deepEqual(after.me, linked());
  assert.equal(after.hold.reason, 'restricted');
});

test('declining keeps the stored association, and a first association keeps its plain prompt', async t => {
  const files = session(t);
  const first = command(files, { answer: 'no', options: { createTransport() { assert.fail('Declined.'); } } });
  assert.deepEqual(await first.run, { paired: false });
  assert.match(first.questions[0], /The next QR links this device/);
  await files.edit(store => store.saveCreds({ me: linked() }));
  const second = command(files, { answer: 'n', options: { createTransport() { assert.fail('Declined.'); } } });
  assert.deepEqual(await second.run, { paired: false });
  assert.match(second.questions[0], /An association is already stored\. Erase it/);
  assert.deepEqual((await files.read()).me, linked());
});

test('the command explains a session in use, a refused connection and a wrong account', async t => {
  const files = session(t);
  await files.edit(async () => {
    await assert.rejects(command(files).run, error => error.operator === true && /bot is using this session/.test(error.message));
  });
  const ending = state => ({ options: { createTransport: options => ({
    async connect() { options.onDiagnostic({ event: 'connection_failed', code: 403 }); options.onState(state); }, async close() {},
  }) } });
  await assert.rejects(command(files, ending('paused')).run, /WhatsApp refused the connection \(code 403\)/);
  await assert.rejects(command(files, ending('wrong_account')).run, /not the configured bot number/);
  await assert.rejects(command(files, { options: { env: { ...files.env, WHATSAPP_BRIDGE_PAUSED: 'true' } } }).run, /operator pause is set/);
  // Every refusal released the lock.
  await files.edit(() => {});
});
