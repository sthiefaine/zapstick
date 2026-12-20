/** Storage that tries again by itself before anyone is told.
 *
 * Reading or writing the local collection can fail for a moment: the tab comes
 * back from the background, Safari is busy reclaiming storage. Such a failure
 * fixes itself, so it is retried a bounded number of times and only reported if
 * it still fails. */
export const STORAGE_RETRY_DELAYS: readonly number[] = [600, 2000];

type Options = {
  delays?: readonly number[];
  /** The result is no longer wanted: stop without a verdict. */
  superseded?: () => boolean;
  wait?: (milliseconds: number) => Promise<void>;
};
const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

/** Runs `operation` until it succeeds, at most `delays.length` more times.
 * Resolves with its value, or with `undefined` once superseded; rejects with
 * the last error when every attempt failed. */
async function withRetry<T>(operation: () => Promise<T>, {delays = STORAGE_RETRY_DELAYS, superseded = () => false, wait = pause}: Options): Promise<{value: T} | undefined> {
  for (let attempt = 0; ; attempt++) {
    try { return {value: await operation()}; }
    catch (error) {
      if (superseded()) return undefined;
      if (attempt >= delays.length) throw error;
      await wait(delays[attempt]);
      if (superseded()) return undefined;
    }
  }
}

export type PersistOutcome = 'saved' | 'superseded';
/** `superseded` when a newer value is already queued behind this one: it
 * carries the same data, so its own attempt gives the verdict. */
export async function persistWithRetry<T>(save: (value: T) => Promise<void>, value: T, options: Options = {}): Promise<PersistOutcome> {
  return await withRetry(() => save(value), options) ? 'saved' : 'superseded';
}

export async function loadWithRetry<T>(load: () => Promise<T>, options: Omit<Options, 'superseded'> = {}): Promise<T> {
  return (await withRetry(load, options))!.value;
}
