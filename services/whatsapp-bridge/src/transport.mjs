import { readFile } from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import { openAuthStore } from './auth.mjs';
import { withSoundSticker, installSoundStickerDecoder, incomingStickerAudio, incomingStickerFields, streamingSidecar } from './sound-adapter.mjs';
import {downloadIncomingMedia} from './incoming-media.mjs';
import { loadBaileysPrivately } from './private-console.mjs';
import {botLocale} from './bot-copy.mjs';
import {decodePollChoice, validPollChoices, pollJid} from './bot-polls.mjs';
import {TransportSafety, protocolStatus} from './transport-safety.mjs';

const noop = () => {};
/** States that only the private pairing or safety command can end. */
const WAITING = new Set(['needs_pairing', 'logged_out', 'paused', 'wrong_account']);
const silentLogger = { level: 'silent', trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop, child() { return this; } };
const privateJid = value => typeof value === 'string' && /^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.test(value);
const senderAliases = key => [...new Set([key.remoteJid, key.remoteJidAlt].filter(jid => privateJid(jid) && jid.length <= 160).map(jid => jid.replace(/:\d+(?=@)/, '')))];
const MESSAGE_ENVELOPES = ['ephemeralMessage', 'associatedChildMessage', 'lottieStickerMessage', 'audioStickerMessage', 'documentWithCaptionMessage'];
const VIEW_ONCE_ENVELOPES = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const USER_MEDIA = ['stickerMessage', 'audioMessage', 'documentMessage', 'imageMessage', 'videoMessage', 'contactMessage', 'contactsArrayMessage', 'locationMessage', 'liveLocationMessage'];
const audioDocument = message => typeof message?.mimetype === 'string' && /^(?:audio\/|application\/ogg(?:;|$))/i.test(message.mimetype)
  || typeof message?.fileName === 'string' && message.fileName.length <= 256 && /\.(?:mp3|m4a|aac|ogg|opus|wav|weba|webm)$/i.test(message.fileName.trim());
function incomingContent(content, crossed = []) {
  for (let depth = 0; depth < 5 && content; depth++) {
    // These media were shared for a single viewing, not for reuse in a sticker.
    if (VIEW_ONCE_ENVELOPES.some(name => content[name]) || USER_MEDIA.some(name => content[name]?.viewOnce)) return undefined;
    if (content.pollUpdateMessage || USER_MEDIA.some(name => content[name]) || typeof content.conversation === 'string' || content.extendedTextMessage) return content;
    const wrappers = MESSAGE_ENVELOPES.filter(name => content[name]?.message);
    if (wrappers.length !== 1) return undefined;
    crossed.push(wrappers[0]);
    content = content[wrappers[0]].message;
  }
  return undefined;
}

function failure(code, message, messageId) {
  const error = new Error(message);
  error.code = code;
  if (messageId) error.messageId = messageId;
  return error;
}

export function parseClaimMessage(message, connectedAt = 0) {
  const key = message?.key;
  if (!key || key.fromMe || !privateJid(key.remoteJid) || typeof key.id !== 'string' || !key.id || key.id.length > 160 || key.participant) return undefined;
  const timestamp = Number(message.messageTimestamp);
  if (!Number.isFinite(timestamp) || timestamp < connectedAt - 5 || timestamp > Date.now() / 1000 + 60) return undefined;
  const text = message.message?.conversation ?? message.message?.extendedTextMessage?.text;
  if (typeof text !== 'string') return undefined;
  const match = /^(?:Sticker )?ZAP ([A-Za-z0-9_-]{22})$/.exec(text);
  if (!match || Buffer.from(match[1], 'base64url').toString('base64url') !== match[1]) return undefined;
  return { providerMessageId: key.id, recipient: key.remoteJid, code: match[1], senderAliases: senderAliases(key) };
}

export function parseReverseMessage(message, connectedAt = 0) {
  const key = message?.key, now = Date.now() / 1000, timestamp = Number(message?.messageTimestamp);
  if (!key || key.fromMe || !privateJid(key.remoteJid) || key.remoteJid.length > 160 || key.participant
    || typeof key.id !== 'string' || !key.id || key.id.length > 160 || !Number.isFinite(timestamp)
    || timestamp < Math.max(connectedAt - 5, now - 120) || timestamp > now + 60) return undefined;
  const base = {recipient: key.remoteJid, providerMessageId: key.id, senderAliases: senderAliases(key)};
  const wrappers = [], content = incomingContent(message.message, wrappers);
  const text = content?.conversation ?? content?.extendedTextMessage?.text;
  if (typeof text === 'string') {
    const normalized = text.trim();
    if (/^(?:\/?aide|\/?help)$/i.test(normalized)) return {...base, kind: 'help'};
    const language = /^\/(?:lang|language)(?:\s+(\S{1,24}))?$/i.exec(normalized);
    if (language) return {...base, kind: 'command', command: 'lang', locale: botLocale(language[1])};
    const command = /^\/(create|end|cancel|menu|edit|diag)$/i.exec(normalized)?.[1].toLowerCase();
    if (command) return {...base, kind: 'command', command};
    return {...base, kind: 'text', text: normalized.slice(0, 1024)};
  }
  const update = content?.pollUpdateMessage;
  if (update) {
    const pollMessageId = update.pollCreationMessageKey?.id, vote = update.vote;
    if (typeof pollMessageId !== 'string' || !pollMessageId || pollMessageId.length > 160
      || !(vote?.encIv instanceof Uint8Array) || vote.encIv.length !== 12
      || !(vote.encPayload instanceof Uint8Array) || vote.encPayload.length < 16 || vote.encPayload.length > 1024) return;
    return {...base, kind:'poll_vote', pollMessageId, vote:{encIv:Buffer.from(vote.encIv), encPayload:Buffer.from(vote.encPayload)}};
  }
  const sticker = content?.stickerMessage;
  if (sticker) return {...base, kind: 'sticker', sticker, audio: incomingStickerAudio(sticker), messageKey: {...key}, wrappers, fields: incomingStickerFields(sticker)};
  if (content?.audioMessage) return {...base, kind: 'audio', audio: content.audioMessage, mediaType: 'audio', messageKey: {...key}};
  if (content?.documentMessage && audioDocument(content.documentMessage)) return {...base, kind: 'audio', audio: content.documentMessage, mediaType: 'document', messageKey: {...key}};
  if (content && USER_MEDIA.some(name => content[name])) return {...base, kind: 'unsupported'};
  return undefined;
}

/** No network access is made until connect() is explicitly called. A regular
 * service never displays a QR; only pair.mjs opts into an interactive callback. */
export function createWhatsAppTransport({
  authDir, authKey, expectedNumber, soundEnabled = false, onClaim = async () => {}, onReceipt = async () => {}, onInbound = () => {},
  allowPairing = false, onQr, onState = noop, onDiagnostic = noop, paused = false,
  loadBaileys = loadBaileysPrivately, authStoreFactory = openAuthStore,
  reconnect = true, connectionTimeoutMs = 45_000, sessionWatchMs = 0, readyDelayMs = 5_000
}) {
  let state = 'idle', stopped = false, socket, store, safety, baileys, connecting, reconnectTimer, connectionTimer;
  let watchTimer, releaseTimer, rejected;
  const watching = Number.isSafeInteger(sessionWatchMs) && sessionWatchMs > 0;
  const handshakeTimeout = Number.isSafeInteger(connectionTimeoutMs) && connectionTimeoutMs > 0 ? connectionTimeoutMs : 45_000;
  let attempt = 0, connectedAt = 0, inboundPending = 0, textPending = 0, sendTail = Promise.resolve();
  let webVersion, webVersionFetchedAt = 0;
  let inboundTail = Promise.resolve();
  const sent = new Map();
  const waiting = new AbortController();
  const setState = next => { if (next === state) return; state = next; try { onState(next); } catch {} };
  const handlers = new Map();

  function removeHandlers(target) {
    const entries = handlers.get(target);
    if (!entries) return;
    for (const [event, fn] of entries) target.ev.off(event, fn);
    handlers.delete(target);
  }
  function endSocket(target, reason) {
    if (!target) return;
    if (socket === target) { clearTimeout(connectionTimer); connectionTimer = undefined; }
    removeHandlers(target);
    try { target.end(new Error(reason)); } catch {}
    if (socket === target) socket = undefined;
  }
  function listen(target, event, handler) {
    target.ev.on(event, handler);
    const entries = handlers.get(target) ?? [];
    entries.push([event, handler]); handlers.set(target, entries);
  }
  function releaseStore() {
    try { store?.close(); } catch {}
    store = undefined; safety = undefined;
  }
  function scheduleWatch() {
    if (!watching || stopped || watchTimer) return;
    watchTimer = setTimeout(() => { watchTimer = undefined; connect().catch(noop); }, sessionWatchMs);
    watchTimer.unref();
  }
  /** These states end only through the private pairing or safety command. A
   * watching service gives the session lock back, so that command can run
   * beside it, then reads the stored session again by itself. No socket is
   * created until that session has changed or its hold has been lifted. */
  function park(next, settleMs = 2_000) {
    setState(next);
    if (!watching || stopped) return;
    clearTimeout(reconnectTimer); reconnectTimer = undefined;
    endSocket(socket, 'WhatsApp is waiting for the administrator.');
    clearTimeout(releaseTimer); releaseTimer = undefined;
    const held = store;
    // A socket that has just closed may still flush a pending key write.
    if (settleMs > 0) {
      releaseTimer = setTimeout(() => { releaseTimer = undefined; if (store === held && !socket && !connecting) releaseStore(); }, settleMs);
      releaseTimer.unref();
    } else releaseStore();
    scheduleWatch();
  }
  async function resolveWebVersion() {
    if (webVersionFetchedAt && Date.now() - webVersionFetchedAt < 6 * 60 * 60_000) return webVersion;
    webVersion ??= baileys.DEFAULT_CONNECTION_CONFIG?.version;
    if (typeof baileys.fetchLatestWaWebVersion !== 'function') return webVersion;
    try {
      const result = await baileys.fetchLatestWaWebVersion({signal: AbortSignal.any([waiting.signal, AbortSignal.timeout(8_000)])});
      if (result.isLatest && Array.isArray(result.version) && result.version.length === 3
        && result.version.every(value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff)) {
        webVersion = [...result.version];
        safety?.report('web_version_live');
      } else safety?.report('web_version_fallback');
    } catch { safety?.report('web_version_fallback'); }
    webVersionFetchedAt = Date.now();
    return webVersion;
  }
  function scheduleReconnect() {
    if (stopped || !reconnect || reconnectTimer) return;
    let minimumWait = 0;
    try { minimumWait = safety?.connectionDelay() ?? 0; }
    catch { park('paused'); return; }
    if (!safety && attempt >= 8) { setState('error'); return; }
    setState(safety?.isPaused() ? 'cooldown' : 'reconnecting');
    const wait = Math.max(minimumWait, Math.min(30_000, 1000 * 2 ** attempt++)) + Math.floor(Math.random() * 500);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect().catch(() => { if (!stopped) scheduleReconnect(); });
    }, wait);
    reconnectTimer.unref();
  }
  function emitReceipt(key) {
    if (key?.fromMe !== true || !privateJid(key.remoteJid) || key.remoteJid.length > 160 || typeof key.id !== 'string' || !key.id || key.id.length > 160) return;
    const saved = sent.get(key.id);
    if (saved && key.remoteJid !== saved.recipient) return;
    sent.delete(key.id);
    // Persisted HMAC(message ID, recipient) is authoritative, including after a
    // restart that loses this process's optional send cache. Unknown IDs are ignored by the store.
    Promise.resolve(onReceipt({ messageId: key.id, recipient: key.remoteJid, state: 'delivered' })).catch(noop);
  }
  async function start() {
    if (stopped) throw failure('unavailable', 'WhatsApp transport is closed.');
    if (socket && ['connecting', 'connected'].includes(state)) return;
    if (!baileys) { baileys = await loadBaileys(); installSoundStickerDecoder(baileys.proto); }
    if (stopped) return;
    if (!store) store = authStoreFactory({ authDir, authKey, initAuthCreds: baileys.initAuthCreds, BufferJSON: baileys.BufferJSON, proto: baileys.proto });
    if (!safety) safety = new TransportSafety({read: () => store.readSafetyState?.(), write: value => store.saveSafetyState?.(value), onEvent: onDiagnostic, readyDelayMs});
    if (paused) safety.pause('operator');
    const hold = safety.status().paused?.reason;
    if (hold && hold !== 'unstable_connection') { park(hold === 'logged_out' ? 'logged_out' : 'paused', 0); return; }
    // An identity that WhatsApp or the account check has just refused is not
    // tried again: only a new private association changes it.
    const identity = store.state.creds.me?.id;
    if (rejected && rejected.identity === identity) { park(rejected.state, 0); return; }
    rejected = undefined;
    // QR-linked sessions persist `me`; Baileys' `registered` flag can remain
    // false. Use the same identity that its login handshake consumes.
    if (!privateJid(identity) && !allowPairing) { park('needs_pairing', 0); return; }
    for (;;) {
      if (stopped) return;
      let wait;
      try { wait = safety.connectionDelay(); }
      catch { park('paused', 0); return; }
      if (!wait) break;
      setState(safety.isPaused() ? 'cooldown' : 'reconnecting');
      await sleep(wait, undefined, {signal: waiting.signal, ref: false});
    }
    const version = await resolveWebVersion();
    if (stopped) return;
    safety.recordConnection();
    setState('connecting');
    const target = baileys.default({
      auth: store.state, logger: silentLogger, printQRInTerminal: false,
      ...(version ? {version} : {}),
      browser: baileys.Browsers?.ubuntu?.('Zapstick') ?? ['Zapstick', 'Chrome', '1.0.0'],
      syncFullHistory: false, shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false, emitOwnEvents: false, enableRecentMessageCache: false,
      maxMsgRetryCount: 0, connectTimeoutMs: 20_000, defaultQueryTimeoutMs: 15_000,
      shouldIgnoreJid: jid => !privateJid(jid), getMessage: async () => undefined
    });
    socket = target;
    // The SDK's connectTimeoutMs covers the WebSocket, not every authentication
    // step. An open socket can otherwise leave this process 'connecting' forever.
    connectionTimer = setTimeout(() => {
      if (stopped || socket !== target || state !== 'connecting') return;
      safety.report('connection_timeout', 408);
      try { safety.failed({statusCode: 408}, {connection: true}); } catch {}
      endSocket(target, 'WhatsApp authentication did not complete in time.');
      setState('disconnected'); scheduleReconnect();
    }, handshakeTimeout);
    connectionTimer.unref();
    listen(target, 'creds.update', update => {
      Promise.resolve(store.saveCreds(update)).catch(() => {
        setState('error'); endSocket(target, 'WhatsApp session persistence failed.');
      });
    });
    listen(target, 'connection.update', update => {
      if (stopped || socket !== target) return;
      if (update.qr) {
        if (allowPairing && typeof onQr === 'function') {
          // pair.mjs owns the longer private, interactive QR deadline.
          clearTimeout(connectionTimer); connectionTimer = undefined;
          onQr(update.qr);
        }
        else { rejected = {identity: store.state.creds.me?.id, state: 'needs_pairing'}; endSocket(target, 'Private association is required.'); park('needs_pairing'); }
      }
      if (update.connection === 'open') {
        const ownNumber = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(target.user?.id ?? '')?.[1];
        if (expectedNumber && ownNumber !== expectedNumber) {
          rejected = {identity: store.state.creds.me?.id, state: 'wrong_account'};
          endSocket(target, 'The associated account does not match the configured bot.'); park('wrong_account'); return;
        }
        // The persistent connection budget is not reset by a brief successful
        // handshake. Repeated open/close cycles still trigger the cooldown.
        clearTimeout(connectionTimer); connectionTimer = undefined;
        safety.connected(); attempt = 0; connectedAt = Math.floor(Date.now() / 1000); setState('connected');
      } else if (update.connection === 'close') {
        // A 405 can reject a stale advertised client revision. Refresh the
        // official Web manifest on the next already-budgeted attempt.
        if (protocolStatus(update.lastDisconnect?.error) === 405) webVersionFetchedAt = 0;
        try { safety.failed(update.lastDisconnect?.error, {connection: true}); } catch {}
        endSocket(target, 'WhatsApp connection closed.');
        setState('disconnected');
        if (safety.isPaused()) park(safety.status().paused?.reason === 'logged_out' ? 'logged_out' : 'paused');
        else if (!stopped) scheduleReconnect();
      }
    });
    listen(target, 'messages.upsert', event => {
      if (state !== 'connected' || safety.isPaused() || event.type !== 'notify' || event.requestId) return;
      for (const message of (event.messages ?? []).slice(0, 100)) {
        const claim = parseClaimMessage(message, connectedAt), incoming = claim ? undefined : parseReverseMessage(message, connectedAt);
        if ((!claim && !incoming) || inboundPending >= 32) continue;
        inboundPending++;
        // Keep arrival order while consulting the session's existing local
        // LID/phone mapping. This lookup makes no contact or directory query.
        const operation = inboundTail.then(async () => {
          if (stopped || socket !== target || state !== 'connected') return;
          const parsed = claim ?? incoming;
          if (parsed.recipient.endsWith('@lid') && !parsed.senderAliases.some(jid => jid.endsWith('@s.whatsapp.net'))) {
            try {
              const phone = await target.signalRepository?.lidMapping?.getPNForLID?.(parsed.recipient);
              if (privateJid(phone) && phone.endsWith('@s.whatsapp.net') && phone.length <= 160) parsed.senderAliases.push(phone.replace(/:\d+(?=@)/, ''));
            } catch { /* A hidden number simply keeps the language fallback. */ }
          }
          if (stopped || socket !== target || state !== 'connected') return;
          return claim ? onClaim(parsed) : onInbound(parsed);
        }).catch(noop).finally(() => inboundPending--);
        inboundTail = operation;
      }
    });
    listen(target, 'messages.update', updates => {
      for (const update of updates ?? []) if ([3, 4, 5].includes(update.update?.status)) emitReceipt(update.key);
    });
    listen(target, 'message-receipt.update', updates => {
      for (const update of updates ?? []) if (update.receipt?.receiptTimestamp || update.receipt?.readTimestamp || update.receipt?.playedTimestamp) emitReceipt(update.key);
    });
  }
  async function connect() {
    if (connecting) return connecting;
    connecting = start().catch(error => {
      // The private pairing or safety command owns the session for a moment.
      if (watching && error?.code === 'session_in_use' && WAITING.has(state)) { scheduleWatch(); return; }
      setState('error');
      scheduleWatch();
      throw error;
    }).finally(() => { connecting = undefined; });
    return connecting;
  }

  async function reserveRelay(target, signal) {
    const started = Date.now();
    const abort = signal ? AbortSignal.any([signal, waiting.signal]) : waiting.signal;
    for (;;) {
      if (abort.aborted) throw failure('expired', 'WhatsApp send was cancelled.');
      if (stopped || state !== 'connected' || socket !== target || !safety || safety.isPaused()) throw failure('unavailable', 'WhatsApp is not connected.');
      const wait = safety.sendDelay();
      if (!wait) { safety.recordSend(); return; }
      if (Date.now() - started + wait > 15_000) {
        safety.report('local_rate_limited');
        throw failure('unavailable', 'WhatsApp sending budget is busy.');
      }
      await sleep(wait, undefined, {signal: abort, ref: false});
    }
  }

  async function relayMessage(target, recipient, message, options) {
    let timer;
    try {
      await Promise.race([
        target.relayMessage(recipient, message, options),
        new Promise((_, reject) => { timer = setTimeout(() => reject(failure('delivery_unknown', 'WhatsApp acknowledgement is unknown.')), 15_000); timer.unref(); }),
      ]);
      safety?.succeeded();
    } catch (error) {
      try { safety?.failed(error); } catch {}
      if (safety?.isPaused()) {
        clearTimeout(reconnectTimer); reconnectTimer = undefined;
        endSocket(target, 'WhatsApp sends are paused.'); park('paused');
      }
      // A failed acknowledgement must never cause an automatic second send.
      throw failure('delivery_unknown', 'WhatsApp acknowledgement is unknown.');
    } finally { clearTimeout(timer); }
  }

  async function performSend({ recipient, webpPath, oggPath, kind, duration, signal, onHandoff }) {
    if (stopped || state !== 'connected' || !socket) throw failure('unavailable', 'WhatsApp is not connected.');
    if (!privateJid(recipient)) throw failure('invalid_recipient', 'Invalid WhatsApp conversation.');
    if (signal?.aborted) throw failure('expired', 'The transfer has expired.');
    if (!['static', 'animated'].includes(kind)) throw failure('invalid_media', 'Invalid sticker kind.');
    if (oggPath && (!soundEnabled || kind !== 'animated' || !Number.isFinite(duration) || duration <= 0 || duration > 10)) throw failure('unsupported_sound', 'Native sticker sound is not enabled.');
    const currentSocket = socket;
    let handedOff = false, messageId;
    const check = () => {
      if (signal?.aborted) throw failure('expired', 'The transfer has expired.');
      if (stopped || socket !== currentSocket || state !== 'connected') throw failure('unavailable', 'WhatsApp is not connected.');
    };
    try {
      const visual = await readFile(webpPath); check();
      if (visual.length > 500 * 1024) throw failure('invalid_media', 'Sticker size exceeds the transfer limit.');
      const options = { upload: currentSocket.waUploadToServer, mediaUploadTimeoutMs: 15_000, logger: silentLogger };
      let audio;
      if (oggPath) {
        const ogg = await readFile(oggPath); check();
        if (ogg.length > 512 * 1024 || !ogg.subarray(0, 4).equals(Buffer.from('OggS'))) throw failure('invalid_media', 'Invalid encoded sticker audio.');
        const prepared = await baileys.prepareWAMessageMedia({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: Math.max(1, Math.ceil(duration)) }, options);
        check();
        if (!prepared.audioMessage) throw failure('invalid_media', 'Audio upload did not produce a message.');
        // Never a voice note: with that flag an iPhone shows the sound icon and plays nothing.
        audio = { ...prepared.audioMessage, mimetype: 'audio/ogg; codecs=opus', seconds: Math.max(1, Math.ceil(duration)) };
        delete audio.ptt;
        // Native stickers carry one, for a phone that streams the sound. Sent without it if it cannot be computed.
        const sidecar = await streamingSidecar({ sdk: baileys, audio: ogg, mediaKey: audio.mediaKey, fileEncSha256: audio.fileEncSha256 }).catch(() => undefined);
        check();
        if (sidecar) audio.streamingSidecar = sidecar;
      }
      const prepared = await baileys.prepareWAMessageMedia({ sticker: visual, isAnimated: kind === 'animated', width: 512, height: 512 }, options);
      check();
      if (!prepared.stickerMessage) throw failure('invalid_media', 'Sticker upload did not produce a message.');
      const ownJid = recipient.endsWith('@lid') ? currentSocket.user?.lid ?? currentSocket.user?.id : currentSocket.user?.id;
      const generated = baileys.generateWAMessageFromContent(recipient, prepared, { userJid: ownJid });
      messageId = generated.key?.id;
      if (!messageId) throw failure('invalid_media', 'Missing outgoing message identity.');
      const relay = async () => {
        check();
        await reserveRelay(currentSocket, signal);
        check();
        if (onHandoff) await onHandoff({ messageId });
        check();
        for (const [id, value] of sent) if (value.expiresAt <= Date.now()) sent.delete(id);
        if (sent.size >= 100) sent.delete(sent.keys().next().value);
        sent.set(messageId, { recipient, expiresAt: Date.now() + 10 * 60_000 });
        handedOff = true;
        await relayMessage(currentSocket, recipient, generated.message, { messageId });
        if (signal?.aborted) throw failure('delivery_unknown', 'The WhatsApp acknowledgement is unknown.', messageId);
        return { messageId };
      };
      return audio ? await withSoundSticker({ proto: baileys.proto, message: generated.message, audio }, relay) : await relay();
    } catch (error) {
      if (handedOff) throw failure('delivery_unknown', 'The WhatsApp acknowledgement is unknown.', messageId);
      if (['expired', 'unavailable', 'invalid_media', 'unsupported_sound', 'invalid_recipient'].includes(error?.code)) throw error;
      throw failure('unavailable', 'WhatsApp could not prepare this sticker.');
    }
  }

  return {
    connect,
    isReady: () => !stopped && state === 'connected' && !!socket && !safety?.isPaused(),
    getState: () => state,
    send(options) {
      if (textPending >= 16) return Promise.reject(failure('unavailable', 'WhatsApp reply queue is full.'));
      textPending++;
      const operation = sendTail.then(() => performSend(options)).finally(() => { textPending--; });
      sendTail = operation.catch(noop);
      return operation;
    },
    readPollVote(event, poll) { return decodePollChoice(baileys, event, poll); },
    sendPoll({recipient, title, choices, onPrepared}) {
      if (textPending >= 16) return Promise.reject(failure('unavailable', 'WhatsApp reply queue is full.'));
      textPending++;
      const operation = sendTail.then(async () => {
        if (stopped || state !== 'connected' || !socket || !privateJid(recipient) || typeof title !== 'string'
          || !title || title.length > 256 || !validPollChoices(choices) || typeof onPrepared !== 'function') throw failure('unavailable', 'Poll unavailable.');
        const target = socket;
        const ownJid = recipient.endsWith('@lid') ? target.user?.lid ?? target.user?.id : target.user?.id;
        const creators = [...new Set([ownJid, target.user?.id, target.user?.lid].map(pollJid).filter(Boolean))].slice(0, 2);
        const secret = randomBytes(32);
        const content = baileys.proto.Message.fromObject({
          messageContextInfo:{messageSecret:secret},
          pollCreationMessageV3:{name:title, selectableOptionsCount:1, options:choices.map(choice => ({optionName:choice.label}))},
        });
        const generated = baileys.generateWAMessageFromContent(recipient, content, {userJid:ownJid});
        const messageId = generated.key?.id;
        if (!messageId || !creators.length) throw failure('unavailable', 'Poll unavailable.');
        await reserveRelay(target);
        await onPrepared({messageId, secret, creators});
        if (stopped || socket !== target || state !== 'connected') throw failure('unavailable', 'Poll unavailable.');
        await relayMessage(target, recipient, generated.message, {messageId, additionalNodes:[{tag:'meta', attrs:{polltype:'creation'}}]});
        return {messageId};
      }).finally(() => { textPending--; });
      sendTail = operation.catch(noop); return operation;
    },
    async downloadIncoming({message, type, maximum, signal, messageKey}) {
      if (stopped || state !== 'connected' || !baileys) throw failure('unavailable', 'WhatsApp is not connected.');
      try { return await downloadIncomingMedia(baileys, message, type, maximum, signal); }
      catch (error) {
        const field = {sticker: 'stickerMessage', audio: 'audioMessage', document: 'documentMessage'}[type];
        if (!field || !messageKey || !['http_404','http_410'].includes(error?.reason) || stopped || state !== 'connected' || signal?.aborted) throw error;
        // A forwarded attachment can reference an expired encrypted CDN object.
        // Ask the sender's device to restore that same media, once, using the
        // existing authenticated socket. No URL or chat history is retained.
        const target = socket;
        let timer, abort;
        try {
          await Promise.race([
            target.updateMediaMessage({key: messageKey, message: {[field]: message}}),
            new Promise((_, reject) => {
              abort = () => reject(error);
              timer = setTimeout(abort, 10_000); timer.unref();
              signal?.addEventListener('abort', abort, {once: true});
            }),
          ]);
        } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
        if (stopped || socket !== target || state !== 'connected' || signal?.aborted) throw error;
        return downloadIncomingMedia(baileys, message, type, maximum, signal);
      }
    },
    sendText({recipient, text}) {
      if (textPending >= 16) return Promise.reject(failure('unavailable', 'WhatsApp reply queue is full.'));
      textPending++;
      const operation = sendTail.then(async () => {
        if (stopped || state !== 'connected' || !socket || !privateJid(recipient) || typeof text !== 'string' || text.length > 1024) throw failure('unavailable', 'WhatsApp is not connected.');
        const currentSocket = socket, ownJid = recipient.endsWith('@lid') ? currentSocket.user?.lid ?? currentSocket.user?.id : currentSocket.user?.id;
        await reserveRelay(currentSocket);
        const generated = baileys.generateWAMessageFromContent(recipient, baileys.proto.Message.fromObject({conversation: text}), {userJid: ownJid});
        if (stopped || socket !== currentSocket || state !== 'connected') throw failure('unavailable', 'WhatsApp is not connected.');
        await relayMessage(currentSocket, recipient, generated.message, {messageId: generated.key.id});
      }).finally(() => { textPending--; });
      sendTail = operation.catch(noop); return operation;
    },
    async close() {
      if (stopped) return;
      stopped = true; clearTimeout(reconnectTimer); reconnectTimer = undefined;
      clearTimeout(watchTimer); clearTimeout(releaseTimer); watchTimer = releaseTimer = undefined;
      waiting.abort();
      endSocket(socket, 'WhatsApp bridge is stopping.');
      await connecting?.catch(noop);
      await sendTail;
      store?.close(); store = undefined; sent.clear(); setState('closed');
    }
  };
}
