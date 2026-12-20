/** What a phone needs before a `<video>` shows anything.
 *
 * iOS loads only the metadata of a video that is not playing, whatever
 * `preload` says, and paints nothing until playback starts or a seek completes.
 * `play()` without a gesture is allowed when muted and inline, except in Low
 * Power Mode where it is refused. */

/** Never exactly 0: a seek to the current time is ignored and loads nothing. */
export const FIRST_FRAME_TIME = .001;

/** Where a paused video is sent so that it shows a picture: the start of the
 * selection, held inside the media. */
export function firstFrameTime(duration: number, start = 0): number {
  // An unknown duration (a stream, or metadata still arriving) does not bound the seek.
  const length = Number.isFinite(duration) && duration > 0 ? duration : Infinity, wanted = Number.isFinite(start) && start > 0 ? start : 0;
  const low = Math.min(FIRST_FRAME_TIME, length / 2), high = Math.max(low, length - FIRST_FRAME_TIME);
  return Math.min(high, Math.max(low, wanted));
}

type Seekable = Pick<HTMLVideoElement, 'paused' | 'seeking' | 'readyState' | 'duration' | 'currentTime'>;
/** Asks a paused video that has its metadata, and no picture yet, for one. */
export function revealFirstFrame(video: Seekable, start = 0): boolean {
  // 1: HAVE_METADATA. Before it there is nothing to seek; from 2 a picture is already there.
  if (!video.paused || video.seeking || video.readyState !== 1) return false;
  try { video.currentTime = firstFrameTime(video.duration, start); return true; } catch { return false; }
}

export type PlayRejection = 'refused' | 'interrupted' | 'failed';
/** Why `play()` was rejected: `refused` waits for a tap, `interrupted` is a
 * pause or another source that arrived first and needs no reaction. */
export function playRejection(reason: unknown): PlayRejection {
  const name = typeof reason === 'object' && reason !== null && 'name' in reason ? String((reason as {name: unknown}).name) : '';
  return name === 'NotAllowedError' ? 'refused' : name === 'AbortError' ? 'interrupted' : 'failed';
}
