/** Inter-frame savings for an animated WebP. The format has no motion
 * compensation: a frame can only replace, or blend over, a rectangle of what
 * the viewer already shows. So a frame is reduced to what changed:
 * - it carries the smallest rectangle holding every changed pixel;
 * - inside it, the squares where nothing changed can be left transparent, when
 *   the frame can be blended over the previous ones.
 * Only strictly identical pixels count as unchanged. Tolerating small
 * differences, as libwebp's animation encoder does, was measured: it shrinks
 * animations with flat backgrounds but makes filmed pictures stick and lose
 * more than a lower quality would. Exact decisions can only save. */
export type FrameRect = {x: number; y: number; width: number; height: number};
/** RGBA rows of a rectangle, ready to encode. When `blend` is true its
 * transparent pixels keep what the viewer shows under them; otherwise the
 * rectangle replaces it. */
export type FramePatch = FrameRect & {pixels: Uint8ClampedArray; blend: boolean};
/** The two ways to send a change. `sparse` is missing when it would not differ
 * enough from `whole`, or when the frame cannot be blended. A transparent square
 * costs a hard edge against its neighbours, so `sparse` is worth keeping only
 * when it is clearly smaller: the caller encodes both and decides. */
export type FramePlan = {whole: FramePatch; sparse: FramePatch | null};
/** Side of the squares left transparent: the macroblock of lossy WebP, so a
 * square is either skipped or encoded whole. */
const BLOCK = 16;
/** What leaving squares out has to save, as a share of the frame, to be worth
 * their hard edges. Measured on filmed and drawn clips: under that, a slightly
 * lower quality gives a better picture for the same weight. */
export const SPARSE_SAVING = .15;

/** Two transparent pixels look the same whatever colour they carry. */
function differs(shown: Uint8ClampedArray, next: Uint8ClampedArray, at: number): boolean {
  const alpha = shown[at + 3];
  if (alpha !== next[at + 3]) return true;
  return alpha !== 0 && (shown[at] !== next[at] || shown[at + 1] !== next[at + 1] || shown[at + 2] !== next[at + 2]);
}

/** The smallest rectangle holding every pixel of `next` that differs from
 * `shown`, or null when none does. Its origin sits on the even grid that ANMF
 * offsets require. Both buffers are RGBA rows of `width` × `height` pixels. */
export function changedRect(shown: Uint8ClampedArray, next: Uint8ClampedArray, width: number, height: number): FrameRect | null {
  if (shown.length !== width * height * 4 || next.length !== shown.length) throw new RangeError('Frames must share the same size.');
  // Whole pixels are compared first: most of a sticker is identical from one frame to the next.
  const aligned = shown.byteOffset % 4 === 0 && next.byteOffset % 4 === 0;
  const before = aligned ? new Uint32Array(shown.buffer, shown.byteOffset, width * height) : null, after = aligned ? new Uint32Array(next.buffer, next.byteOffset, width * height) : null;
  let top = -1, bottom = -1, left = width, right = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let first = -1, last = -1;
    for (let x = 0; x < width; x++) {
      const pixel = row + x;
      if (before && before[pixel] === after![pixel]) continue;
      if (!differs(shown, next, pixel * 4)) continue;
      if (first < 0) first = x;
      last = x;
    }
    if (first < 0) continue;
    if (top < 0) top = y;
    bottom = y;
    if (first < left) left = first;
    if (last > right) right = last;
  }
  if (top < 0) return null;
  const x = left & ~1, y = top & ~1;
  return {x, y, width: right - x + 1, height: bottom - y + 1};
}

/** What a frame has to carry so the viewer, who shows `shown`, ends up with
 * `next`. Null when nothing changed. */
export function planFrame(shown: Uint8ClampedArray, next: Uint8ClampedArray, width: number, height: number): FramePlan | null {
  const rect = changedRect(shown, next, width, height);
  if (!rect) return null;
  const whole = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row++) {
    const from = ((rect.y + row) * width + rect.x) * 4;
    whole.set(next.subarray(from, from + rect.width * 4), row * rect.width * 4);
  }
  const plan: FramePlan = {whole: {...rect, pixels: whole, blend: false}, sparse: null};
  // Blending can only add: a pixel that became see-through has to replace what was there.
  for (let row = 0; row < rect.height; row++) for (let column = 0; column < rect.width; column++) {
    const at = ((rect.y + row) * width + rect.x + column) * 4;
    if (next[at + 3] !== 255 && differs(shown, next, at)) return plan;
  }
  const sparse = whole.slice();
  let kept = 0, squares = 0;
  for (let top = 0; top < rect.height; top += BLOCK) for (let left = 0; left < rect.width; left += BLOCK) {
    const bottom = Math.min(rect.height, top + BLOCK), right = Math.min(rect.width, left + BLOCK);
    let changed = false;
    check: for (let row = top; row < bottom; row++) for (let column = left; column < right; column++) {
      if (differs(shown, next, ((rect.y + row) * width + rect.x + column) * 4)) { changed = true; break check; }
    }
    squares++;
    if (!changed) kept++;
    for (let row = top; row < bottom; row++) for (let column = left; column < right; column++) {
      const patch = (row * rect.width + column) * 4;
      // A changed square is sent whole; its pixels that are not opaque did not change and stay as they are.
      if (!changed || sparse[patch + 3] !== 255) sparse[patch] = sparse[patch + 1] = sparse[patch + 2] = sparse[patch + 3] = 0;
    }
  }
  // Too few unchanged squares cannot save enough: the caller is spared a second encoding.
  if (kept >= squares * SPARSE_SAVING) plan.sparse = {...rect, pixels: sparse, blend: true};
  return plan;
}
