import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url), sharp = require('sharp'), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const transpile = (file, module) => ts.transpileModule(fs.readFileSync(path.resolve(root, file), 'utf8'), {compilerOptions: {target: ts.ScriptTarget.ES2022, module}}).outputText;
/** `webp-encoder.ts` on its own, with the fallback module replaced: it starts a worker, which Node has not. */
function encoder(fallback) {
  const loaded = {exports: {}};
  new Function('require', 'module', 'exports', transpile('lib/stickers/webp-encoder.ts', ts.ModuleKind.CommonJS))(specifier => {
    assert.equal(specifier, './webp-fallback');
    return fallback();
  }, loaded, loaded.exports);
  return loaded.exports;
}
const blob = type => new Blob([new Uint8Array(4)], {type});
/** A canvas that answers a WebP request the way a given browser does. */
function canvas(answer) {
  const asked = [];
  return {asked, toBlob(callback, type, quality) { asked.push([type, quality]); queueMicrotask(() => callback(answer())); }};
}

test('a browser that encodes WebP is used as before and never loads the fallback', async () => {
  const {encodeWebp} = encoder(() => assert.fail('The fallback must not be loaded.'));
  const chrome = canvas(() => blob('image/webp'));
  assert.equal((await encodeWebp(chrome, .68)).type, 'image/webp');
  assert.equal((await encodeWebp(chrome, .5)).type, 'image/webp');
  assert.deepEqual(chrome.asked, [['image/webp', .68], ['image/webp', .5]]);
});

test('a browser that answers with a PNG, as Safari does, goes through the software encoder from then on', async () => {
  const sent = [];
  const {encodeWebp} = encoder(() => ({canvasToSoftwareWebp: async (source, quality) => { sent.push([source, quality]); return blob('image/webp'); }}));
  const safari = canvas(() => blob('image/png'));
  assert.equal((await encodeWebp(safari, .68)).type, 'image/webp');
  assert.equal((await encodeWebp(safari, .34)).type, 'image/webp');
  // Asked once: the following frames do not pay for a PNG nobody wants.
  assert.deepEqual(safari.asked, [['image/webp', .68]]);
  assert.deepEqual(sent, [[safari, .68], [safari, .34]]);
});

test('a failing fallback, or a browser that stops encoding, is reported as an encoding error', async () => {
  let calls = 0;
  const {encodeWebp, WebpEncodingError} = encoder(() => ({canvasToSoftwareWebp: async () => { calls++; throw new WebpEncodingError(); }}));
  // No blob at all: this frame tries the fallback, and the browser is asked again next time.
  const silent = canvas(() => null);
  await assert.rejects(encodeWebp(silent, .9), WebpEncodingError);
  await assert.rejects(encodeWebp(silent, .9), WebpEncodingError);
  assert.equal(silent.asked.length, 2);
  assert.equal(calls, 2);
  let answers = 0;
  const failing = canvas(() => answers++ ? null : blob('image/webp'));
  assert.equal((await encodeWebp(failing, .9)).type, 'image/webp');
  await assert.rejects(encodeWebp(failing, .9), WebpEncodingError);
  assert.equal(calls, 2, 'a browser with a WebP encoder never falls back');
});

test('an aborted export stops waiting for its frame', async () => {
  const {encodeWebp} = encoder(() => ({canvasToSoftwareWebp: () => new Promise(() => {})}));
  const gone = new Error('cancelled'), controller = new AbortController();
  controller.abort(gone);
  await assert.rejects(encodeWebp(canvas(() => blob('image/webp')), .9, controller.signal), gone);
  const later = new AbortController(), pending = encodeWebp(canvas(() => blob('image/png')), .9, later.signal);
  setTimeout(() => later.abort(gone), 5);
  await assert.rejects(pending, gone);
});

test('the locked WebAssembly encoder accepts our settings and keeps transparency', async () => {
  const {WEBP_ENCODER_OPTIONS, WEBP_RUNTIME_PATH} = await import(`data:text/javascript;base64,${Buffer.from(transpile('lib/stickers/webp-software.ts', ts.ModuleKind.ESNext)).toString('base64')}`);
  const manifest = require.resolve('@jsquash/webp/package.json'), directory = path.join(path.dirname(manifest), 'codec', 'enc');
  // The served path names the version the prepare script copies.
  assert.equal(WEBP_RUNTIME_PATH, `/vendor/webp/${require(manifest).version}/`);
  assert.match(fs.readFileSync(path.resolve(root, 'scripts/prepare-webp-runtime.mjs'), 'utf8'), new RegExp(`VERSION='${require(manifest).version.replaceAll('.', '\\.')}'`));
  const W = 96, H = 64, pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x >= 16 && x < 80 && y >= 8 && y < 56) pixels.set([200, 40 + x, 90, 255], (y * W + x) * 4);
  for (const name of ['webp_enc_simd', 'webp_enc']) {
    const {default: factory} = await import(path.join(directory, `${name}.js`));
    const compiled = await WebAssembly.compile(fs.readFileSync(path.join(directory, `${name}.wasm`)));
    const codec = await factory({noInitialRun: true, instantiateWasm(imports, done) { const instance = new WebAssembly.Instance(compiled, imports); done(instance); return instance.exports; }});
    const sizes = [];
    for (const quality of [90, 68, 10]) {
      const bytes = codec.encode(pixels, W, H, {...WEBP_ENCODER_OPTIONS, quality});
      assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('latin1') + Buffer.from(bytes.subarray(8, 12)).toString('latin1'), 'RIFFWEBP', name);
      const decoded = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
      assert.deepEqual([decoded.info.width, decoded.info.height], [W, H]);
      // Alpha is kept exactly: a sticker's outline never frays.
      for (let i = 3; i < pixels.length; i += 4) assert.equal(decoded.data[i], pixels[i], `${name} alpha at ${i}`);
      const centre = (32 * W + 48) * 4;
      assert.ok(Math.abs(decoded.data[centre] - 200) < 24 && Math.abs(decoded.data[centre + 2] - 90) < 24, `${name} colour`);
      sizes.push(bytes.length);
    }
    assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `${name}: a lower quality is smaller (${sizes})`);
  }
});
