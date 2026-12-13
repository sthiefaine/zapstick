/** Framing geometry shared by the gestures, the controls and their tests.
 * A frame places the media in the 512 × 512 sticker: `zoom` multiplies the
 * contain-fit size, `rotation` is in degrees (clockwise, like CSS and canvas),
 * and the offsets move the media centre away from the sticker centre.
 * Points are expressed in sticker pixels relative to the sticker centre. */
export type Frame = {zoom: number; rotation: number; offsetX: number; offsetY: number};
export type MediaSize = {w: number; h: number};
export type Point = {x: number; y: number};
export type Guide = 'center' | 'start' | 'end' | null;
export type Guides = {x: Guide; y: Guide; angle: boolean};

export const FRAME_SIZE = 512;
export const MIN_ZOOM = .2;
export const MAX_ZOOM = 20;
/** Part of the media that always stays inside the sticker, in sticker pixels. */
export const KEEP_VISIBLE = 48;
export const DEFAULT_FRAME: Frame = {zoom: 1, rotation: 0, offsetX: 0, offsetY: 0};
export const NO_GUIDES: Guides = {x: null, y: null, angle: false};

const HALF = FRAME_SIZE / 2;
const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const radians = (degrees: number) => degrees * Math.PI / 180;
/** cos and sin, exact on quarter turns so upright edges align to the pixel. */
function direction(rotation: number): {cos: number; sin: number} {
  const angle = radians(rotation), exact = (value: number) => Math.abs(value) < 1e-12 ? 0 : Math.abs(value) > 1 - 1e-12 ? Math.sign(value) : value;
  return {cos: exact(Math.cos(angle)), sin: exact(Math.sin(angle))};
}
function spread(rotation: number): {cos: number; sin: number} {
  const {cos, sin} = direction(rotation);
  return {cos: Math.abs(cos), sin: Math.abs(sin)};
}

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, finite(zoom, 1)));
}

/** Degrees in ]-180, 180], with a tenth of a degree of precision. */
export function normalizeRotation(degrees: number): number {
  const turn = ((finite(degrees, 0) % 360) + 360) % 360, signed = turn > 180 ? turn - 360 : turn;
  const rounded = Math.round(signed * 10) / 10;
  return rounded === -180 ? 180 : rounded === 0 ? 0 : rounded;
}

/** Shortest signed difference between two angles, in ]-180, 180]. */
export function angleDelta(from: number, to: number): number {
  const turn = (((to - from) % 360) + 540) % 360 - 180;
  return turn === -180 ? 180 : turn;
}

/** Size of the media at 100 %: the same contain-fit as the exported sticker. */
export function fittedSize(media?: MediaSize | null): MediaSize {
  const w = finite(media?.w, 0), h = finite(media?.h, 0);
  if (w <= 0 || h <= 0) return {w: FRAME_SIZE, h: FRAME_SIZE};
  const ratio = Math.min(FRAME_SIZE / w, FRAME_SIZE / h);
  return {w: w * ratio, h: h * ratio};
}

/** Axis-aligned box that contains the zoomed and rotated media. */
export function boundingBox(media: MediaSize | null | undefined, zoom: number, rotation: number): MediaSize {
  const size = fittedSize(media), {cos, sin} = spread(rotation);
  return {w: (size.w * cos + size.h * sin) * zoom, h: (size.w * sin + size.h * cos) * zoom};
}

const held = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
const reachable = (stickerExtent: number, mediaExtent: number) => stickerExtent / 2 + mediaExtent / 2 - Math.min(KEEP_VISIBLE, mediaExtent);

/** Offsets held inside the reachable area; zoom and rotation are untouched so
 * a gesture can keep accumulating a continuous angle. Two rectangles overlap
 * when they overlap along the axes of both: the sticker's and the media's. A
 * bounding box alone would let a tilted, elongated media leave the sticker. */
export function limitOffsets(frame: Frame, media?: MediaSize | null): Frame {
  const size = fittedSize(media), w = size.w * frame.zoom, h = size.h * frame.zoom;
  const {cos, sin} = direction(frame.rotation), spanCos = Math.abs(cos), spanSin = Math.abs(sin);
  const stickerX = reachable(FRAME_SIZE, w * spanCos + h * spanSin), stickerY = reachable(FRAME_SIZE, w * spanSin + h * spanCos);
  const tilted = FRAME_SIZE * (spanCos + spanSin), mediaX = reachable(tilted, w), mediaY = reachable(tilted, h);
  let x = finite(frame.offsetX, 0), y = finite(frame.offsetY, 0);
  for (let pass = 0; pass < 12; pass++) {
    const stickerHeldX = held(x, stickerX), stickerHeldY = held(y, stickerY);
    // The same offset along the media's own axes, held, then back.
    const alongX = held(stickerHeldX * cos + stickerHeldY * sin, mediaX), alongY = held(-stickerHeldX * sin + stickerHeldY * cos, mediaY);
    const nextX = alongX * cos - alongY * sin, nextY = alongX * sin + alongY * cos;
    const settled = Math.abs(nextX - stickerHeldX) < 1e-9 && Math.abs(nextY - stickerHeldY) < 1e-9;
    x = settled ? stickerHeldX : nextX; y = settled ? stickerHeldY : nextY;
    if (settled) break;
  }
  return x === frame.offsetX && y === frame.offsetY ? frame : {...frame, offsetX: x, offsetY: y};
}

/** Valid zoom, rotation and offsets: the media can leave the sticker, never entirely. */
export function normalizeFrame(frame: Partial<Frame> | null | undefined, media?: MediaSize | null): Frame {
  return limitOffsets({zoom: clampZoom(finite(frame?.zoom, 1)), rotation: normalizeRotation(finite(frame?.rotation, 0)), offsetX: finite(frame?.offsetX, 0), offsetY: finite(frame?.offsetY, 0)}, media);
}

/** Scale and rotate around `from`, then carry that point to `to`. The pixel of
 * the media under `from` ends under `to`: this anchors pinches, the wheel and
 * the buttons. The rotation is left continuous so a gesture can accumulate it;
 * `normalizeFrame` produces the stored value. */
export function transformFrame(frame: Frame, change: {scale?: number; rotate?: number; from?: Point; to?: Point}): Frame {
  const zoom = clampZoom(frame.zoom * finite(change.scale, 1)), scale = zoom / frame.zoom, rotate = finite(change.rotate, 0);
  const from = change.from ?? {x: 0, y: 0}, to = change.to ?? from, {cos, sin} = direction(rotate);
  const dx = from.x - frame.offsetX, dy = from.y - frame.offsetY;
  return {zoom, rotation: frame.rotation + rotate,
    offsetX: to.x - scale * (dx * cos - dy * sin),
    offsetY: to.y - scale * (dx * sin + dy * cos)};
}

/** Largest zoom that shows the whole media, even rotated. */
export function fitZoom(media: MediaSize | null | undefined, rotation: number): number {
  const box = boundingBox(media, 1, rotation);
  return clampZoom(FRAME_SIZE / Math.max(box.w, box.h));
}

/** Smallest zoom that covers the whole sticker when the media is centred. */
export function coverZoom(media: MediaSize | null | undefined, rotation: number): number {
  const size = fittedSize(media), {cos, sin} = spread(rotation);
  return clampZoom(FRAME_SIZE * (cos + sin) / Math.min(size.w, size.h));
}

export function fitFrame(frame: Frame, media?: MediaSize | null): Frame {
  return normalizeFrame({zoom: fitZoom(media, frame.rotation), rotation: frame.rotation, offsetX: 0, offsetY: 0}, media);
}

export function coverFrame(frame: Frame, media?: MediaSize | null): Frame {
  return normalizeFrame({zoom: coverZoom(media, frame.rotation), rotation: frame.rotation, offsetX: 0, offsetY: 0}, media);
}

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
function centred(frame: Frame, zoom: number): boolean {
  return near(frame.offsetX, 0, .5) && near(frame.offsetY, 0, .5) && near(frame.zoom / zoom, 1, .005);
}

/** Double tap: whole media ⇄ filled sticker. A media that already fills the
 * sticker zooms in on the tapped point instead; any other framing returns to
 * the whole media. */
export function toggleFrame(frame: Frame, media: MediaSize | null | undefined, focus: Point = {x: 0, y: 0}): Frame {
  const fit = fitZoom(media, frame.rotation), cover = coverZoom(media, frame.rotation);
  if (!centred(frame, fit)) return fitFrame(frame, media);
  if (cover > fit * 1.02) return coverFrame(frame, media);
  return normalizeFrame(transformFrame(frame, {scale: 2, from: focus}), media);
}

/** Angles close to a quarter turn hold on it. */
export function snapRotation(degrees: number, tolerance: number): {rotation: number; snapped: boolean} {
  const target = Math.round(degrees / 90) * 90 + 0, snapped = tolerance > 0 && Math.abs(degrees - target) <= tolerance;
  return {rotation: snapped ? target : degrees, snapped};
}

function snapAxis(offset: number, extent: number, tolerance: number, edges: boolean): {offset: number; guide: Guide} {
  let best: {offset: number; guide: Guide} = {offset, guide: null}, distance = tolerance;
  if (!(tolerance > 0)) return best;
  const candidates: {offset: number; guide: Guide}[] = [{offset: 0, guide: 'center'}];
  // Start: the left or top edges coincide. End: the right or bottom edges.
  if (edges && Math.abs(extent / 2 - HALF) > tolerance) candidates.push({offset: extent / 2 - HALF, guide: 'start'}, {offset: HALF - extent / 2, guide: 'end'});
  for (const candidate of candidates) {
    const gap = Math.abs(offset - candidate.offset);
    if (gap <= distance) { best = candidate; distance = gap; }
  }
  return best;
}

/** Magnetic positions while dragging: the centre, and the sticker edges when
 * the media is upright. Returns the guides to draw. Each axis has its own
 * tolerance so a held magnet can be given a little more grip than a free one. */
export function snapOffsets(frame: Frame, media: MediaSize | null | undefined, tolerance: number | {x: number; y: number}): {frame: Frame; guides: Guides} {
  const reach = typeof tolerance === 'number' ? {x: tolerance, y: tolerance} : tolerance;
  if (!(reach.x > 0) && !(reach.y > 0)) return {frame, guides: NO_GUIDES};
  const upright = near(angleDelta(Math.round(frame.rotation / 90) * 90, frame.rotation), 0, .05), box = boundingBox(media, frame.zoom, frame.rotation);
  const x = snapAxis(frame.offsetX, box.w, reach.x, upright), y = snapAxis(frame.offsetY, box.h, reach.y, upright);
  if (!x.guide && !y.guide) return {frame, guides: NO_GUIDES};
  return {frame: {...frame, offsetX: x.offset, offsetY: y.offset}, guides: {x: x.guide, y: y.guide, angle: false}};
}

const ZOOM_SPAN = Math.log(MAX_ZOOM / MIN_ZOOM);
/** The zoom slider is logarithmic: every step multiplies the zoom by the same
 * amount, from 20 % to 2000 %. Slider positions run from 0 to 1. */
export function zoomToSlider(zoom: number): number {
  return Math.log(clampZoom(zoom) / MIN_ZOOM) / ZOOM_SPAN;
}

export function sliderToZoom(position: number): number {
  const zoom = MIN_ZOOM * Math.exp(Math.max(0, Math.min(1, finite(position, 0))) * ZOOM_SPAN);
  // 100 % is a notch: a finger finds it again without aiming.
  return Math.abs(zoom - 1) <= .03 ? 1 : clampZoom(Math.round(zoom * 1e4) / 1e4);
}

/** CSS placement of the preview, identical to the exported painting. The
 * stage carries these custom properties and `.stage-media` reads them in a
 * single transform, so a gesture can move the media without any layout. */
export type FrameVariables = {'--frame-x': string; '--frame-y': string; '--frame-rotation': string; '--frame-zoom': string};
export function frameVariables(frame: Pick<Frame, 'zoom' | 'rotation'> & {offsetX?: number; offsetY?: number}): FrameVariables {
  const percent = (offset: number | undefined) => `${Math.round(finite(offset, 0) / FRAME_SIZE * 1e6) / 1e4}%`;
  return {'--frame-x': percent(frame.offsetX), '--frame-y': percent(frame.offsetY), '--frame-rotation': `${finite(frame.rotation, 0)}deg`, '--frame-zoom': `${clampZoom(frame.zoom)}`};
}
