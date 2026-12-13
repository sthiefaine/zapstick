import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function moduleFromTS(path) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const {createPlayhead} = await moduleFromTS('../lib/stickers/playhead.ts');

test('the playhead tells its listeners only when the time really changes', () => {
  const playhead = createPlayhead(), seen = [];
  const stop = playhead.subscribe(() => seen.push(playhead.get()));
  assert.equal(playhead.get(), 0);
  playhead.set(1.25); playhead.set(1.25); playhead.set(Number.NaN); playhead.set(Infinity); playhead.set(2);
  assert.deepEqual(seen, [1.25, 2]);
  assert.equal(playhead.get(), 2);
  stop(); playhead.set(3);
  assert.deepEqual(seen, [1.25, 2]);
  assert.equal(playhead.get(), 3);
});

test('a listener may unsubscribe while the playhead is notifying', () => {
  const playhead = createPlayhead(4), calls = [];
  const stopFirst = playhead.subscribe(() => { calls.push('first'); stopFirst(); });
  playhead.subscribe(() => calls.push('second'));
  playhead.set(5); playhead.set(6);
  assert.deepEqual(calls, ['first', 'second', 'second']);
});

test('playback never re-renders the whole editor', async () => {
  const studio = await readFile(new URL('../components/zapstick/studio.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(studio, /setPlayhead/);
  assert.match(studio, /createPlayhead\(\)/);
  const timeline = await readFile(new URL('../components/zapstick/animation-timeline.tsx', import.meta.url), 'utf8');
  assert.match(timeline, /requestAnimationFrame/);
  assert.doesNotMatch(timeline, /setTimeout\(render/);
});
