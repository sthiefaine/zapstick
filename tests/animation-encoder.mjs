import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function moduleFromTS(path) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const {changedRect, planFrame} = await moduleFromTS('../lib/stickers/webp-delta.ts');
const {ANIMATION_BYTES, FIRST_ENCODING, PROBE_QUALITIES, TYPICAL_SIZES, nextEncoding, qualityModel, sizeAt} = await moduleFromTS('../lib/stickers/animation-budget.ts');
const {muxWebp} = await moduleFromTS('../lib/stickers/webp-mux.ts');

const W = 64, H = 48;
const frame = (color = [0, 0, 0, 0]) => { const data = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < data.length; i += 4) data.set(color, i); return data; };
const fill = (data, x, y, width, height, color) => { for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) data.set(color, (j * W + i) * 4); return data; };
/** What a WebP viewer does with a frame: replace the rectangle, or blend it over what it shows. */
function display(shown, patch) {
  const out = shown.slice();
  for (let row = 0; row < patch.height; row++) for (let column = 0; column < patch.width; column++) {
    const from = (row * patch.width + column) * 4, to = ((patch.y + row) * W + patch.x + column) * 4, alpha = patch.pixels[from + 3];
    if (!patch.blend || alpha === 255) out.set(patch.pixels.subarray(from, from + 4), to);
    else assert.equal(alpha, 0, 'a blended frame only carries opaque or absent pixels');
  }
  return out;
}
/** Same picture: transparent pixels are equal whatever colour they carry. */
function assertSame(a, b) {
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] === 0 && b[i + 3] === 0) continue;
    assert.deepEqual(Array.from(a.subarray(i, i + 4)), Array.from(b.subarray(i, i + 4)), `pixel ${i / 4 % W},${Math.floor(i / 4 / W)}`);
  }
}

test('the changed rectangle is the smallest even-aligned box around what differs', () => {
  const a = frame([10, 20, 30, 255]);
  assert.equal(changedRect(a, a.slice(), W, H), null);
  const b = fill(a.slice(), 21, 9, 5, 3, [200, 0, 0, 255]);
  assert.deepEqual(changedRect(a, b, W, H), {x: 20, y: 8, width: 6, height: 4});
  const c = fill(fill(a.slice(), 0, 0, 1, 1, [1, 1, 1, 255]), W - 1, H - 1, 1, 1, [1, 1, 1, 255]);
  assert.deepEqual(changedRect(a, c, W, H), {x: 0, y: 0, width: W, height: H});
  // One step on one channel is a change: nothing is tolerated.
  assert.deepEqual(changedRect(a, fill(a.slice(), 30, 30, 1, 1, [10, 20, 31, 255]), W, H), {x: 30, y: 30, width: 1, height: 1});
  // Colour under a transparent pixel is not a change, alpha is.
  const clear = frame([9, 9, 9, 0]);
  assert.equal(changedRect(frame([0, 0, 0, 0]), clear, W, H), null);
  assert.deepEqual(changedRect(clear, fill(clear.slice(), 4, 4, 2, 2, [9, 9, 9, 1]), W, H), {x: 4, y: 4, width: 2, height: 2});
  assert.throws(() => changedRect(a, new Uint8ClampedArray(8), W, H), RangeError);
  // Buffers that do not start on a 32-bit boundary take the slower path with the same answer.
  const shifted = new Uint8ClampedArray(new ArrayBuffer(W * H * 4 + 8), 1, W * H * 4); shifted.set(b);
  assert.deepEqual(changedRect(a, shifted, W, H), {x: 20, y: 8, width: 6, height: 4});
});

test('an opaque change is planned both whole and with its unchanged squares left out, and both rebuild the picture', () => {
  const shown = frame([10, 20, 30, 255]);
  // Two touches far apart: the rectangle spans both, most of its squares did not change.
  const next = fill(fill(shown.slice(), 2, 2, 4, 4, [250, 0, 0, 255]), 50, 40, 6, 6, [0, 250, 0, 255]);
  const plan = planFrame(shown, next, W, H);
  assert.deepEqual({x: plan.whole.x, y: plan.whole.y, width: plan.whole.width, height: plan.whole.height}, {x: 2, y: 2, width: 54, height: 44});
  assert.equal(plan.whole.blend, false); assert.ok(plan.sparse); assert.equal(plan.sparse.blend, true);
  assertSame(display(shown, plan.whole), next); assertSame(display(shown, plan.sparse), next);
  const carried = patch => { let n = 0; for (let i = 3; i < patch.pixels.length; i += 4) if (patch.pixels[i]) n++; return n; };
  assert.equal(carried(plan.whole), 54 * 44);
  assert.ok(carried(plan.sparse) <= 16 * 16 * 2, 'only the squares that changed are sent');
  assert.ok(carried(plan.sparse) >= 4 * 4 + 6 * 6);
  // The inputs are left as they were.
  assertSame(shown, frame([10, 20, 30, 255]));
  assert.equal(planFrame(next, next.slice(), W, H), null);
});

test('a change that removes or thins pixels replaces its rectangle instead of blending', () => {
  const shown = fill(frame(), 8, 8, 20, 20, [200, 100, 0, 255]);
  const erased = fill(shown.slice(), 12, 12, 4, 4, [0, 0, 0, 0]);
  let plan = planFrame(shown, erased, W, H);
  assert.equal(plan.sparse, null); assert.equal(plan.whole.blend, false); assertSame(display(shown, plan.whole), erased);
  const thinned = fill(shown.slice(), 12, 12, 4, 4, [200, 100, 0, 128]);
  plan = planFrame(shown, thinned, W, H);
  assert.equal(plan.sparse, null); assertSame(display(shown, plan.whole), thinned);
  // Soft edges that did not move stay under a blended frame untouched.
  const soft = fill(shown.slice(), 8, 8, 20, 1, [200, 100, 0, 90]), moved = fill(soft.slice(), 40, 30, 3, 3, [0, 0, 250, 255]);
  const far = fill(moved.slice(), 9, 20, 2, 2, [1, 2, 3, 255]);
  plan = planFrame(soft, far, W, H);
  assert.ok(plan.sparse, 'opaque changes around unchanged soft pixels can still be blended');
  assertSame(display(soft, plan.sparse), far); assertSame(display(soft, plan.whole), far);
});

test('random sequences of frames are rebuilt exactly, whichever plan each frame keeps', () => {
  let seed = 12345; const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let round = 0; round < 40; round++) {
    let shown = frame(round % 2 ? [40, 40, 40, 255] : [0, 0, 0, 0]), viewer = shown.slice();
    for (let step = 0; step < 6; step++) {
      const next = shown.slice();
      for (let touch = 0, touches = Math.floor(random() * 4); touch < touches; touch++) {
        const width = 1 + Math.floor(random() * 20), height = 1 + Math.floor(random() * 20), x = Math.floor(random() * (W - width)), y = Math.floor(random() * (H - height));
        fill(next, x, y, width, height, [Math.floor(random() * 256), Math.floor(random() * 256), Math.floor(random() * 256), [0, 255, 255, 255, 120][Math.floor(random() * 5)]]);
      }
      const plan = planFrame(shown, next, W, H);
      if (plan) {
        const patch = plan.sparse && random() < .5 ? plan.sparse : plan.whole;
        assert.equal(patch.x % 2, 0); assert.equal(patch.y % 2, 0); assert.ok(patch.x + patch.width <= W && patch.y + patch.height <= H);
        assert.equal(patch.pixels.length, patch.width * patch.height * 4);
        viewer = display(viewer, patch);
      }
      assertSame(viewer, next); shown = next;
    }
  }
});

test('frames keep their rectangle and blending through the muxer', async () => {
  // A minimal lossless still is enough: the muxer copies image chunks, it does not decode them.
  const still = (width, height) => { const chunk = new Uint8Array(8 + 6); chunk.set([86, 80, 56, 76, 6, 0, 0, 0, 0x2f]); const bits = (width - 1) | (height - 1) << 14; chunk[9] = bits & 255; chunk[10] = bits >>> 8 & 255; chunk[11] = bits >>> 16 & 255; chunk[12] = bits >>> 24 & 255; const file = new Uint8Array(12 + chunk.length); file.set([82, 73, 70, 70]); new DataView(file.buffer).setUint32(4, 4 + chunk.length, true); file.set([87, 69, 66, 80], 8); file.set(chunk, 12); return file; };
  const blob = muxWebp([{bytes: still(512, 512), duration: 100}, {bytes: still(40, 20), duration: 250, x: 12, y: 300, width: 40, height: 20, blend: true}, {bytes: still(2, 2), duration: 8, x: 510, y: 510, width: 2, height: 2}], {loopCount: 0});
  const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer), frames = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = String.fromCharCode(...bytes.subarray(offset, offset + 4)), size = view.getUint32(offset + 4, true), u24 = at => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16;
    if (name === 'ANMF') frames.push({x: u24(offset + 8) * 2, y: u24(offset + 11) * 2, width: u24(offset + 14) + 1, height: u24(offset + 17) + 1, duration: u24(offset + 20), blend: !(bytes[offset + 23] & 2), dispose: !!(bytes[offset + 23] & 1)});
    offset += 8 + size + size % 2;
  }
  assert.deepEqual(frames, [
    {x: 0, y: 0, width: 512, height: 512, duration: 100, blend: false, dispose: false},
    {x: 12, y: 300, width: 40, height: 20, duration: 250, blend: true, dispose: false},
    {x: 510, y: 510, width: 2, height: 2, duration: 8, blend: false, dispose: false},
  ]);
  for (const bad of [{x: 1}, {y: 3}, {x: -2}, {x: 500, width: 40}, {y: 500, height: 40}, {width: 0}, {x: 2.5}])
    assert.throws(() => muxWebp([{bytes: still(512, 512), duration: 100}, {bytes: still(40, 20), duration: 100, x: 0, y: 0, width: 40, height: 20, ...bad}]), /Image WebP invalide/, JSON.stringify(bad));
});

test('the size model follows measured bytes and never lets a lower quality count as larger', () => {
  assert.equal(qualityModel(new Map()), TYPICAL_SIZES);
  assert.equal(qualityModel(new Map([[.5, 100]])), TYPICAL_SIZES, 'without the first quality there is no reference');
  const model = qualityModel(new Map([[FIRST_ENCODING.quality, 1000], [.5, 700], [.34, 720], [.2, 400], [.1, 300]]));
  assert.deepEqual(model.map(([quality]) => quality), [FIRST_ENCODING.quality, .5, .34, .2, .1]);
  assert.deepEqual(model.map(([, size]) => size), [1, .7, .7, .4, .3]);
  assert.equal(sizeAt(model, 1), 1); assert.equal(sizeAt(model, .05), .3);
  assert.ok(Math.abs(sizeAt(model, .27) - .55) < 1e-9);
  for (let q = .1; q < .68; q += .01) assert.ok(sizeAt(TYPICAL_SIZES, q) <= sizeAt(TYPICAL_SIZES, q + .01) + 1e-12);
  assert.deepEqual([...PROBE_QUALITIES], [.5, .34, .2, .1]);
});

test('the next encoding gives up sharpness first, then images per second, and always ends', () => {
  // Slightly too large: same frame rate, a little less quality.
  const near = nextEncoding(FIRST_ENCODING, ANIMATION_BYTES * 1.1);
  assert.equal(near.fps, 12); assert.ok(near.quality < FIRST_ENCODING.quality && near.quality >= .5);
  // Far too large: fewer images per second.
  const far = nextEncoding(FIRST_ENCODING, ANIMATION_BYTES * 2.2);
  assert.ok(far.fps < 12); assert.ok(far.quality <= FIRST_ENCODING.quality);
  // Hopeless: the smallest encoding is still tried once, then nothing.
  const last = nextEncoding(FIRST_ENCODING, ANIMATION_BYTES * 50);
  assert.deepEqual(last, {fps: 5, quality: .1}); assert.equal(nextEncoding(last, ANIMATION_BYTES * 9), null);
  assert.equal(nextEncoding(FIRST_ENCODING, 0), null); assert.equal(nextEncoding(FIRST_ENCODING, NaN), null);
  // Whatever the sizes, the search never goes back up and stops within a few passes.
  for (const ratio of [1.01, 1.3, 2, 4, 9, 30]) {
    let encoding = FIRST_ENCODING, passes = 0;
    for (;;) {
      const next = nextEncoding(encoding, ANIMATION_BYTES * ratio);
      if (!next) break;
      assert.ok(next.fps < encoding.fps || next.fps === encoding.fps && next.quality < encoding.quality, JSON.stringify({ratio, encoding, next}));
      assert.ok(next.quality >= .1 && next.fps >= 5); encoding = next; assert.ok(++passes < 60);
    }
  }
  // A clip that barely reacts to quality loses frames instead of turning to mud.
  const flat = [[.68, 1], [.5, .97], [.34, .95], [.2, .93], [.1, .9]];
  assert.ok(nextEncoding(FIRST_ENCODING, ANIMATION_BYTES * 1.4, flat).fps < 12);
  // One that reacts strongly keeps its frame rate.
  const steep = [[.68, 1], [.5, .6], [.34, .4], [.2, .25], [.1, .15]];
  assert.equal(nextEncoding(FIRST_ENCODING, ANIMATION_BYTES * 1.4, steep).fps, 12);
});
