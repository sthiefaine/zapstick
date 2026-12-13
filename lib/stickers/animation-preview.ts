import { frameIndexAt, gifFrameTimings } from './timeline';
import type { ParsedFrame, ParsedGif } from 'gifuct-js';
import { decodeWebpFrames, parseWebpAnimation, type DecodedWebpFrame } from './webp-animation';
import { inspectGifAnimation } from './gif-export-core';

export type AnimationPreview = {
 frameCount?: number;
 still?: boolean;
 duration: number;
 thumbnails: string[];
 loopCount?: number;
 drawAt?: (canvas: HTMLCanvasElement, time: number) => Promise<void>;
 /** Index of the frame shown at `time`, so playback redraws only when the picture changes. */
 frameAt?: (time: number) => number;
 dispose: () => void;
};
const abortError = () => new DOMException('Aborted', 'AbortError');
const yieldFrame = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function withSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
 return new Promise((resolve, reject) => {
  const abort = () => { cleanup(); reject(signal.reason instanceof Error ? signal.reason : abortError()); };
  const cleanup = () => signal.removeEventListener('abort', abort);
  signal.addEventListener('abort', abort, { once: true });
  promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  if (signal.aborted) abort();
 });
}
function resize(canvas: HTMLCanvasElement, width: number, height: number, maximum: number) {
 const ratio = Math.min(1, maximum / Math.max(width, height));
 canvas.width = Math.max(1, Math.round(width * ratio)); canvas.height = Math.max(1, Math.round(height * ratio));
}
function waitFor(element: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal): Promise<void> {
 return new Promise((resolve, reject) => {
  const timeout = setTimeout(() => finish(new Error('La lecture vidéo prend trop de temps.')), 10000);
  function cleanup() { clearTimeout(timeout); element.removeEventListener(event, done); element.removeEventListener('error', failed); signal.removeEventListener('abort', aborted); }
  function finish(error?: Error) { cleanup(); if (error) reject(error); else resolve(); }
  const done = () => finish(), failed = () => finish(new Error('Cette vidéo ne peut pas être lue.')), aborted = () => finish(abortError());
  element.addEventListener(event, done, { once: true }); element.addEventListener('error', failed, { once: true }); signal.addEventListener('abort', aborted, { once: true });
  if (signal.aborted) aborted();
 });
}
async function videoPreview(blob: Blob, signal: AbortSignal): Promise<AnimationPreview> {
 const video = document.createElement('video'), url = URL.createObjectURL(blob), canvas = document.createElement('canvas');
 video.muted = true; video.playsInline = true; video.preload = 'auto';
 try {
  const loaded = waitFor(video, 'loadeddata', signal); video.src = url; await loaded;
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Durée vidéo invalide.');
  resize(canvas, video.videoWidth, video.videoHeight, 120);
  const ctx = canvas.getContext('2d')!, thumbnails: string[] = [];
  for (let i = 0; i < 8; i++) {
   if (signal.aborted) throw abortError();
   const time = Math.min(Math.max(0, duration - .01), duration * i / 7);
   if (Math.abs(video.currentTime - time) > .001) { const sought = waitFor(video, 'seeked', signal); video.currentTime = time; await sought; }
   ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.drawImage(video, 0, 0, canvas.width, canvas.height); thumbnails.push(canvas.toDataURL('image/webp', .65));
  }
  return { duration, thumbnails, dispose() {} };
 } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); canvas.width = canvas.height = 0; }
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const rgba = (r: number, g: number, b: number) => (LITTLE_ENDIAN ? 0xff000000 | b << 16 | g << 8 | r : r << 24 | g << 16 | b << 8 | 0xff) >>> 0;
/** One 32-bit word per palette entry: a frame is then painted with a single lookup per pixel. */
function paletteWords(table: readonly (readonly number[])[], cache: WeakMap<object, Uint32Array>) {
 let words = cache.get(table);
 if (!words) {
  words = new Uint32Array(256).fill(rgba(0, 0, 0));
  for (let i = 0; i < table.length && i < 256; i++) words[i] = rgba(table[i][0], table[i][1], table[i][2]);
  cache.set(table, words);
 }
 return words;
}
/** The browser's own GIF decoder works off the main thread; absent or unsure, the JavaScript decoder takes over. */
async function nativeGifDecoder(buffer: ArrayBuffer, frameCount: number): Promise<ImageDecoder | null> {
 let decoder: ImageDecoder | undefined;
 try {
  if (typeof ImageDecoder === 'undefined' || !await ImageDecoder.isTypeSupported('image/gif')) return null;
  decoder = new ImageDecoder({ data: buffer, type: 'image/gif', preferAnimation: true });
  // The frame count is final only once the whole file has been read.
  await decoder.completed; await decoder.tracks.ready;
  if (decoder.tracks.selectedTrack?.frameCount === frameCount) return decoder;
 } catch { /* The JavaScript decoder reads what the browser refused. */ }
 try { decoder?.close(); } catch { /* Already closed. */ }
 return null;
}

async function gifPreview(blob: Blob, signal: AbortSignal, withThumbnails = true): Promise<AnimationPreview> {
 const { parseGIF, decompressFrame } = await import('gifuct-js');
 const buffer = await withSignal(blob.arrayBuffer(), signal);
 if (signal.aborted) throw abortError();
 // Preflight raw blocks before gifuct can allocate a metadata object per frame.
 // Long sources remain editable: the export duration limit does not apply here.
 inspectGifAnimation(new Uint8Array(buffer), { allowStill: true, maxFrames: 10_000, maxDurationMs: Infinity, maxTotalPixels: 80_000_000 });
 let gif: ParsedGif | null = parseGIF(buffer);
 const width = gif.lsd.width, height = gif.lsd.height;
 let frames = gif.frames.filter((frame): frame is Extract<ParsedGif['frames'][number], { image: unknown }> => 'image' in frame);
 if (!frames.length) throw new Error('GIF vide.');
 if (!width || !height || width * height > 1920 * 1080 || frames.length * width * height > 80_000_000)
  throw new Error('Ce GIF est trop volumineux à animer. Essaie un GIF plus court ou choisis « Image fixe ».');
 for (const frame of frames) {
  const descriptor = frame.image.descriptor;
  if (!descriptor.width || !descriptor.height || descriptor.left + descriptor.width > width || descriptor.top + descriptor.height > height)
   throw new Error('Cette animation est illisible. Essaie un autre média.');
 }
 const { ends, duration } = gifFrameTimings(frames.map(frame => (frame.gce?.delay || 10) * 10));
 const surface = document.createElement('canvas'), patch = document.createElement('canvas'), thumb = document.createElement('canvas');
 surface.width = width; surface.height = height; resize(thumb, width, height, 120);
 const ctx = surface.getContext('2d')!, patchContext = patch.getContext('2d')!, thumbnailContext = thumb.getContext('2d')!;
 const palettes = new WeakMap<object, Uint32Array>();
 let rendered = -1, previous: Pick<ParsedFrame, 'dims' | 'disposalType'> | undefined, snapshot: ImageData | undefined, pixels: ImageData | undefined, disposed = false;
 let queue: Promise<void> = Promise.resolve(), request = 0;
 let native = await withSignal(nativeGifDecoder(buffer, frames.length), signal).catch(error => { if (signal.aborted) throw error; return null; });
 const closeNative = () => { try { native?.close(); } catch { /* Already closed. */ } native = null; };
 if (signal.aborted) { closeNative(); throw abortError(); }
 const reset = () => { ctx.clearRect(0, 0, width, height); rendered = -1; previous = undefined; snapshot = undefined; };
 async function composeNative(index: number, current: number) {
  if (index === rendered) return;
  const result = await native!.decode({ frameIndex: index, completeFramesOnly: true });
  try {
   if (signal.aborted || disposed || current !== request) throw abortError();
   ctx.clearRect(0, 0, width, height); ctx.drawImage(result.image, 0, 0, width, height); rendered = index;
  } finally { result.image.close(); }
 }
 async function compose(index: number, current: number) {
  if (native) {
   try { await composeNative(index, current); return; }
   catch (error) {
    if (signal.aborted || disposed || current !== request) throw error instanceof DOMException && error.name === 'AbortError' ? error : abortError();
    closeNative(); reset();
   }
  }
  if (index < rendered) reset();
  while (rendered < index) {
   if (signal.aborted || disposed || current !== request) throw abortError();
   if (previous?.disposalType === 2) ctx.clearRect(previous.dims.left, previous.dims.top, previous.dims.width, previous.dims.height);
   else if (previous?.disposalType === 3 && snapshot) ctx.putImageData(snapshot, 0, 0);
   const frame = decompressFrame(frames[rendered + 1], gif!.gct, false), { dims } = frame;
   snapshot = frame.disposalType === 3 ? ctx.getImageData(0, 0, width, height) : undefined;
   if (patch.width !== dims.width || patch.height !== dims.height) { patch.width = dims.width; patch.height = dims.height; }
   if (pixels?.width !== dims.width || pixels.height !== dims.height) pixels = new ImageData(dims.width, dims.height);
   const words = new Uint32Array(pixels.data.buffer), colors = paletteWords(frame.colorTable, palettes), source = frame.pixels, transparent = frame.transparentIndex;
   for (let i = 0; i < words.length; i++) { const color = source[i]; words[i] = color === transparent ? 0 : colors[color & 255]; }
   patchContext.putImageData(pixels, 0, 0);
   ctx.drawImage(patch, dims.left, dims.top);
   previous = { dims, disposalType: frame.disposalType }; rendered++;
   if (rendered % 8 === 0) await yieldFrame();
  }
 }
 const dispose = () => { if(disposed)return;disposed = true; request++; signal.removeEventListener('abort', dispose); closeNative(); snapshot = undefined; pixels = undefined; previous = undefined; frames = []; gif = null; surface.width = surface.height = patch.width = patch.height = thumb.width = thumb.height = 0; };
 signal.addEventListener('abort', dispose, { once: true });
 try {
  const thumbnails: string[] = [];
  for (let i = 0; withThumbnails && i < 8; i++) {
   await compose(frameIndexAt(ends, Math.max(0, duration * i / 7 - .001)), request);
   thumbnailContext.clearRect(0, 0, thumb.width, thumb.height); thumbnailContext.drawImage(surface, 0, 0, thumb.width, thumb.height); thumbnails.push(thumb.toDataURL('image/webp', .65));
  }
  reset(); thumb.width = thumb.height = 0;
  return {
   duration, thumbnails, frameCount: frames.length, dispose,
   frameAt: time => frameIndexAt(ends, time),
   drawAt(canvas, time) {
    const current = ++request;
    queue = queue.catch(() => {}).then(async () => {
     if (disposed || signal.aborted || current !== request) return;
     await compose(frameIndexAt(ends, time), current);
     if (disposed || current !== request) return;
     if (!canvas.width || !canvas.height) resize(canvas, width, height, 512);
     const context = canvas.getContext('2d')!; context.clearRect(0, 0, canvas.width, canvas.height); context.drawImage(surface, 0, 0, canvas.width, canvas.height);
    });
    return withSignal(queue, signal);
   },
  };
 } catch (error) { dispose(); throw error; }
}
async function webpPreview(blob: Blob, signal: AbortSignal, withThumbnails = true): Promise<AnimationPreview> {
 let bytes: Uint8Array | null = new Uint8Array(await withSignal(blob.arrayBuffer(), signal));
 if (signal.aborted) throw abortError();
 const animation = parseWebpAnimation(bytes), ends: number[] = [];
 const first=animation.frames[0],sourceBytes=bytes;
 const still=animation.frames.length===1||animation.frames.every(frame=>
  !frame.blend&&frame.x===0&&frame.y===0&&frame.width===animation.width&&frame.height===animation.height&&
  frame.end-frame.start===first.end-first.start&&sourceBytes.subarray(frame.start,frame.end).every((byte,index)=>byte===sourceBytes[first.start+index]));
 const stop = new AbortController(), operation = stop.signal;
 let elapsed = 0;
 for (const frame of animation.frames) ends.push((elapsed += frame.durationMs) / 1000);
 const duration = elapsed / 1000;
 let decoder: AsyncGenerator<DecodedWebpFrame> | undefined, frame: DecodedWebpFrame | undefined, rendered = -1, disposed = false, request = 0;
 let queue: Promise<void> = Promise.resolve();
 const thumb = document.createElement('canvas'); resize(thumb, animation.width, animation.height, 120);
 const thumbnailContext = thumb.getContext('2d')!;
 async function reset() {
  const previous = decoder; decoder = undefined; frame = undefined; rendered = -1;
  await previous?.return(undefined);
 }
 async function compose(index: number, current: number) {
  if (index < rendered) await reset();
  if (!decoder) decoder = decodeWebpFrames(bytes!, animation, { signal: operation });
  while (rendered < index) {
   if (signal.aborted || disposed || current !== request) throw abortError();
   const next = await decoder.next();
   if (next.done) throw new Error('Cette animation est illisible. Essaie un autre média.');
   frame = next.value; rendered = frame.index;
   if (rendered % 8 === 0) await yieldFrame();
  }
  if (signal.aborted || disposed || current !== request) throw abortError();
  return frame!;
 }
 function dispose() {
  if (disposed) return;
  disposed = true; request++; stop.abort(signal.reason); bytes = null; frame = undefined; thumb.width = thumb.height = 0;
  signal.removeEventListener('abort', dispose);
  // return() waits for an in-flight bitmap, then releases the two reusable decoder canvases.
  void reset().catch(() => {});
 }
 signal.addEventListener('abort', dispose, { once: true });
 try {
  const thumbnails: string[] = [];
  for (let i = 0; withThumbnails && i < 8; i++) {
   const next = await compose(frameIndexAt(ends, Math.max(0, duration * i / 7 - .001)), request);
   thumbnailContext.clearRect(0, 0, thumb.width, thumb.height); thumbnailContext.drawImage(next.canvas, 0, 0, thumb.width, thumb.height); thumbnails.push(thumb.toDataURL('image/webp', .65));
  }
  await reset(); thumb.width = thumb.height = 0;
  return {
   duration, thumbnails, frameCount: animation.frames.length, still, loopCount: animation.loopCount, dispose,
   frameAt: time => frameIndexAt(ends, Math.max(0, Number.isFinite(time) ? time : 0)),
   drawAt(canvas, time) {
    const current = ++request;
    queue = queue.catch(() => {}).then(async () => {
     if (disposed || signal.aborted) throw abortError();
     if (current !== request) return;
     const next = await compose(frameIndexAt(ends, Math.max(0, Number.isFinite(time) ? time : 0)), current);
     if (disposed || current !== request) return;
     if (!canvas.width || !canvas.height) resize(canvas, next.width, next.height, 512);
     const context = canvas.getContext('2d')!; context.clearRect(0, 0, canvas.width, canvas.height); context.drawImage(next.canvas, 0, 0, canvas.width, canvas.height);
    });
    return withSignal(queue, operation);
   },
  };
 } catch (error) { dispose(); throw error; }
}
/** Local decoding with eight small thumbnails and reusable surfaces, never an array of decoded frames. */
export async function createAnimationPreview(blob: Blob, signal: AbortSignal, options?: { thumbnails?: boolean }): Promise<AnimationPreview> {
 if (signal.aborted) throw abortError();
 if (blob.type === 'image/gif') return withSignal(gifPreview(blob, signal, options?.thumbnails !== false), signal);
 if (blob.type === 'image/webp') return withSignal(webpPreview(blob, signal, options?.thumbnails !== false), signal);
 return withSignal(videoPreview(blob, signal), signal);
}
