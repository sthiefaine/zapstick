/** How the muted preview video follows the sound clock.
 *
 * Seeking is the expensive way to catch up: on a phone, a seek into the middle
 * of a long video costs more time than the drift it was meant to correct, so
 * chasing the clock with seeks never converges and the picture stutters for
 * good. A small drift is therefore absorbed by playing slightly faster or
 * slower. Only a real jump (the loop, a new selection) is a seek, and it is
 * aimed ahead by what the previous seek cost, so the picture lands in time. */
export type ClockWindow = {
 /** First second of the loop, and its length. */
 start: number; length: number;
 /** Seconds the last seek took on this device. */
 lead: number;
};
export type ClockStep = { rate: number; seek: number | null };

/** Under this drift (seconds) nothing is corrected: it cannot be seen. */
const IN_SYNC = .05;
/** Beyond this drift the video is somewhere else: only a seek brings it back. */
const JUMP = .75;
/** A seek is never aimed further ahead than this. */
export const MAX_SEEK_LEAD = .75;
const MIN_RATE = .75, MAX_RATE = 1.5;

export function followClock(video: number, clock: number, window: ClockWindow): ClockStep {
 const drift = video - clock;
 if (!Number.isFinite(drift) || Math.abs(drift) <= IN_SYNC) return { rate: 1, seek: null };
 const length = Math.max(0, Number.isFinite(window.length) ? window.length : 0);
 // A short loop wraps by less than the usual jump: half of it is already one.
 if (Math.abs(drift) <= Math.min(JUMP, Math.max(.2, length / 2))) {
  // Late by 0.3 s plays at 1.3: caught up in about a second, in steps that do not retune the decoder at every frame.
  const rate = Math.round(Math.max(MIN_RATE, Math.min(MAX_RATE, 1 - drift)) * 20) / 20;
  return { rate, seek: null };
 }
 const lead = Math.max(0, Math.min(MAX_SEEK_LEAD, Number.isFinite(window.lead) ? window.lead : 0));
 const target = clock + lead - window.start;
 return { rate: 1, seek: window.start + (length > 0 ? ((target % length) + length) % length : 0) };
}
