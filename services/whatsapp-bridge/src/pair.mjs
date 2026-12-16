import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { openAuthStore } from './auth.mjs';
import { loadBaileysPrivately } from './private-console.mjs';
import { createWhatsAppTransport } from './transport.mjs';
import { SESSION_HOLDS, TransportSafety } from './transport-safety.mjs';

/** A reason the administrator can act on. It never holds a number, key or QR. */
const stop = message => Object.assign(new Error(message), {operator: true});
const noop = () => {};

async function ask(text, {input, output}) {
  const prompt = createInterface({ input, output });
  try { return await prompt.question(text); } finally { prompt.close(); }
}

/** Run `npm run pair` in an administrator's private interactive console, for
 * example a terminal opened in the bridge container. A bot that waits for an
 * association leaves the session free, so it does not have to be stopped; a
 * connected bot keeps the exclusive lock and this command refuses to run.
 * An association that WhatsApp no longer accepts is replaced in place. */
export async function pairInPrivateTerminal({ env = process.env, input = process.stdin, output = process.stdout, errorOutput = process.stderr,
  loadBaileys = loadBaileysPrivately, authStoreFactory = openAuthStore, createTransport = createWhatsAppTransport, question = ask, timeoutMs = 3 * 60_000 } = {}) {
  if (!input.isTTY || !output.isTTY || !errorOutput.isTTY) throw stop('Association requires a private interactive administrator terminal.');
  if (!env.WHATSAPP_AUTH_DIR || !env.WHATSAPP_AUTH_KEY || !/^[1-9]\d{7,14}$/.test(env.WHATSAPP_BOT_NUMBER ?? '')) throw stop('Configure the private session, key and dedicated bot number before association.');
  if (env.WHATSAPP_BRIDGE_PAUSED === 'true') throw stop('The operator pause is set. Remove it before a new association.');
  const baileys = await loadBaileys();
  let store;
  try { store = authStoreFactory({ authDir: env.WHATSAPP_AUTH_DIR, authKey: env.WHATSAPP_AUTH_KEY, initAuthCreds: baileys.initAuthCreds, BufferJSON: baileys.BufferJSON, proto: baileys.proto }); }
  catch (error) {
    if (error?.code === 'session_in_use') throw stop('The bot is using this session: it is connected or reconnecting, so no new association is needed. If its log shows needs_pairing, logged_out or paused, run this command again in a few seconds.');
    if (error?.code === 'invalid_session_key') throw stop('The stored session cannot be read with the configured session key.');
    throw error;
  }
  let transport;
  try {
    const safety = new TransportSafety({ read: () => store.readSafetyState(), write: value => store.saveSafetyState(value) });
    const hold = safety.status().paused;
    const obsolete = SESSION_HOLDS.has(hold?.reason);
    // An account, rate or operator hold is not lifted by scanning a new code.
    if (hold && !obsolete && hold.reason !== 'unstable_connection') throw stop(`A safety hold is active (${hold.reason}${hold.code ? ' ' + hold.code : ''}). A new association does not lift it: check the account on the phone, then run "npm run safety -- resume".`);
    let wait = 0;
    try { wait = safety.connectionDelay(); } catch {}
    if (wait > 60_000) throw stop(`Too many recent connection attempts. Run this command again in about ${Math.ceil(wait / 60_000)} minutes.`);
    const replace = obsolete || !!store.state.creds.me?.id;
    const answer = await question(replace
      ? `Private console only. ${obsolete ? `WhatsApp no longer accepts the stored association (${hold.reason}${hold.code ? ' ' + hold.code : ''}).` : 'An association is already stored.'} Erase it and link this device again with a new QR? [yes/N] `
      : 'Private console only. The next QR links this device to your WhatsApp Business account. Continue? [yes/N] ', { input, output });
    if (answer.trim().toLowerCase() !== 'yes') return { paired: false };
    if (replace) { store.resetSession(); safety.releaseSessionHold(); }
    const { default: qr } = await import('qrcode-terminal');
    let finish, code;
    const outcome = new Promise((resolve, reject) => { finish = { resolve, reject }; });
    // A connection error can occur before connect() resolves. Keep that rejection
    // handled while preserving it for the awaited outcome below.
    outcome.catch(noop);
    const timeout = setTimeout(() => finish.reject(stop('No phone linked this device within three minutes. Run the command again.')), timeoutMs);
    const interrupted = () => finish.reject(stop('Private association interrupted.'));
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
    try {
      transport = createTransport({
        authDir: env.WHATSAPP_AUTH_DIR, authKey: env.WHATSAPP_AUTH_KEY, expectedNumber: env.WHATSAPP_BOT_NUMBER,
        allowPairing: true, soundEnabled: false, loadBaileys: async () => baileys, authStoreFactory: () => store,
        // Numeric protocol codes only, as in the service log.
        onDiagnostic(event) { if (event?.code !== undefined) code = event.code; },
        onQr(value) {
          qr.generate(value, { small: true }, rendered => errorOutput.write(`\n${rendered}\n`));
          output.write('In WhatsApp Business: Settings > Linked devices > Link a device.\n');
        },
        onState(state) {
          if (state === 'connected') finish.resolve({ paired: true });
          else if (state === 'wrong_account') finish.reject(stop('The phone that scanned the code is not the configured bot number. Remove this new linked device on that phone, then run the command again and scan with the bot account.'));
          else if (['logged_out', 'paused'].includes(state)) finish.reject(stop(`WhatsApp refused the connection${code ? ` (code ${code})` : ''}. Check the account on the phone before another attempt.`));
          else if (state === 'error') finish.reject(stop('The WhatsApp connection could not be prepared. Check the configuration and the network, then run the command again.'));
        }
      });
      await transport.connect().catch(noop);
      const result = await outcome;
      output.write('WhatsApp device associated. A running bot connects by itself within a few seconds; start it if it was stopped.\n');
      return result;
    } finally {
      clearTimeout(timeout);
      process.off('SIGINT', interrupted); process.off('SIGTERM', interrupted);
      await transport?.close();
    }
  } finally { store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  pairInPrivateTerminal().catch(error => {
    process.stderr.write(`${error?.operator ? error.message : 'Private association failed. Check the terminal, configuration and account on your phone.'}\n`);
    process.exitCode = 1;
  });
}
