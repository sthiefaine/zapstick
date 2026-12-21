/** A `<video>` element as Safari on an iPhone runs it, for what reading frames needs.
 *
 * - `preload` stops at the metadata: `loadeddata` never comes by itself.
 * - The data is loaded by `play()`, or by a seek made once the metadata is known;
 *   that seek is itself dropped without `seeked`, nothing being seekable yet.
 * - `play()` is refused without a gesture in Low Power Mode.
 * - A canvas draws nothing from it before its first frame is decoded.
 * - A seek to the current time raises no event.
 * - Playback leaves the picture ahead of the position reported (WebKitGTK,
 *   measured: 0.0007 s reported under the picture of 0.1 s).
 *
 * Options bend one rule at a time, towards a desktop browser (`preloads`) or
 * towards a stricter phone. Every delay runs on `setTimeout`, so a test moves
 * it with mocked timers. `on…` handlers are called too. */
export class PhoneVideo {
 constructor(options = {}) {
  this.options = {
   duration: 2, width: 640, height: 360,
   /** A desktop browser: the first frame follows the metadata without being asked for. */
   preloads: false,
   /** An explicit `load()` is enough to load the data. */
   loadPrepares: false,
   seekPrepares: true, playPrepares: true,
   lowPower: false,
   /** Not even the metadata before `play()`. */
   needsPlay: false,
   /** Decodes only while it is in the document. */
   needsPage: false,
   /** No dimensions with the metadata: they follow the data by a moment, with `resize`. */
   lateSize: false,
   /** A frame is reported this long before a canvas can draw it. */
   paintDelay: 0,
   /** `seeked` comes this long before the frame of the new position. */
   frameDelay: 0,
   /** `requestVideoFrameCallback`: 'working', 'silent' (never called for a paused video) or 'none' (absent). */
   frameCallbacks: 'working',
   /** That many seeks are dropped once the video can seek. */
   dropSeeks: 0,
   /** Positions closer than this are one instant of the movie: a seek between them does nothing, without an event. */
   timeScale: 0,
   stuckSeeks: false, soundOnly: false, broken: false,
   ...options,
  };
  this.listeners = new Map(); this.attributes = new Map(); this.style = {};
  this.muted = false; this.playsInline = false; this.preload = ''; this.isConnected = false;
  this.onloadeddata = this.onseeked = this.onerror = null;
  this.loads = 0; this.plays = 0; this.pauses = 0; this.seeks = 0; this.generation = 0; this.frameRequests = new Map(); this.frameRequest = 0;
  this.source = ''; this.reset();
  if (this.options.frameCallbacks !== 'none') {
   this.requestVideoFrameCallback = callback => { this.frameRequests.set(++this.frameRequest, callback); return this.frameRequest; };
   this.cancelVideoFrameCallback = id => { this.frameRequests.delete(id); };
  }
 }
 reset() { this.readyState = 0; this.duration = NaN; this.videoWidth = this.videoHeight = 0; this.seeking = false; this.paused = true; this.error = null; this.time = 0; this.shown = null; this.paintable = false; this.prepared = false; this.pending = 0; }
 /** Nothing outlives the source it was started for; no delay means at once, not a turn later. */
 after(delay, run) { if (!delay) { run(); return; } const generation = this.generation; setTimeout(() => { if (generation === this.generation) run(); }, delay); }
 addEventListener(type, listener) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(listener); }
 removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
 get listenerCount() { let count = 0; for (const set of this.listeners.values()) count += set.size; return count; }
 emit(type) { this[`on${type}`]?.({ type }); for (const listener of [...this.listeners.get(type) ?? []]) listener({ type }); }
 setAttribute(name, value) { this.attributes.set(name, value); }
 removeAttribute(name) { this.attributes.delete(name); if (name === 'src') this.source = ''; }
 remove() { this.isConnected = false; }
 get src() { return this.source; }
 set src(value) { this.source = value; this.start(false); }
 load() { this.loads++; this.start(true); }
 start(explicit) {
  this.generation++; this.reset();
  if (!this.source) return;
  if (this.options.broken) { this.after(20, () => { this.error = { code: 4 }; this.emit('error'); }); return; }
  if (!this.options.needsPlay) this.after(20, () => this.metadata(explicit));
 }
 metadata(explicit) {
  if (this.readyState >= 1) return;
  this.readyState = 1; this.duration = this.options.duration;
  if (!this.options.lateSize && !this.options.soundOnly) this.size();
  this.emit('durationchange'); this.emit('loadedmetadata');
  if (this.options.preloads || this.options.soundOnly || explicit && this.options.loadPrepares) this.prepare(); else this.emit('suspend');
 }
 size() { this.videoWidth = this.options.width; this.videoHeight = this.options.height; }
 prepare() {
  if (this.prepared || this.readyState < 1 || this.options.needsPage && !this.isConnected) return;
  this.prepared = true;
  this.after(60, () => {
   this.readyState = 4;
   if (!this.options.soundOnly) {
    if (this.options.lateSize) this.after(40, () => { this.size(); this.emit('resize'); }); else this.size();
    // Played: the picture has moved on, the position reported has not.
    this.present(this.paused ? this.time : .05); this.after(this.options.paintDelay, () => { this.paintable = true; });
   }
   this.emit('loadeddata'); this.emit('canplay'); this.emit('canplaythrough');
  });
 }
 /** The frame of `time` reaches the canvas, and is announced where the browser does that. */
 present(time) {
  this.shown = time;
  if (this.options.frameCallbacks !== 'working' || !this.frameRequests.size) return;
  const callbacks = [...this.frameRequests.values()]; this.frameRequests.clear();
  this.after(5, () => { for (const callback of callbacks) callback(0, { mediaTime: time }); });
 }
 get currentTime() { return this.time; }
 set currentTime(value) {
  this.seeks++;
  if (this.readyState < 1) return;
  if (this.readyState < 2) { if (this.options.seekPrepares) this.prepare(); return; }
  if (Math.abs(value - this.time) <= this.options.timeScale && !this.seeking) return;
  if (this.options.dropSeeks > 0) { this.options.dropSeeks--; return; }
  this.seeking = true; const seek = ++this.pending;
  if (this.options.stuckSeeks) return;
  this.after(15, () => {
   if (seek !== this.pending) return;
   this.time = value; this.seeking = false;
   this.after(this.options.frameDelay, () => { if (seek === this.pending) this.present(value); });
   this.emit('timeupdate'); this.emit('seeked');
  });
 }
 play() {
  this.plays++;
  if (this.options.lowPower) return Promise.reject(new DOMException('The request is not allowed by the user agent or the platform in the current context.', 'NotAllowedError'));
  this.paused = false;
  if (this.options.needsPlay && this.readyState < 1 && this.source) this.after(20, () => this.metadata(false));
  if (this.options.playPrepares) { if (this.readyState >= 1) this.prepare(); else this.after(25, () => this.prepare()); }
  return Promise.resolve();
 }
 pause() { this.pauses++; this.paused = true; }
 /** What a canvas gets: nothing before the first frame, then a colour that tells the position. */
 pixel() { return this.shown === null || !this.paintable ? [0, 0, 0, 0] : [Math.round(this.shown / this.options.duration * 250), 100, 50, 255]; }
 // A two-pixel square for the raster canvas of `webp-preview.mjs`.
 get width() { return 2; }
 get height() { return 2; }
 get data() { return new Uint8ClampedArray([...this.pixel(), ...this.pixel(), ...this.pixel(), ...this.pixel()]); }
}

/** The red a frame at `time` shows in a `PhoneVideo` of that duration. */
export const frameRed = (time, duration) => Math.round(time / duration * 250);

/** Mocked `setTimeout`, moved in small steps with real turns of the event loop
 * in between: the video's events and the reader's timers share the mocked
 * clock, while image encoding takes the real time it needs. */
export function virtualTime(context) {
 context.mock.timers.enable({ apis: ['setTimeout'] });
 let now = 0;
 const turn = () => new Promise(resolve => setImmediate(resolve));
 return {
  get now() { return now; },
  async advance(duration, step = 10) { for (const end = now + duration; now < end; now += step) { context.mock.timers.tick(step); await turn(); } },
  /** The promise's outcome, with the virtual time it took. Rejects if `limit` ms pass first. */
  async run(promise, limit = 60000, step = 10) {
   let outcome; const started = now;
   promise.then(value => { outcome = { value }; }, error => { outcome = { error }; });
   await turn();
   while (!outcome && now - started < limit) { context.mock.timers.tick(step); now += step; await turn(); }
   if (!outcome) throw new Error(`still pending after ${limit} ms`);
   if ('error' in outcome) throw outcome.error;
   return { value: outcome.value, elapsed: now - started };
  },
 };
}
