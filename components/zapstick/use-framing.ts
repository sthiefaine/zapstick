'use client';

import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject} from 'react';
import {createGestureSteps} from './gesture-steps';
import {FRAME_SIZE, NO_GUIDES, angleDelta, frameVariables, limitOffsets, normalizeFrame, snapOffsets, snapRotation, toggleFrame, transformFrame, type Frame, type Guides, type MediaSize, type Point} from '@/lib/stickers/framing';

export type FrameChange = (frame: Frame, media: MediaSize) => Frame;
/** `animate` eases a jump, `turning` shows the right-angle guide, `announce`
 * reads the result to assistive technology once the input settles. Sliders
 * announce their own value and leave it out. */
export type FrameUpdate = (change: FrameChange, options?: {animate?: boolean; turning?: boolean; announce?: boolean}) => void;
type Options = {
  /** The square sticker preview: it carries the placement variables and the keyboard focus. */
  stage: RefObject<HTMLElement | null>;
  /** The area that receives the gestures. It may be wider than the stage, so a second finger rarely misses. */
  surface: RefObject<HTMLElement | null>;
  frame: Frame;
  enabled: boolean;
  /** Changes with the edited media: an unfinished gesture never reaches the next one. */
  resetKey: string | undefined;
  haptics: boolean;
  onChange: (frame: Frame) => void;
};
type Gesture = {points: Map<number, Point>; rect: DOMRect; raw: Frame; shown: Frame; twist: number; turning: boolean; moved: boolean; hold: Point | null; downAt: number; down: Point; guides: Guides};

const TAP_SLOP = 5, RESUME_SLOP = 6, DOUBLE_TAP_MS = 300, DOUBLE_TAP_DISTANCE = 28;
const SNAP_DISTANCE = 6, SNAP_RELEASE = 1.5, ANGLE_SNAP = 3;
/** A pinch always twists a little: the angle follows only once the fingers have travelled this far around their centre. */
const TWIST_TRAVEL = 10, MIN_PINCH_DISTANCE = 24;
const FEEDBACK_MS = 700, ANIMATION_MS = 240, ANNOUNCE_MS = 600;
const CONTROLS = 'button,a,input,select,textarea,[role=slider]';

function measure(stage: HTMLElement | null): MediaSize {
  const media = stage?.querySelector('.stage-media');
  if (typeof HTMLVideoElement !== 'undefined' && media instanceof HTMLVideoElement) return {w: media.videoWidth, h: media.videoHeight};
  if (typeof HTMLImageElement !== 'undefined' && media instanceof HTMLImageElement) return {w: media.naturalWidth, h: media.naturalHeight};
  if (typeof HTMLCanvasElement !== 'undefined' && media instanceof HTMLCanvasElement) return {w: media.width, h: media.height};
  return {w: 0, h: 0};
}
const sameFrame = (a: Frame, b: Frame) => a.zoom === b.zoom && a.rotation === b.rotation && a.offsetX === b.offsetX && a.offsetY === b.offsetY;
const sameGuides = (a: Guides, b: Guides) => a.x === b.x && a.y === b.y && a.angle === b.angle;
const stagePoint = (point: Point, rect: DOMRect): Point => ({x: (point.x - rect.left - rect.width / 2) * FRAME_SIZE / (rect.width || FRAME_SIZE), y: (point.y - rect.top - rect.height / 2) * FRAME_SIZE / (rect.height || FRAME_SIZE)});
const middle = (a: Point, b: Point): Point => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});

/** Direct manipulation of the media in the sticker: one finger moves, two
 * fingers move, zoom and tilt around the point between them, the wheel zooms
 * on the cursor and a double tap alternates between whole and filled.
 *
 * The placement is written to the stage as CSS variables at once, so the media
 * follows the finger without waiting for a render; React receives the same
 * value at most once per frame for the sliders and read-outs. */
export function useFraming({stage: stageRef, surface: surfaceRef, frame, enabled, resetKey, haptics, onChange}: Options) {
  const [guides, setGuides] = useState<Guides>(NO_GUIDES), [active, setActive] = useState(false), [touched, setTouched] = useState(false), [announced, setAnnounced] = useState<Frame | null>(null);
  const latest = useRef(frame), scheduled = useRef<number | null>(null), gesture = useRef<Gesture | null>(null), lastTap = useRef<{at: number; point: Point} | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), animation = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), announcing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef({onChange, enabled, haptics, frame, guides: NO_GUIDES});

  const paint = useCallback((next: Frame) => {
    const style = stageRef.current?.style;
    if (style) for (const [name, value] of Object.entries(frameVariables(next))) style.setProperty(name, value);
  }, [stageRef]);
  const cancelCommit = useCallback(() => { if (scheduled.current !== null) { cancelAnimationFrame(scheduled.current); scheduled.current = null; } }, []);
  const show = useCallback((next: Frame) => {
    latest.current = next; paint(next);
    if (scheduled.current === null) scheduled.current = requestAnimationFrame(() => { scheduled.current = null; live.current.onChange(latest.current); });
  }, [paint]);
  const commit = useCallback(() => { if (scheduled.current !== null) { cancelCommit(); live.current.onChange(latest.current); } }, [cancelCommit]);
  const guide = useCallback((next: Guides) => {
    const previous = live.current.guides;
    if (sameGuides(previous, next)) return;
    live.current.guides = next; setGuides(next);
    const engaged = (next.x && next.x !== previous.x) || (next.y && next.y !== previous.y) || (next.angle && !previous.angle);
    if (engaged && live.current.haptics) try { navigator.vibrate?.(8); } catch { /* Haptics are optional. */ }
  }, []);
  const feedback = useCallback((lasting: boolean) => {
    clearTimeout(idle.current); setActive(true);
    if (!lasting) idle.current = setTimeout(() => { setActive(false); guide(NO_GUIDES); }, FEEDBACK_MS);
  }, [guide]);
  const announce = useCallback(() => {
    clearTimeout(announcing.current);
    announcing.current = setTimeout(() => setAnnounced(latest.current), ANNOUNCE_MS);
  }, []);
  const drop = useCallback(() => {
    const current = gesture.current; gesture.current = null;
    if (!current) return;
    for (const id of current.points.keys()) try { surfaceRef.current?.releasePointerCapture(id); } catch { /* Already released. */ }
  }, [surfaceRef]);

  // React state is the reference whenever no gesture or pending frame is ahead of it.
  useLayoutEffect(() => { live.current.onChange = onChange; live.current.enabled = enabled; live.current.haptics = haptics; live.current.frame = frame; });
  useLayoutEffect(() => {
    if (gesture.current || scheduled.current !== null) return;
    latest.current = frame; paint(frame);
  }, [frame, paint]);
  const quiet = useCallback(() => {
    drop(); lastTap.current = null;
    clearTimeout(idle.current); clearTimeout(animation.current);
    stageRef.current?.removeAttribute('data-frame-animate');
    live.current.guides = NO_GUIDES; setGuides(NO_GUIDES); setActive(false);
  }, [drop, stageRef]);
  // Another media: unfinished input is discarded and the stage shows the state again.
  useLayoutEffect(() => {
    cancelCommit(); clearTimeout(announcing.current);
    latest.current = live.current.frame; paint(latest.current);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- feedback of the abandoned media
    quiet(); setAnnounced(null);
  }, [resetKey, cancelCommit, paint, quiet]);
  // An editor that stops accepting input keeps what is already on screen.
  useLayoutEffect(() => {
    if (enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- feedback of the interrupted gesture
    commit(); quiet();
  }, [enabled, commit, quiet]);
  useEffect(() => () => { cancelCommit(); clearTimeout(idle.current); clearTimeout(animation.current); clearTimeout(announcing.current); }, [cancelCommit]);

  const update = useCallback<FrameUpdate>((change, options) => {
    if (!live.current.enabled) return;
    const media = measure(stageRef.current), previous = latest.current, next = normalizeFrame(change(previous, media), media);
    if (sameFrame(previous, next)) return;
    const element = stageRef.current;
    clearTimeout(animation.current);
    // A jump is animated; a turn past ±180° is not, it would spin the long way round.
    if (element && options?.animate && Math.abs(next.rotation - previous.rotation) <= 180) {
      element.setAttribute('data-frame-animate', '');
      animation.current = setTimeout(() => element.removeAttribute('data-frame-animate'), ANIMATION_MS);
    } else element?.removeAttribute('data-frame-animate');
    if (options?.turning) guide({...NO_GUIDES, angle: next.rotation % 90 === 0});
    else if (live.current.guides !== NO_GUIDES) guide(NO_GUIDES);
    show(next); feedback(false);
    if (options?.announce) announce();
  }, [announce, feedback, guide, show, stageRef]);

  const pointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!live.current.enabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (event.target instanceof Element && event.target.closest(CONTROLS)) return;
    // A primary pointer starts a new contact: fingers the browser never released are forgotten.
    if (gesture.current && event.isPrimary) drop();
    const current = gesture.current;
    if (current && current.points.size >= 2) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect?.width) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The gesture still works without capture. */ }
    const point = {x: event.clientX, y: event.clientY};
    stageRef.current?.removeAttribute('data-frame-animate');
    if (!current) {
      commit();
      gesture.current = {points: new Map([[event.pointerId, point]]), rect, raw: latest.current, shown: latest.current, twist: 0, turning: false, moved: false, hold: null, downAt: event.timeStamp, down: point, guides: NO_GUIDES};
    } else {
      // A second finger: continue from what is shown, and never read this contact as a tap.
      current.raw = current.shown; current.twist = 0; current.turning = false; current.moved = true; current.hold = null;
      current.points.set(event.pointerId, point);
      feedback(true);
    }
    setTouched(true);
  }, [commit, drop, feedback, stageRef]);

  const pointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const current = gesture.current, previous = current?.points.get(event.pointerId);
    if (!current || !previous || !live.current.enabled) return;
    const next = {x: event.clientX, y: event.clientY}, media = measure(stageRef.current), tolerance = SNAP_DISTANCE * FRAME_SIZE / current.rect.width;
    let shown: Frame, guides = NO_GUIDES;
    if (current.points.size === 1) {
      // A tap, or the finger that stays after a pinch, must not nudge the media.
      const anchor = current.moved ? current.hold : current.down;
      if (anchor) {
        if (Math.hypot(next.x - anchor.x, next.y - anchor.y) < (current.moved ? RESUME_SLOP : TAP_SLOP)) return;
        current.moved = true; current.hold = null; current.points.set(event.pointerId, next); feedback(true);
        return;
      }
      current.points.set(event.pointerId, next);
      current.raw = limitOffsets(transformFrame(current.raw, {from: stagePoint(previous, current.rect), to: stagePoint(next, current.rect)}), media);
      const held = current.guides, snapped = snapOffsets(current.raw, media, {x: tolerance * (held.x ? SNAP_RELEASE : 1), y: tolerance * (held.y ? SNAP_RELEASE : 1)});
      shown = snapped.frame; guides = snapped.guides;
    } else {
      const [firstId, secondId] = current.points.keys(), before = [current.points.get(firstId)!, current.points.get(secondId)!];
      current.points.set(event.pointerId, next);
      const after = [current.points.get(firstId)!, current.points.get(secondId)!];
      const spanBefore = Math.hypot(before[1].x - before[0].x, before[1].y - before[0].y), spanAfter = Math.hypot(after[1].x - after[0].x, after[1].y - after[0].y);
      const steady = spanBefore >= MIN_PINCH_DISTANCE && spanAfter >= MIN_PINCH_DISTANCE;
      let rotate = steady ? angleDelta(Math.atan2(before[1].y - before[0].y, before[1].x - before[0].x) * 180 / Math.PI, Math.atan2(after[1].y - after[0].y, after[1].x - after[0].x) * 180 / Math.PI) : 0;
      if (!current.turning) {
        current.twist += rotate; rotate = 0;
        if (Math.abs(current.twist) * Math.PI / 180 * spanAfter / 2 >= TWIST_TRAVEL) current.turning = true;
      }
      const focus = stagePoint(middle(after[0], after[1]), current.rect);
      current.raw = limitOffsets(transformFrame(current.raw, {scale: steady ? spanAfter / spanBefore : 1, rotate, from: stagePoint(middle(before[0], before[1]), current.rect), to: focus}), media);
      shown = current.raw;
      if (current.turning) {
        const angle = snapRotation(current.raw.rotation, ANGLE_SNAP * (current.guides.angle ? SNAP_RELEASE : 1));
        // The held angle turns around the fingers, like the gesture itself.
        if (angle.snapped) { shown = transformFrame(current.raw, {rotate: angle.rotation - current.raw.rotation, from: focus}); guides = {...NO_GUIDES, angle: true}; }
      }
    }
    current.shown = normalizeFrame(shown, media); current.guides = guides;
    guide(guides); show(current.shown);
  }, [feedback, guide, show, stageRef]);

  const pointerEnd = useCallback((event: PointerEvent<HTMLElement>) => {
    const current = gesture.current, point = current?.points.get(event.pointerId);
    if (!current || !point) return;
    current.points.delete(event.pointerId);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* Already released. */ }
    if (current.points.size) {
      // The remaining finger continues from what is shown, once it really moves.
      current.raw = current.shown; current.twist = 0; current.turning = false; current.hold = current.points.values().next().value ?? null; current.guides = NO_GUIDES;
      guide(NO_GUIDES);
      return;
    }
    gesture.current = null;
    commit(); guide(NO_GUIDES);
    if (current.moved) { lastTap.current = null; feedback(false); announce(); return; }
    if (event.type !== 'pointerup' || event.timeStamp - current.downAt > DOUBLE_TAP_MS) { lastTap.current = null; return; }
    const earlier = lastTap.current;
    if (earlier && event.timeStamp - earlier.at <= DOUBLE_TAP_MS && Math.hypot(point.x - earlier.point.x, point.y - earlier.point.y) <= DOUBLE_TAP_DISTANCE) {
      lastTap.current = null;
      const focus = stagePoint(point, current.rect);
      update((value, media) => toggleFrame(value, media, focus), {animate: true, announce: true});
    } else lastTap.current = {at: event.timeStamp, point};
  }, [announce, commit, feedback, guide, update]);

  useEffect(() => {
    const element = surfaceRef.current;
    if (!element || !enabled) return;
    const focusOf = (event: {clientX: number; clientY: number}): Point | undefined => {
      const rect = stageRef.current?.getBoundingClientRect();
      return rect?.width && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) ? stagePoint({x: event.clientX, y: event.clientY}, rect) : undefined;
    };
    const wheel = (event: WheelEvent) => {
      // The editor itself never scrolls here, and Ctrl + wheel would zoom the whole page.
      event.preventDefault();
      if (gesture.current) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight || 400 : 1;
      const delta = Math.max(-120, Math.min(120, (Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX) * unit));
      if (!delta) return;
      setTouched(true);
      // Shift + wheel tilts, about two degrees for a notch; otherwise the wheel zooms on the cursor.
      // A trackpad pinch arrives as Ctrl + wheel with delta = −100 · ln(scale).
      if (event.shiftKey && !event.ctrlKey) update(value => transformFrame(value, {rotate: delta * .02}), {turning: true, announce: true});
      else update(value => transformFrame(value, {scale: Math.exp(-delta * (event.ctrlKey ? .01 : .0015)), from: focusOf(event)}), {announce: true});
    };
    // Safari reports a trackpad pinch or twist only through its own gesture events.
    const steps = createGestureSteps();
    let twist = 0, turning = false;
    const gestureStart = (event: Event) => { event.preventDefault(); steps.begin(); twist = 0; turning = false; };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      const input = event as Event & {scale?: number; rotation?: number; clientX: number; clientY: number};
      if (typeof input.scale !== 'number' || !(input.scale > 0) || typeof input.rotation !== 'number') return;
      const {scale, rotate: turn} = steps.step(input.scale, input.rotation);
      // On a touch screen the same fingers are already tracked as pointers and their gesture events are
      // skipped. The step above was taken all the same: an event that arrives once the fingers have left
      // then carries what changed since the previous one, not the whole pinch a second time.
      if (gesture.current) return;
      let rotate = turn;
      if (!turning) { twist += rotate; rotate = 0; turning = Math.abs(twist) >= 6; }
      setTouched(true);
      update(value => transformFrame(value, {scale, rotate, from: focusOf(input)}), {turning, announce: true});
    };
    const gestureEnd = (event: Event) => event.preventDefault();
    element.addEventListener('wheel', wheel, {passive: false});
    element.addEventListener('gesturestart', gestureStart); element.addEventListener('gesturechange', gestureChange); element.addEventListener('gestureend', gestureEnd);
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('gesturestart', gestureStart); element.removeEventListener('gesturechange', gestureChange); element.removeEventListener('gestureend', gestureEnd);
    };
  }, [enabled, stageRef, surfaceRef, update]);

  const keyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    // Browser shortcuts such as Ctrl + “+” keep their meaning.
    if (event.target !== event.currentTarget || !live.current.enabled || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 20 : 5;
    const move = ({ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]} as Record<string, [number, number] | undefined>)[event.key];
    const scale = event.key === '+' || event.key === '=' ? 1.1 : event.key === '-' || event.key === '_' ? 1 / 1.1 : 0;
    if (!move && !scale) return;
    event.preventDefault(); setTouched(true);
    if (move) update(value => ({...value, offsetX: value.offsetX + move[0], offsetY: value.offsetY + move[1]}), {announce: true});
    else update(value => transformFrame(value, {scale}), {announce: true});
  }, [update]);

  const surfaceProps = useMemo(() => ({onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: pointerEnd, onPointerCancel: pointerEnd, onLostPointerCapture: pointerEnd}), [pointerDown, pointerMove, pointerEnd]);
  return {update, guides, active, touched, announced, surfaceProps, keyDown};
}
