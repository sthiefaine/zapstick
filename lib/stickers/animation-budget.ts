/** Rate control of an animated sticker. WhatsApp accepts 500 KB whatever the
 * length, so a longer or busier clip has to give up images per second or
 * sharpness. A pass that does not fit tells how far off it was; the next one
 * is chosen from that, instead of walking fixed presets. */
export const ANIMATION_BYTES = 500 * 1024;
export type Encoding = {fps: number; quality: number};
export const FIRST_ENCODING: Encoding = {fps: 12, quality: .68};
/** Encoded during the first pass on a few frames, to learn how this clip reacts to quality. */
export const PROBE_QUALITIES = [.5, .34, .2, .1] as const;
/** Frame rates in order of preference, each with the lowest quality still
 * worth it: below that floor, fewer images look better than muddier ones. */
const STEPS = [{fps: 12, floor: .5}, {fps: 10, floor: .4}, {fps: 8, floor: .32}, {fps: 6, floor: .24}, {fps: 5, floor: .1}] as const;
/** Sizes relative to the first quality, highest quality first. */
export type QualityModel = readonly (readonly [quality: number, size: number])[];
/** What lossy WebP usually does on video frames, until the clip is measured. */
export const TYPICAL_SIZES: QualityModel = [[.68, 1], [.5, .82], [.34, .68], [.2, .56], [.1, .46]];
// Halving the frame rate does not halve a file whose frames only carry what
// changed: each remaining frame covers more motion.
const RATE_EXPONENT = .85, MARGIN = .93, QUALITY_STEP = .02;

/** A model from measured bytes per quality. Unusable measures fall back to the typical curve. */
export function qualityModel(bytes: ReadonlyMap<number, number>): QualityModel {
  const reference = bytes.get(FIRST_ENCODING.quality);
  if (!reference || !(reference > 0)) return TYPICAL_SIZES;
  const points = [...bytes].filter(([quality, size]) => quality > 0 && quality <= 1 && size > 0).map(([quality, size]) => [quality, size / reference] as const).sort((a, b) => b[0] - a[0]);
  // A lower quality never counts as larger: noise in a small sample must not invert the curve.
  for (let index = 1; index < points.length; index++) if (points[index][1] > points[index - 1][1]) points[index] = [points[index][0], points[index - 1][1]];
  return points.length > 1 ? points : TYPICAL_SIZES;
}

export function sizeAt(model: QualityModel, quality: number): number {
  if (quality >= model[0][0]) return model[0][1];
  for (let index = 1; index < model.length; index++) {
    const [low, lowSize] = model[index], [high, highSize] = model[index - 1];
    if (quality >= low) return lowSize + (highSize - lowSize) * (quality - low) / (high - low);
  }
  return model[model.length - 1][1];
}

/** The highest quality between `floor` and `ceiling` whose size stays under `size`. */
function qualityFor(model: QualityModel, size: number, floor: number, ceiling: number): number | null {
  if (ceiling < floor || sizeAt(model, floor) > size) return null;
  let low = floor, high = ceiling;
  if (sizeAt(model, high) <= size) return high;
  for (let step = 0; step < 20; step++) { const middle = (low + high) / 2; if (sizeAt(model, middle) <= size) low = middle; else high = middle; }
  return low;
}

/** The encoding to try after `previous` produced, or was heading for, `bytes`.
 * Null when nothing smaller is left. */
export function nextEncoding(previous: Encoding, bytes: number, model: QualityModel = TYPICAL_SIZES, budget = ANIMATION_BYTES): Encoding | null {
  const last = STEPS[STEPS.length - 1], smallest = {fps: last.fps, quality: last.floor};
  if (!(bytes > 0)) return null;
  const allowed = budget * MARGIN / bytes * sizeAt(model, previous.quality);
  for (const step of STEPS) {
    if (step.fps > previous.fps) continue;
    const same = step.fps === previous.fps, ceiling = same ? previous.quality - QUALITY_STEP : FIRST_ENCODING.quality;
    const quality = qualityFor(model, allowed / (step.fps / previous.fps) ** RATE_EXPONENT, step.floor, ceiling);
    if (quality !== null) return {fps: step.fps, quality: Math.round(quality * 100) / 100};
  }
  return previous.fps > smallest.fps || previous.quality > smallest.quality + 1e-9 ? smallest : null;
}
