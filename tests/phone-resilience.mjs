import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function moduleFromTS(path) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const {capturePointer, releasePointer} = await moduleFromTS('../components/zapstick/pointer-capture.ts');
const {FIRST_FRAME_TIME, firstFrameTime, revealFirstFrame, playRejection} = await moduleFromTS('../components/zapstick/first-frame.ts');
const {createGestureSteps} = await moduleFromTS('../components/zapstick/gesture-steps.ts');
const {STORAGE_RETRY_DELAYS, persistWithRetry, loadWithRetry} = await moduleFromTS('../components/zapstick/persist-retry.ts');

/** What Safari throws once the touch was cancelled by a scroll or a pinch. */
const cancelledTouch = () => { throw new DOMException('The object can not be found here.', 'NotFoundError'); };

test('a refused pointer capture is reported, never thrown', () => {
  const captured = [], working = {setPointerCapture: id => captured.push(id), hasPointerCapture: id => captured.includes(id), releasePointerCapture: id => captured.splice(captured.indexOf(id), 1)};
  assert.equal(capturePointer(working, 7), true);
  assert.deepEqual(captured, [7]);
  releasePointer(working, 7);
  assert.deepEqual(captured, []);
  // Releasing what is not held asks the browser nothing.
  releasePointer({...working, releasePointerCapture: cancelledTouch}, 7);

  const safari = {setPointerCapture: cancelledTouch, hasPointerCapture: () => true, releasePointerCapture: cancelledTouch};
  assert.equal(capturePointer(safari, 7), false);
  assert.doesNotThrow(() => releasePointer(safari, 7));
  assert.doesNotThrow(() => releasePointer({...safari, hasPointerCapture: cancelledTouch}, 7));
});

test('the first frame of a paused video is asked for inside the media, never at 0', () => {
  assert.equal(firstFrameTime(10), FIRST_FRAME_TIME);
  assert.equal(firstFrameTime(10, 4), 4);
  assert.equal(firstFrameTime(10, 12), 10 - FIRST_FRAME_TIME);
  assert.equal(firstFrameTime(10, -3), FIRST_FRAME_TIME);
  assert.equal(firstFrameTime(10, NaN), FIRST_FRAME_TIME);
  // Shorter than the nudge itself: the middle, still not 0.
  assert.equal(firstFrameTime(.001), .0005);
  // A duration that is not known yet does not bound the seek.
  for (const unknown of [NaN, Infinity, 0, -1]) {
    assert.equal(firstFrameTime(unknown), FIRST_FRAME_TIME);
    assert.equal(firstFrameTime(unknown, 3), 3);
  }
});

test('only a paused video with metadata and no picture is sent to its first frame', () => {
  const video = state => ({paused: true, seeking: false, readyState: 1, duration: 8, currentTime: 0, ...state});
  const waiting = video();
  assert.equal(revealFirstFrame(waiting, 2), true);
  assert.equal(waiting.currentTime, 2);
  const fresh = video();
  assert.equal(revealFirstFrame(fresh), true);
  assert.equal(fresh.currentTime, FIRST_FRAME_TIME);
  // Playing, already seeking, without metadata, or with a picture: left alone.
  for (const state of [{paused: false}, {seeking: true}, {readyState: 0}, {readyState: 2}, {readyState: 4}]) {
    const other = video(state);
    assert.equal(revealFirstFrame(other, 2), false, JSON.stringify(state));
    assert.equal(other.currentTime, 0);
  }
  // A browser that refuses the seek does not break the caller.
  const refusing = {paused: true, seeking: false, readyState: 1, duration: 8, get currentTime() { return 0; }, set currentTime(_) { throw new DOMException('Not seekable', 'InvalidStateError'); }};
  assert.equal(revealFirstFrame(refusing), false);
});

test('a rejected play() is read as refused, interrupted or failed', () => {
  assert.equal(playRejection(new DOMException('The request is not allowed by the user agent.', 'NotAllowedError')), 'refused');
  assert.equal(playRejection(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError')), 'interrupted');
  assert.equal(playRejection(new DOMException('No supported source.', 'NotSupportedError')), 'failed');
  assert.equal(playRejection(new Error('anything')), 'failed');
  assert.equal(playRejection(undefined), 'failed');
  assert.equal(playRejection('NotAllowedError'), 'failed');
});

test('gesture events skipped during a touch pinch are not applied later in one jump', () => {
  const steps = createGestureSteps();
  // A trackpad pinch: every event is applied, and their product is the whole pinch.
  let zoom = 1;
  for (const scale of [.9, .7, .5, .4]) zoom *= steps.step(scale, 0).scale;
  assert.ok(Math.abs(zoom - .4) < 1e-9);

  // A touch pinch to 40 %: the pointers did the zooming, the gesture events were skipped.
  steps.begin();
  for (const scale of [.9, .7, .5, .4]) steps.step(scale, 0);
  // Safari sends one more change once the fingers have left. It must not zoom by 0.4 again (40 % → 16 %, shown as the 20 % floor).
  const late = steps.step(.4, 0);
  assert.equal(late.scale, 1);
  assert.equal(late.rotate, 0);

  // The rotation follows the same rule, and a new gesture starts from 1 and 0°.
  steps.begin();
  assert.deepEqual(steps.step(2, 10), {scale: 2, rotate: 10});
  assert.deepEqual(steps.step(3, 25), {scale: 1.5, rotate: 15});
  steps.begin();
  assert.deepEqual(steps.step(1.2, -5), {scale: 1.2, rotate: -5});
});

test('a save that fails for a moment is retried without telling anyone', async () => {
  const waits = [], wait = async milliseconds => { waits.push(milliseconds); };
  let calls = 0;
  const flaky = async value => { calls++; assert.equal(value, 'collection'); if (calls < 3) throw new Error('busy'); };
  assert.equal(await persistWithRetry(flaky, 'collection', {wait}), 'saved');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [...STORAGE_RETRY_DELAYS]);
  assert.ok(STORAGE_RETRY_DELAYS.length >= 1 && STORAGE_RETRY_DELAYS.length <= 4, 'bounded');
  assert.ok(STORAGE_RETRY_DELAYS.reduce((sum, delay) => sum + delay, 0) <= 5000, 'the person is told within seconds');

  // The first attempt is not delayed.
  let once = 0;
  assert.equal(await persistWithRetry(async () => { once++; }, 'collection', {wait: () => assert.fail('no wait')}), 'saved');
  assert.equal(once, 1);
});

test('a save that keeps failing is reported after a bounded number of attempts, with its last error', async () => {
  let calls = 0;
  await assert.rejects(persistWithRetry(async () => { calls++; throw new Error(`attempt ${calls}`); }, 'collection', {wait: async () => {}}), /attempt 3/);
  assert.equal(calls, STORAGE_RETRY_DELAYS.length + 1);
  calls = 0;
  await assert.rejects(persistWithRetry(async () => { calls++; throw new Error('never'); }, 'collection', {delays: [], wait: async () => {}}), /never/);
  assert.equal(calls, 1);
});

test('a save replaced by a newer one stops without a verdict', async () => {
  // Replaced while the write was failing: no wait, no retry, no error.
  let calls = 0;
  assert.equal(await persistWithRetry(async () => { calls++; throw new Error('busy'); }, 'old', {superseded: () => true, wait: () => assert.fail('no wait')}), 'superseded');
  assert.equal(calls, 1);
  // Replaced during the pause before the retry.
  calls = 0; let replaced = false;
  assert.equal(await persistWithRetry(async () => { calls++; throw new Error('busy'); }, 'old', {superseded: () => replaced, wait: async () => { replaced = true; }}), 'superseded');
  assert.equal(calls, 1);
  // A save that works is a save, whatever came after.
  assert.equal(await persistWithRetry(async () => {}, 'old', {superseded: () => true}), 'saved');
});

test('a collection that cannot be read is tried again before giving up', async () => {
  let calls = 0;
  assert.deepEqual(await loadWithRetry(async () => { calls++; if (calls < 2) throw new Error('busy'); return {stickers: []}; }, {wait: async () => {}}), {stickers: []});
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(loadWithRetry(async () => { calls++; throw new Error('unreadable'); }, {wait: async () => {}}), /unreadable/);
  assert.equal(calls, STORAGE_RETRY_DELAYS.length + 1);
  // A collection that is legitimately empty is a result, not a failure.
  assert.equal(await loadWithRetry(async () => undefined, {wait: () => assert.fail('no wait')}), undefined);
});
