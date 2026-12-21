/** Reading the frames of a video through a `<video>` element nobody looks at.
 *
 * A desktop browser decodes such a video as soon as it has a source. Safari on
 * an iPhone or iPad does not: `preload` stops at the metadata there, so
 * `loadeddata` may never come, and a canvas draws nothing from a video whose
 * first frame was never decoded. That frame exists once something asked for
 * it. What counts as asking has changed between iOS versions: an explicit
 * `load()`, a seek made when the metadata is known, or `play()`, which a muted
 * inline video may call without a gesture except in Low Power Mode. All three
 * are used, in that order, and the video is ready when it reports a frame,
 * whichever event announced it.
 *
 * Seeking has its own traps there: a seek to the current time, or one made
 * before the video can seek, ends without `seeked`. The `seeking` flag and the
 * position are therefore watched as well as the event.
 *
 * None of this could be run on an iPhone when it was written: the rules above
 * are modelled by `tests/support/phone-video.mjs`. */
const TIMEOUT = 'La lecture vidéo prend trop de temps.', UNDECODABLE = 'Cette vidéo ne peut pas être décodée par ton navigateur.';
const OPEN_LIMIT = 10000, SEEK_LIMIT = 8000, POLL = 250;
/** A browser that preloads has its first frame within this delay after the metadata. Past it, the frame is asked for. */
const GRACE = 250;
/** Without even the metadata by then, only playback can start the loading. */
const SILENCE = 1500;
/** What the first request did not obtain is asked once more, with the video in the page. */
const ESCALATE = 2500;
/** Data without a picture for that long is a sound track, or a picture this browser cannot decode. */
const NO_PICTURE = 2000;
/** Far enough from zero to be a real seek, close enough to stay in the first frame. */
const NUDGE = .01;
/** Attempts, 120 ms apart, to see the first frame reach a canvas. A picture that is really empty costs that second, once. */
const PAINT_TRIES = 8;
/** How long the frame of a seek may take to be announced once the seek has ended. */
const SETTLE = 80;
/** A seek the browser dropped is made again that many times at most. */
const SEEK_ATTEMPTS = 5;
const WATCHED = ['loadedmetadata', 'durationchange', 'loadeddata', 'canplay', 'canplaythrough', 'resize', 'seeked', 'timeupdate', 'playing', 'progress', 'suspend'] as const;

type Reading = {
 /** The browser decoded nothing until asked: what it reports is checked rather than believed. */
 lazy: boolean;
 /** Whether `requestVideoFrameCallback` announces the frame of a seek on this video; unknown until tried. */
 announces?: boolean;
 missed: number;
};
const readings = new WeakMap<HTMLVideoElement, Reading>();
const abortReason = (signal?: AbortSignal) => signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
/** A size too: a video can report data and no dimensions yet. */
const hasFrame = (video: HTMLVideoElement) => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
const wait = (delay: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
 if (signal.aborted) { reject(abortReason(signal)); return; }
 const abort = () => { clearTimeout(timer); reject(abortReason(signal)); }, timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
 signal.addEventListener('abort', abort, { once: true });
});

/** Last resort for a video that stays without a frame: in the page, at the size of a dot, WebKit decodes it as it does any video it has to show. */
function attach(video: HTMLVideoElement) {
 try {
  if (video.isConnected) return;
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1';
  document.body.appendChild(video);
 } catch { /* Out of the page, it keeps the chances it had. */ }
}
/** Whether a canvas receives something from the video. Unknown counts as yes: the caller's own drawing will tell. */
function paints(video: HTMLVideoElement): boolean {
 let canvas: HTMLCanvasElement | undefined;
 try {
  canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(video, 0, 0, 8, 8);
  const pixels = context.getImageData(0, 0, 8, 8).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
  return false;
 } catch { return true; } finally { if (canvas) canvas.width = canvas.height = 0; }
}
/** Frees the decoder at once: a phone runs only a few of them at a time. */
export function closeVideo(video: HTMLVideoElement): void {
 readings.delete(video);
 video.pause(); video.removeAttribute('src'); video.load();
 if (video.isConnected) video.remove();
}

/** Gives the video its source and resolves once it has a frame, asking for that frame in the ways a phone answers to. */
function firstFrame(video: HTMLVideoElement, url: string, reading: Reading, signal: AbortSignal, unreadable: string): Promise<void> {
 return new Promise((resolve, reject) => {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let settled = false, known = false, pictureless = false, requests = 0;
  const later = (run: () => void, delay: number) => { if (settled) return; const timer = setTimeout(() => { timers.delete(timer); if (!settled) run(); }, delay); timers.add(timer); };
  function finish(error?: Error) {
   if (settled) return;
   settled = true;
   for (const timer of timers) clearTimeout(timer);
   for (const event of WATCHED) video.removeEventListener(event, check);
   video.removeEventListener('error', failed); signal.removeEventListener('abort', abort);
   if (error) reject(error); else resolve();
  }
  const failed = () => finish(new Error(unreadable)), abort = () => finish(abortReason(signal));
  /** On WebKit this loads the data even when the seek itself is dropped, for want of a range to seek in yet. */
  const nudge = () => { try { video.currentTime = video.currentTime || NUDGE; } catch { /* Playback is asked for as well. */ } };
  function request() {
   if (requests >= 2) return;
   reading.lazy = true;
   if (++requests > 1) attach(video);
   if (video.readyState >= 1) nudge();
   // Refused without a gesture in Low Power Mode, and interrupted by the pause that follows the first frame.
   try { const playing: Promise<void> | undefined = video.play(); playing?.catch(() => {}); } catch { /* The seek was asked for as well. */ }
   later(request, ESCALATE);
  }
  function check() {
   if (settled) return;
   if (video.error) { failed(); return; }
   if (video.readyState < 1) return;
   if (!known) {
    known = true;
    if (requests) nudge(); else later(() => { if (!requests) request(); }, GRACE);
   }
   if (hasFrame(video)) finish();
   else if (video.readyState >= 2 && !pictureless) { pictureless = true; later(() => finish(new Error(UNDECODABLE)), NO_PICTURE); }
  }
  const poll = () => { check(); later(poll, POLL); };
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  // Read by iOS versions that ignore the properties; AirPlay would take the picture away from the canvas.
  for (const name of ['muted', 'playsinline', 'webkit-playsinline']) video.setAttribute(name, '');
  video.setAttribute('x-webkit-airplay', 'deny'); video.disableRemotePlayback = true;
  for (const event of WATCHED) video.addEventListener(event, check);
  video.addEventListener('error', failed); signal.addEventListener('abort', abort, { once: true });
  later(() => { if (!requests && video.readyState < 1) request(); }, SILENCE);
  later(poll, POLL);
  video.src = url; video.load();
 });
}

/** A muted, paused video with its metadata and a frame a canvas can draw.
 * Its position is unspecified: `seekVideo` comes before every drawing.
 * `unreadable` is the message of a video the browser gives up on. */
export async function openVideo(url: string, signal?: AbortSignal, unreadable = UNDECODABLE): Promise<HTMLVideoElement> {
 if (signal?.aborted) throw abortReason(signal);
 const video = document.createElement('video'), reading: Reading = { lazy: false, missed: 0 }, deadline = new AbortController();
 const relay = () => deadline.abort(abortReason(signal)), timer = setTimeout(() => deadline.abort(new Error(TIMEOUT)), OPEN_LIMIT);
 signal?.addEventListener('abort', relay, { once: true });
 try {
  await firstFrame(video, url, reading, deadline.signal, unreadable);
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('Durée vidéo invalide.');
  readings.set(video, reading);
  if (reading.lazy) {
   video.pause();
   // Playback leaves the picture ahead of the position the video reports, where a seek to that position would change nothing.
   // A seek a little further puts them back together, and is cheap: the first second is already decoded.
   const ahead = video.currentTime + .1;
   await seekVideo(video, ahead < video.duration ? ahead : 0, deadline.signal, unreadable);
  }
  // A video that was never shown may report its frame before a canvas can have it: WebKit only starts feeding canvases at the first drawing.
  for (let tries = 0; tries < PAINT_TRIES && !paints(video); tries++) await wait(120, deadline.signal);
  if (deadline.signal.aborted) throw abortReason(deadline.signal);
  return video;
 } catch (error) { closeVideo(video); throw error; } finally { clearTimeout(timer); signal?.removeEventListener('abort', relay); }
}

/** Moves the video to `time` and resolves once the frame of that position can be drawn. */
export function seekVideo(video: HTMLVideoElement, time: number, signal?: AbortSignal, unreadable = UNDECODABLE): Promise<void> {
 if (signal?.aborted) return Promise.reject(abortReason(signal));
 if (!video.seeking && Math.abs(video.currentTime - time) < .001 && hasFrame(video)) return Promise.resolve();
 return new Promise((resolve, reject) => {
  const reading = readings.get(video), timers = new Set<ReturnType<typeof setTimeout>>();
  // `seeked` can come a moment before a lazy decoder has the new frame: where the browser announces frames, that announcement is awaited, briefly.
  const announced = !!reading?.lazy && reading.announces !== false && typeof video.requestVideoFrameCallback === 'function';
  let settled = false, sought = false, fresh = !announced, settling = false, attempts = 0, callback: number | undefined;
  const later = (run: () => void, delay: number) => { if (settled) return; const timer = setTimeout(() => { timers.delete(timer); if (!settled) run(); }, delay); timers.add(timer); };
  function finish(error?: Error) {
   if (settled) return;
   settled = true;
   for (const timer of timers) clearTimeout(timer);
   video.removeEventListener('seeked', landed); video.removeEventListener('loadeddata', check); video.removeEventListener('canplay', check); video.removeEventListener('error', failed);
   signal?.removeEventListener('abort', abort);
   if (callback !== undefined && !fresh) try { video.cancelVideoFrameCallback(callback); } catch { /* Already delivered. */ }
   if (error) reject(error); else resolve();
  }
  const failed = () => finish(new Error(unreadable)), abort = () => { video.pause(); finish(abortReason(signal)); };
  const near = () => Math.abs(video.currentTime - time) < .05;
  function move() {
   attempts++;
   try { video.currentTime = time; } catch (error) { finish(error instanceof Error ? error : new Error('Cette vidéo ne peut pas être lue.')); }
  }
  function check() {
   if (settled) return;
   if (video.error) { failed(); return; }
   // Without `seeked`, a position that is the requested one tells a finished seek from a dropped one.
   if (video.seeking || !hasFrame(video) || !(sought || near())) return;
   if (fresh) { if (reading && announced) { reading.announces = true; reading.missed = 0; } finish(); return; }
   if (settling) return;
   settling = true;
   // Two silences in a row, or one on the first seek: this browser does not announce the frames of a paused video.
   later(() => { if (reading && (++reading.missed >= 2 || reading.announces === undefined)) reading.announces = false; finish(); }, SETTLE);
  }
  const landed = () => { sought = true; check(); };
  const poll = () => { if (!video.seeking && !sought && !near() && attempts < SEEK_ATTEMPTS) move(); check(); later(poll, POLL); };
  video.addEventListener('seeked', landed); video.addEventListener('loadeddata', check); video.addEventListener('canplay', check); video.addEventListener('error', failed);
  signal?.addEventListener('abort', abort, { once: true });
  later(() => finish(new Error(TIMEOUT)), SEEK_LIMIT);
  if (announced) callback = video.requestVideoFrameCallback(() => { fresh = true; check(); });
  move();
  // A seek to where the video already is may raise no event at all.
  later(check, 0); later(poll, POLL);
 });
}
