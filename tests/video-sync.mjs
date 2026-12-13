import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../lib/stickers/video-sync.ts', import.meta.url), 'utf8');
const {followClock, MAX_SEEK_LEAD} = await import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText).toString('base64')}`);
const window = {start: 2, length: 9, lead: 0};

test('a picture in time is left alone', () => {
  assert.deepEqual(followClock(5, 5, window), {rate: 1, seek: null});
  assert.deepEqual(followClock(5.04, 5, window), {rate: 1, seek: null});
  assert.deepEqual(followClock(Number.NaN, 5, window), {rate: 1, seek: null});
});

test('a small drift changes the speed, never the position', () => {
  const late = followClock(4.7, 5, window), early = followClock(5.2, 5, window);
  assert.equal(late.seek, null);assert.ok(late.rate > 1 && late.rate <= 1.5);
  assert.equal(early.seek, null);assert.ok(early.rate < 1 && early.rate >= .75);
  assert.equal(followClock(4.3, 5, window).rate, 1.5);
});

test('a jump is a seek aimed ahead by what the last seek cost, inside the loop', () => {
  const jump = followClock(10.9, 2.1, window);
  assert.equal(jump.rate, 1);assert.ok(Math.abs(jump.seek - 2.1) < 1e-9);
  const ahead = followClock(10.9, 2.1, {...window, lead: .4});
  assert.equal(ahead.rate, 1);assert.ok(Math.abs(ahead.seek - 2.5) < 1e-9);
  // Near the end of the loop the target wraps to its beginning; an absurd lead is bounded.
  const wrapped = followClock(3, 10.8, {...window, lead: .4});
  assert.ok(Math.abs(wrapped.seek - 2.2) < 1e-9);
  assert.ok(Math.abs(followClock(3, 6, {...window, lead: 99}).seek - (6 + MAX_SEEK_LEAD)) < 1e-9);
  // A loop shorter than the usual threshold still wraps with a seek.
  assert.notEqual(followClock(2.45, 2.02, {start: 2, length: .5, lead: 0}).seek, null);
});

test('on a device where every seek is slow, playback settles instead of seeking for ever', () => {
  // The video needs 0.4 s for each seek, far more than the old 0.09 s tolerance.
  const cost = .4, step = 1 / 60, loop = {start: 1.1, length: 7.9};
  let clock = loop.start, video = loop.start, rate = 1, busy = 0, lead = 0, pending = null, seeks = 0, seeksAfterWarmup = 0, worst = 0;
  for (let tick = 0; tick < 60 * 40; tick++) {
    clock += step;if (clock >= loop.start + loop.length) clock -= loop.length;
    if (busy > 0) {busy -= step;if (busy <= 0) {video = pending;lead = cost;}}
    else {
      video += step * rate;
      const next = followClock(video, clock, {...loop, lead});
      rate = next.rate;
      if (next.seek !== null) {pending = next.seek;busy = cost;seeks++;if (tick > 60 * 10) seeksAfterWarmup++;}
      else if (tick > 60 * 10) worst = Math.max(worst, Math.abs(video - clock));
    }
  }
  // Forty seconds hold five loops: one seek per loop, plus one to learn what a seek costs.
  assert.ok(seeks <= 7, `${seeks} seeks`);assert.ok(seeksAfterWarmup <= 4, `${seeksAfterWarmup} seeks once settled`);
  assert.ok(worst < .2, `drift ${worst}`);
});
