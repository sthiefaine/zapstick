import {createInterface} from 'node:readline/promises';
import {pathToFileURL} from 'node:url';
import {openAuthStore} from './auth.mjs';
import {loadBaileysPrivately} from './private-console.mjs';
import {TransportSafety} from './transport-safety.mjs';

/** A reason the administrator can act on. It never holds a number or a key. */
const stop = message => Object.assign(new Error(message), {operator: true});

/** Offline administration under the same exclusive session lock as the bot.
 * A paused or waiting bot leaves that lock free and reads the result again by
 * itself; a connected bot has to be stopped first. This command never creates
 * a WhatsApp socket or prints account credentials. */
export async function manageSafety({command = 'status', env = process.env, input = process.stdin, output = process.stdout} = {}) {
  if (!['status', 'pause', 'resume'].includes(command)) throw stop('Use: npm run safety -- status|pause|resume');
  if (!env.WHATSAPP_AUTH_DIR || !env.WHATSAPP_AUTH_KEY) throw stop('Configure the private auth directory and key.');
  if (command === 'resume') {
    if (!input.isTTY || !output.isTTY) throw stop('Resuming requires a private interactive administrator terminal.');
    if (env.WHATSAPP_BRIDGE_PAUSED === 'true') throw stop('Remove the operator pause setting before explicitly resuming.');
    const prompt = createInterface({input, output});
    let answer;
    try { answer = await prompt.question('Do not resume a blocked account. After reviewing the account status and resolving the issue, resume sending? [yes/N] '); }
    finally { prompt.close(); }
    if (answer.trim().toLowerCase() !== 'yes') return;
  }
  const baileys = await loadBaileysPrivately();
  let store;
  try {
    store = openAuthStore({authDir: env.WHATSAPP_AUTH_DIR, authKey: env.WHATSAPP_AUTH_KEY,
      initAuthCreds: baileys.initAuthCreds, BufferJSON: baileys.BufferJSON, proto: baileys.proto});
  } catch (error) {
    if (error?.code === 'session_in_use') throw stop('The bot is using this session: it is connected or reconnecting. Stop it first, or run this command again in a few seconds if its log shows paused, logged_out or needs_pairing.');
    if (error?.code === 'invalid_session_key') throw stop('The stored session cannot be read with the configured session key.');
    throw error;
  }
  try {
    const safety = new TransportSafety({read: () => store.readSafetyState(), write: value => store.saveSafetyState(value)});
    if (command === 'pause') safety.pause('operator');
    else if (command === 'resume') safety.resume();
    output.write(JSON.stringify(safety.status()) + '\n');
  } finally { store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  manageSafety({command: process.argv[2]}).catch(error => {
    process.stderr.write(`${error?.operator ? error.message : 'Offline safety command failed. Check the command, private configuration and session lock. Resume requires an interactive terminal and no operator pause setting.'}\n`);
    process.exitCode = 1;
  });
}
