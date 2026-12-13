import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function moduleFromTS(path) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const framing = await moduleFromTS('../lib/stickers/framing.ts');
const {MIN_ZOOM, MAX_ZOOM, KEEP_VISIBLE, DEFAULT_FRAME, clampZoom, normalizeRotation, angleDelta, fittedSize, boundingBox, limitOffsets, normalizeFrame, transformFrame, fitZoom, coverZoom, fitFrame, coverFrame, toggleFrame, snapRotation, snapOffsets, zoomToSlider, sliderToZoom, frameVariables} = framing;

const close = (actual, expected, tolerance = 1e-6, label = '') => assert.ok(Math.abs(actual - expected) <= tolerance, `${label} ${actual} ≠ ${expected}`);
const landscape = {w: 1600, h: 900}, portrait = {w: 600, h: 1200}, square = {w: 800, h: 800};

/** Where a pixel of the media lands in the sticker: the same chain as `paint`
 * (translate, rotate, then draw at the contain-fit size × zoom). */
function project(frame, point) {
  const angle = frame.rotation * Math.PI / 180, x = point.x * frame.zoom, y = point.y * frame.zoom;
  return {x: frame.offsetX + x * Math.cos(angle) - y * Math.sin(angle), y: frame.offsetY + x * Math.sin(angle) + y * Math.cos(angle)};
}
function unproject(frame, point) {
  const angle = -frame.rotation * Math.PI / 180, x = point.x - frame.offsetX, y = point.y - frame.offsetY;
  return {x: (x * Math.cos(angle) - y * Math.sin(angle)) / frame.zoom, y: (x * Math.sin(angle) + y * Math.cos(angle)) / frame.zoom};
}

test('zoom runs from 20 % to 2000 % and ignores invalid values', () => {
  assert.equal(MIN_ZOOM, .2);
  assert.equal(MAX_ZOOM, 20);
  assert.equal(clampZoom(0), .2);
  assert.equal(clampZoom(-3), .2);
  assert.equal(clampZoom(1e9), 20);
  assert.equal(clampZoom(7.5), 7.5);
  for (const value of [NaN, Infinity, undefined, '3']) assert.equal(clampZoom(value), 1);
});

test('rotation is free, normalised to ]-180, 180] with a tenth of a degree', () => {
  for (const [input, expected] of [[0, 0], [12.34, 12.3], [-12.36, -12.4], [180, 180], [-180, 180], [181, -179], [-181, 179], [270, -90], [360, 0], [725, 5], [-0.04, 0], [179.96, 180], [-179.96, 180], [NaN, 0]]) {
    const value = normalizeRotation(input);
    assert.equal(value, expected, `${input}`);
    assert.ok(!Object.is(value, -0), `${input} is not negative zero`);
  }
  assert.equal(angleDelta(170, -170), 20);
  assert.equal(angleDelta(-170, 170), -20);
  assert.equal(angleDelta(0, 180), 180);
  assert.equal(angleDelta(10, 10 + 720), 0);
});

test('the fitted size matches the exported contain-fit and survives an unknown media', () => {
  assert.deepEqual(fittedSize(landscape), {w: 512, h: 288});
  assert.deepEqual(fittedSize(portrait), {w: 256, h: 512});
  for (const unknown of [null, undefined, {w: 0, h: 0}, {w: NaN, h: 10}, {w: -4, h: 4}]) assert.deepEqual(fittedSize(unknown), {w: 512, h: 512});
  const quarter = boundingBox(landscape, 2, 90);
  close(quarter.w, 576); close(quarter.h, 1024);
  const tilted = boundingBox(square, 1, 45);
  close(tilted.w, 512 * Math.SQRT2); close(tilted.h, 512 * Math.SQRT2);
});

test('a pinch keeps the pixel under the fingers under the fingers', () => {
  const start = {zoom: 1.4, rotation: 20, offsetX: 35, offsetY: -60};
  for (const change of [
    {scale: 2.5, from: {x: 120, y: -80}},
    {scale: .4, rotate: 33, from: {x: -200, y: 150}},
    {scale: 1.7, rotate: -75, from: {x: 40, y: 10}, to: {x: 90, y: -30}},
    {rotate: 180, from: {x: 0, y: 0}},
  ]) {
    const pixel = unproject(start, change.from), next = transformFrame(start, change), landed = project(next, pixel), target = change.to ?? change.from;
    close(landed.x, target.x, 1e-9, 'x'); close(landed.y, target.y, 1e-9, 'y');
    close(next.zoom, start.zoom * (change.scale ?? 1), 1e-12, 'zoom');
    close(next.rotation, start.rotation + (change.rotate ?? 0), 1e-12, 'rotation');
  }
  // One finger: a pure translation.
  assert.deepEqual(transformFrame(DEFAULT_FRAME, {from: {x: 10, y: 10}, to: {x: 25, y: -5}}), {zoom: 1, rotation: 0, offsetX: 15, offsetY: -15});
});

test('a pinch past the limits stays anchored instead of sliding', () => {
  const start = {zoom: 15, rotation: 0, offsetX: 0, offsetY: 0}, focus = {x: 100, y: 60}, pixel = unproject(start, focus);
  const next = transformFrame(start, {scale: 4, from: focus});
  assert.equal(next.zoom, 20);
  const landed = project(next, pixel);
  close(landed.x, focus.x, 1e-9); close(landed.y, focus.y, 1e-9);
  const blocked = transformFrame(next, {scale: 3, from: focus});
  close(blocked.offsetX, next.offsetX, 1e-9); close(blocked.offsetY, next.offsetY, 1e-9);
  assert.equal(transformFrame({...start, zoom: .25}, {scale: .01, from: focus}).zoom, .2);
});

test('many small gesture steps do not drift', () => {
  let frame = {zoom: 1, rotation: 0, offsetX: 0, offsetY: 0};
  const focus = {x: 64, y: -32}, pixel = unproject(frame, focus);
  for (let step = 0; step < 720; step++) frame = transformFrame(frame, {scale: step < 360 ? 1.005 : 1 / 1.005, rotate: .5, from: focus});
  const landed = project(frame, pixel);
  close(landed.x, focus.x, 1e-6); close(landed.y, focus.y, 1e-6);
  close(frame.zoom, 1, 1e-9);
  assert.equal(normalizeRotation(frame.rotation), 0);
});

/** Overlap of the sticker and the media along the four axes that matter for
 * two rectangles: the sticker's sides and the media's sides. */
function overlaps(frame, media) {
  const size = fittedSize(media), w = size.w * frame.zoom, h = size.h * frame.zoom, angle = frame.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const span = (a, b) => Math.abs(a) + Math.abs(b), inside = (offset, sticker, extent) => Math.min(sticker / 2, offset + extent / 2) - Math.max(-sticker / 2, offset - extent / 2);
  const tilted = 512 * span(cos, sin);
  return {
    stickerX: inside(frame.offsetX, 512, span(w * cos, h * sin)), stickerY: inside(frame.offsetY, 512, span(w * sin, h * cos)),
    mediaX: inside(frame.offsetX * cos + frame.offsetY * sin, tilted, w), mediaY: inside(-frame.offsetX * sin + frame.offsetY * cos, tilted, h), w, h,
  };
}

test('the media can leave the sticker but never entirely, at any zoom or angle', () => {
  const strip = {w: 2000, h: 100};
  for (const media of [landscape, portrait, square, strip]) for (const zoom of [.2, 1, 3, 20]) for (const rotation of [0, 30, 45, 90, -135, 180]) {
    for (const [x, y] of [[1e6, 1e6], [-1e6, 1e6], [1e6, -1e6], [-1e6, -1e6], [1e6, 0], [0, -1e6], [300, 7e5]]) {
      const frame = normalizeFrame({zoom, rotation, offsetX: x, offsetY: y}, media), overlap = overlaps(frame, media), label = `${media.w}×${media.h} ${zoom} ${rotation}° ${x},${y}`;
      const keepW = Math.min(KEEP_VISIBLE, overlap.w), keepH = Math.min(KEEP_VISIBLE, overlap.h);
      // Separating axes: an overlap on all four means the rectangles intersect.
      assert.ok(overlap.stickerX > 0 && overlap.stickerY > 0 && overlap.mediaX >= keepW - 1e-6 && overlap.mediaY >= keepH - 1e-6, label);
      if (rotation % 90 === 0 && Math.abs(x) === 1e6 && Math.abs(y) === 1e6) {
        const box = boundingBox(media, zoom, rotation);
        close(overlap.stickerX, Math.min(KEEP_VISIBLE, box.w), 1e-6, `x ${label}`);
        close(overlap.stickerY, Math.min(KEEP_VISIBLE, box.h), 1e-6, `y ${label}`);
      }
      // Held offsets are stable: limiting again changes nothing.
      const again = limitOffsets(frame, media);
      close(again.offsetX, frame.offsetX, 1e-6, label); close(again.offsetY, frame.offsetY, 1e-6, label);
    }
  }
  // A thin strip tilted at 45° would escape a plain bounding-box limit.
  const escaped = normalizeFrame({zoom: 1, rotation: 45, offsetX: 1e6, offsetY: -1e6}, strip);
  assert.ok(Math.hypot(escaped.offsetX, escaped.offsetY) < 362 + 13, `${escaped.offsetX} ${escaped.offsetY}`);
  // At 2000 % every part of the picture can be reached, and dragging along a limit does not slow down.
  const reach = normalizeFrame({zoom: 20, rotation: 0, offsetX: 1e6, offsetY: 77}, landscape);
  assert.deepEqual([reach.offsetX, reach.offsetY], [256 + 5120 - KEEP_VISIBLE, 77]);
  const turned = normalizeFrame({zoom: 2, rotation: 90, offsetX: -40, offsetY: 1e6}, landscape);
  assert.deepEqual([turned.offsetX, turned.offsetY], [-40, 256 + 512 - KEEP_VISIBLE]);
  const inside = {zoom: 1.5, rotation: 12, offsetX: 30, offsetY: -45};
  assert.equal(limitOffsets(inside, landscape), inside);
  assert.equal(limitOffsets({...inside, rotation: 1234.56}, landscape).rotation, 1234.56);
  assert.deepEqual(normalizeFrame({zoom: NaN, rotation: Infinity, offsetX: NaN, offsetY: undefined}, null), DEFAULT_FRAME);
  assert.deepEqual(normalizeFrame(null), DEFAULT_FRAME);
  assert.deepEqual(normalizeFrame({zoom: 900, rotation: 450.04, offsetX: 3, offsetY: -4}, square), {zoom: 20, rotation: 90, offsetX: 3, offsetY: -4});
});

test('a quarter turn about the sticker centre keeps what is in the middle in the middle', () => {
  const frame = {zoom: 3, rotation: 0, offsetX: 120, offsetY: -45}, turned = transformFrame(frame, {rotate: 90});
  assert.deepEqual(turned, {zoom: 3, rotation: 90, offsetX: 45, offsetY: 120});
  const pixel = unproject(frame, {x: 0, y: 0}), landed = project(turned, pixel);
  close(landed.x, 0, 1e-9); close(landed.y, 0, 1e-9);
  let full = frame;
  for (let turn = 0; turn < 4; turn++) full = transformFrame(full, {rotate: 90});
  assert.deepEqual(normalizeFrame(full, landscape), frame);
});

test('fit shows the whole media and fill leaves no empty corner, upright or tilted', () => {
  assert.equal(fitZoom(landscape, 0), 1);
  close(coverZoom(landscape, 0), 16 / 9);
  close(coverZoom(portrait, 0), 2);
  assert.equal(coverZoom(square, 0), 1);
  close(fitZoom(landscape, 90), 1);
  close(coverZoom(landscape, 90), 16 / 9);
  close(fitZoom(square, 45), Math.SQRT1_2);
  close(coverZoom(square, 45), Math.SQRT2);
  const corners = [[-256, -256], [256, -256], [256, 256], [-256, 256]];
  for (const media of [landscape, portrait, square]) for (const rotation of [0, 17, 45, 90, -120, 180]) {
    const size = fittedSize(media);
    const fit = fitFrame({zoom: 3, rotation, offsetX: 80, offsetY: -9}, media), box = boundingBox(media, fit.zoom, rotation);
    assert.deepEqual([fit.offsetX, fit.offsetY, fit.rotation], [0, 0, rotation]);
    close(Math.max(box.w, box.h), 512, 1e-6, `fit ${rotation}`);
    const cover = coverFrame({zoom: .3, rotation, offsetX: 80, offsetY: -9}, media);
    for (const [x, y] of corners) {
      const pixel = unproject(cover, {x, y});
      assert.ok(Math.abs(pixel.x) <= size.w / 2 + 1e-6 && Math.abs(pixel.y) <= size.h / 2 + 1e-6, `cover ${rotation}`);
    }
    // No smaller zoom would cover: one corner touches an edge.
    const tight = corners.some(([x, y]) => { const pixel = unproject(cover, {x, y}); return Math.abs(Math.abs(pixel.x) - size.w / 2) < 1e-6 || Math.abs(Math.abs(pixel.y) - size.h / 2) < 1e-6; });
    assert.ok(tight, `tight ${rotation}`);
  }
  // A very wide strip cannot exceed the zoom limit.
  assert.equal(coverZoom({w: 6000, h: 100}, 0), 20);
});

test('double tap alternates between the whole media and a filled sticker', () => {
  const filled = toggleFrame(DEFAULT_FRAME, landscape);
  close(filled.zoom, 16 / 9);
  assert.deepEqual(toggleFrame(filled, landscape), DEFAULT_FRAME);
  assert.deepEqual(toggleFrame({zoom: 4.2, rotation: 0, offsetX: 120, offsetY: 8}, landscape), DEFAULT_FRAME);
  // A square already fills the sticker: zoom on the tapped point instead.
  const focus = {x: 100, y: -50}, zoomed = toggleFrame(DEFAULT_FRAME, square, focus);
  assert.equal(zoomed.zoom, 2);
  const landed = project(zoomed, unproject(DEFAULT_FRAME, focus));
  close(landed.x, focus.x); close(landed.y, focus.y);
  assert.deepEqual(toggleFrame(zoomed, square), DEFAULT_FRAME);
  assert.equal(toggleFrame({zoom: 1, rotation: 30, offsetX: 0, offsetY: 0}, square).rotation, 30);
});

test('angles hold on quarter turns only inside the tolerance', () => {
  assert.deepEqual(snapRotation(2.9, 3), {rotation: 0, snapped: true});
  assert.deepEqual(snapRotation(-2.9, 3), {rotation: 0, snapped: true});
  assert.equal(snapRotation(-0.5, 3).rotation + 0, 0);
  assert.deepEqual(snapRotation(3.1, 3), {rotation: 3.1, snapped: false});
  assert.deepEqual(snapRotation(88, 3), {rotation: 90, snapped: true});
  assert.deepEqual(snapRotation(-178.5, 3), {rotation: -180, snapped: true});
  assert.deepEqual(snapRotation(451, 3), {rotation: 450, snapped: true});
  assert.deepEqual(snapRotation(45, 3), {rotation: 45, snapped: false});
  assert.deepEqual(snapRotation(1, 0), {rotation: 1, snapped: false});
});

test('dragging is magnetic on the centre and on the sticker edges', () => {
  const zoomed = {zoom: 2, rotation: 0, offsetX: 4, offsetY: -3};
  assert.deepEqual(snapOffsets(zoomed, landscape, 6), {frame: {...zoomed, offsetX: 0, offsetY: 0}, guides: {x: 'center', y: 'center', angle: false}});
  // 1024 × 576 media: its left edge meets the sticker's left edge at +256.
  const left = snapOffsets({...zoomed, offsetX: 252, offsetY: 90}, landscape, 6);
  assert.deepEqual([left.frame.offsetX, left.frame.offsetY], [256, 90]);
  assert.deepEqual(left.guides, {x: 'start', y: null, angle: false});
  const bottom = snapOffsets({...zoomed, offsetX: 100, offsetY: -30}, landscape, 6);
  assert.deepEqual([bottom.frame.offsetX, bottom.frame.offsetY], [100, -32]);
  assert.deepEqual(bottom.guides, {x: null, y: 'end', angle: false});
  // A media narrower than the sticker sticks to the inside of its edges.
  const small = snapOffsets({zoom: .5, rotation: 0, offsetX: -125, offsetY: 131}, landscape, 6);
  assert.deepEqual([small.frame.offsetX, small.frame.offsetY], [-128, 131]);
  assert.equal(small.guides.x, 'start');
  // The nearest magnet wins; none outside the tolerance.
  assert.equal(snapOffsets({zoom: 1.01, rotation: 0, offsetX: 2, offsetY: 0}, square, 6).guides.x, 'center');
  assert.deepEqual(snapOffsets({...zoomed, offsetX: 40, offsetY: 40}, landscape, 6).guides, {x: null, y: null, angle: false});
  // Edges are meaningless when tilted; the centre still holds.
  const tilted = snapOffsets({zoom: 2, rotation: 30, offsetX: 3, offsetY: 200}, landscape, 6);
  assert.deepEqual(tilted.guides, {x: 'center', y: null, angle: false});
  // A quarter turn swaps the edges that matter.
  const turned = snapOffsets({zoom: 2, rotation: 90, offsetX: 30, offsetY: 254}, landscape, 6);
  assert.deepEqual([turned.frame.offsetX, turned.frame.offsetY], [32, 256]);
  const off = snapOffsets(zoomed, landscape, 0);
  assert.equal(off.frame, zoomed);
  // A held magnet can keep more grip on its own axis than a free one.
  const grip = snapOffsets({...zoomed, offsetX: 8, offsetY: 8}, landscape, {x: 9, y: 6});
  assert.deepEqual([grip.frame.offsetX, grip.frame.offsetY], [0, 8]);
  assert.deepEqual(grip.guides, {x: 'center', y: null, angle: false});
});

test('the zoom slider is logarithmic with a notch at 100 %', () => {
  assert.equal(zoomToSlider(.2), 0);
  close(zoomToSlider(20), 1, 1e-12);
  close(zoomToSlider(2), .5, 1e-12);
  assert.equal(sliderToZoom(0), .2);
  assert.equal(sliderToZoom(1), 20);
  close(sliderToZoom(.5), 2, 1e-9);
  assert.equal(sliderToZoom(-4), .2);
  assert.equal(sliderToZoom(9), 20);
  assert.equal(sliderToZoom(NaN), .2);
  for (const zoom of [.2, .35, .5, 2, 3, 7.5, 12, 20]) close(sliderToZoom(zoomToSlider(zoom)), zoom, .001, `${zoom}`);
  assert.equal(sliderToZoom(zoomToSlider(1.02)), 1);
  assert.equal(sliderToZoom(zoomToSlider(.98)), 1);
  assert.notEqual(sliderToZoom(zoomToSlider(1.08)), 1);
  // Equal slider steps multiply the zoom by equal amounts.
  close(sliderToZoom(.75) / sliderToZoom(.5), sliderToZoom(.5) / sliderToZoom(.25), .01);
  // Positions never go backwards, and the notch is the only plateau.
  let previous = 0, plateau = 0;
  for (let step = 0; step <= 1000; step++) {
    const zoom = sliderToZoom(step / 1000);
    assert.ok(zoom >= previous, `${step}`);
    if (zoom === previous) { plateau++; assert.equal(zoom, 1, `${step}`); }
    previous = zoom;
  }
  assert.ok(plateau > 0 && plateau < 16, `${plateau}`);
});

test('valid frames are left untouched by a second validation', () => {
  for (const media of [landscape, portrait, square, null]) for (const frame of [DEFAULT_FRAME, {zoom: 20, rotation: 180, offsetX: -5000, offsetY: 310}, {zoom: .2, rotation: -44.9, offsetX: 250, offsetY: -250}, {zoom: 3.333, rotation: 12.3, offsetX: 1e5, offsetY: -1e5}]) {
    const once = normalizeFrame(frame, media), twice = normalizeFrame(once, media);
    assert.equal(twice.zoom, once.zoom); assert.equal(twice.rotation, once.rotation);
    close(twice.offsetX, once.offsetX, 1e-6); close(twice.offsetY, once.offsetY, 1e-6);
  }
});

test('the preview is placed exactly like the exported painting', async () => {
  assert.deepEqual(frameVariables({zoom: 2.5, rotation: -12.5, offsetX: 128, offsetY: -256}), {'--frame-x': '25%', '--frame-y': '-50%', '--frame-rotation': '-12.5deg', '--frame-zoom': '2.5'});
  assert.deepEqual(frameVariables({zoom: 1, rotation: 0}), {'--frame-x': '0%', '--frame-y': '0%', '--frame-rotation': '0deg', '--frame-zoom': '1'});
  // A non-finite value would drop the whole CSS declaration.
  assert.deepEqual(frameVariables({zoom: NaN, rotation: Infinity, offsetX: NaN, offsetY: 5376}), {'--frame-x': '0%', '--frame-y': '1050%', '--frame-rotation': '0deg', '--frame-zoom': '1'});
  // The media fills the stage and one transform reads the variables, in the order `paint` applies them.
  const css = await readFile(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.stage-media\{[^}]*left:0;top:0;[^}]*transform:translate\(var\(--frame-x,0%\),var\(--frame-y,0%\)\) rotate\(var\(--frame-rotation,0deg\)\) scale\(var\(--frame-zoom,1\)\)/);
  const source = await readFile(new URL('../lib/stickers/convert.ts', import.meta.url), 'utf8');
  assert.match(source, /ctx\.translate\(256\+frame\.offsetX,256\+frame\.offsetY\);ctx\.rotate\(frame\.rotation\*Math\.PI\/180\);ctx\.drawImage\(source,-w\*ratio\/2,-h\*ratio\/2,w\*ratio,h\*ratio\)/);
});
