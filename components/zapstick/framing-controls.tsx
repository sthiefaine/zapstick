'use client';

import {useEffect, useMemo, useRef, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type PointerEvent} from 'react';
import {ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Maximize, Minimize, Move, RefreshCw, RotateCcw, RotateCw, RotateCwSquare, ZoomIn, ZoomOut} from 'lucide-react';
import {usePreferences} from '@/components/preferences-provider';
import {DEFAULT_FRAME, MAX_ZOOM, MIN_ZOOM, angleDelta, coverFrame, fitFrame, normalizeRotation, sliderToZoom, snapRotation, transformFrame, zoomToSlider, type Frame, type Guides} from '@/lib/stickers/framing';
import type {FrameUpdate} from './use-framing';
import './framing.css';

const SLIDER_STEPS = 1000, PIXELS_PER_DEGREE = 4, NUDGE = 4;
const HOLD_DELAY = 380, HOLD_INTERVAL = 70;
const upright = (degrees: number) => Math.round(degrees) + 0;

/** Zoom and angle as each language writes them: « 250 % », “250%”, « 12° ». */
function useFrameFormat() {
  const {locale} = usePreferences();
  return useMemo(() => {
    const percent = new Intl.NumberFormat(locale, {style: 'percent', maximumFractionDigits: 0});
    const narrow = new Intl.NumberFormat(locale, {style: 'unit', unit: 'degree', unitDisplay: 'narrow', maximumFractionDigits: 0});
    const long = new Intl.NumberFormat(locale, {style: 'unit', unit: 'degree', unitDisplay: 'long', maximumFractionDigits: 0});
    return {zoom: (zoom: number) => percent.format(Math.round(zoom * 100) / 100), angle: (degrees: number) => narrow.format(upright(degrees)), spokenAngle: (degrees: number) => long.format(upright(degrees))};
  }, [locale]);
}

type GuidesProps = {frame: Frame; guides: Guides; active: boolean; hint: boolean};
/** Drawn over the media while framing: thirds while something moves, magnet
 * lines when a centre or an edge holds, and the current zoom and angle. Purely
 * visual: the same values are exposed by the controls under the preview. */
export function FrameGuides({frame, guides, active, hint}: GuidesProps) {
  const {t} = usePreferences(), format = useFrameFormat();
  return <div className="frame-guides" aria-hidden="true" data-active={active ? '' : undefined} data-square={guides.angle ? '' : undefined}>
    <span className="frame-grid"/>
    {guides.x ? <span className={`frame-guide frame-guide-x frame-guide-${guides.x}`}/> : null}
    {guides.y ? <span className={`frame-guide frame-guide-y frame-guide-${guides.y}`}/> : null}
    {hint ? <p className="frame-hint"><Move size={13}/><span className="frame-hint-touch">{t('Glisse pour déplacer · pince pour zoomer et incliner')}</span><span className="frame-hint-mouse">{t('Glisse pour déplacer · molette pour zoomer')}</span></p> : <span className="frame-readout">{format.zoom(frame.zoom)} · {format.angle(frame.rotation)}</span>}
  </div>;
}

type HoldButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type'> & {onPress: () => void};
/** A button that repeats while it is held, for fine steps. One press, a key or
 * an assistive-technology click act once. */
function HoldButton({onPress, disabled, children, ...props}: HoldButtonProps) {
  const press = useRef(onPress), timers = useRef<{delay?: ReturnType<typeof setTimeout>; repeat?: ReturnType<typeof setInterval>}>({}), pressed = useRef(false);
  const stop = () => { clearTimeout(timers.current.delay); clearInterval(timers.current.repeat); timers.current = {}; };
  useEffect(() => { press.current = onPress; });
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  useEffect(() => stop, []);
  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    stop(); pressed.current = true; press.current();
    timers.current.delay = setTimeout(() => { timers.current.repeat = setInterval(() => press.current(), HOLD_INTERVAL); }, HOLD_DELAY);
  }
  return <button type="button" {...props} disabled={disabled}
    onPointerDown={pointerDown} onPointerUp={stop} onPointerCancel={() => { stop(); pressed.current = false; }} onPointerLeave={() => { stop(); pressed.current = false; }} onBlur={stop}
    onContextMenu={event => event.preventDefault()}
    onClick={() => { if (pressed.current) pressed.current = false; else press.current(); }}>{children}</button>;
}

type DialProps = {value: number; label: string; valueText: string; disabled: boolean; onTurn: (degrees: number) => void; onStep: (degrees: number) => void};
/** An endless ruler: dragging it turns the media, four pixels for a degree. It
 * pulls like the lower rim of a wheel, so dragging left turns clockwise. */
function RotationDial({value, label, valueText, disabled, onTurn, onStep}: DialProps) {
  const drag = useRef<{pointer: number; x: number; raw: number; held: boolean} | null>(null);
  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault(); event.currentTarget.focus({preventScroll: true});
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The drag still works over the dial. */ }
    drag.current = {pointer: event.pointerId, x: event.clientX, raw: value, held: false};
  }
  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId || disabled) return;
    current.raw -= (event.clientX - current.x) / PIXELS_PER_DEGREE; current.x = event.clientX;
    // Quarter turns hold the ruler for a moment; half degrees keep the motion smooth.
    const snap = snapRotation(current.raw, current.held ? 3 : 2);
    current.held = snap.snapped;
    onTurn(snap.snapped ? snap.rotation : Math.round(current.raw * 2) / 2);
  }
  function pointerEnd(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 15 : 1;
    const turn = ({ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: 15, PageDown: -15} as Record<string, number | undefined>)[event.key];
    if (turn === undefined) return;
    event.preventDefault(); onStep(turn);
  }
  // Marks every 45°, drawn twice around the current angle so the ruler never ends.
  const marks = [];
  for (let mark = -360; mark <= 360; mark += 45) {
    const distance = mark - value;
    if (Math.abs(distance) <= 120) marks.push(<span key={mark} className={`frame-dial-mark ${normalizeRotation(mark) === 0 ? 'frame-dial-zero' : ''}`} style={{left: `calc(50% + ${distance * PIXELS_PER_DEGREE}px)`}}>{Math.abs(normalizeRotation(mark))}</span>);
  }
  return <button type="button" className="frame-dial" role="slider" aria-label={label} aria-orientation="horizontal" aria-valuemin={-180} aria-valuemax={180} aria-valuenow={value} aria-valuetext={valueText} disabled={disabled}
    style={{'--frame-dial-shift': `${-value * PIXELS_PER_DEGREE}px`} as CSSProperties}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd} onKeyDown={keyDown}>
    <span className="frame-dial-ticks" aria-hidden="true"/>
    <span className="frame-dial-marks" aria-hidden="true">{marks}</span>
    <span className="frame-dial-needle" aria-hidden="true"/>
  </button>;
}

type Props = {frame: Frame; update: FrameUpdate; announced: Frame | null; disabled?: boolean};

/** Settings of the framing tool. Everything a gesture does on the preview is
 * also available here with single taps: zoom, tilt, presets and nudges. */
export function FramingControls({frame, update, announced, disabled = false}: Props) {
  const {t} = usePreferences(), format = useFrameFormat();
  const zoomText = format.zoom(frame.zoom);
  const describe = (value: Frame) => `${t('Zoom')} ${format.zoom(value.zoom)} · ${t('Inclinaison')} ${format.spokenAngle(value.rotation)}`;

  // Sliders and buttons act around the sticker centre: what is in the middle stays there.
  const zoomTo = (zoom: number) => update(value => transformFrame(value, {scale: zoom / value.zoom}));
  const zoomBy = (factor: number) => update(value => transformFrame(value, {scale: factor}), {announce: true});
  const turnTo = (degrees: number) => update(value => transformFrame(value, {rotate: angleDelta(value.rotation, degrees)}), {turning: true});
  // Keys count from the whole degree, and from the latest angle when they repeat faster than the screen.
  const turnBy = (degrees: number) => update(value => transformFrame(value, {rotate: upright(value.rotation) + degrees - value.rotation}), {turning: true});
  // From 12,4° a step reaches 13° or 12°, never 13,4°.
  const tilt = (direction: 1 | -1) => update(value => transformFrame(value, {rotate: (direction > 0 ? Math.floor(value.rotation + 1e-6) + 1 : Math.ceil(value.rotation - 1e-6) - 1) - value.rotation}), {turning: true, announce: true});
  const nudge = (x: number, y: number) => update(value => ({...value, offsetX: value.offsetX + x, offsetY: value.offsetY + y}), {announce: true});
  function zoomKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Proportional steps, so a key always leaves the 100 % notch.
    const factor = ({ArrowRight: 1.05, ArrowUp: 1.05, ArrowLeft: 1 / 1.05, ArrowDown: 1 / 1.05, PageUp: 1.5, PageDown: 1 / 1.5} as Record<string, number | undefined>)[event.key];
    const limit = ({Home: MIN_ZOOM, End: MAX_ZOOM} as Record<string, number | undefined>)[event.key];
    if (factor === undefined && limit === undefined) return;
    event.preventDefault();
    if (limit === undefined) update(value => transformFrame(value, {scale: factor}));
    else zoomTo(limit);
  }

  return <div className="frame-controls">
    <div className="frame-row">
      <HoldButton className="frame-step" aria-label={t('Zoom arrière')} aria-disabled={frame.zoom <= MIN_ZOOM} disabled={disabled} onPress={() => zoomBy(1 / 1.1)}><ZoomOut size={19} aria-hidden="true"/></HoldButton>
      <input className="frame-zoom" type="range" min={0} max={SLIDER_STEPS} step={1} value={Math.round(zoomToSlider(frame.zoom) * SLIDER_STEPS)} aria-label={t('Zoom')} aria-valuetext={zoomText} disabled={disabled} onChange={event => zoomTo(sliderToZoom(Number(event.target.value) / SLIDER_STEPS))} onKeyDown={zoomKeys}/>
      <HoldButton className="frame-step" aria-label={t('Zoom avant')} aria-disabled={frame.zoom >= MAX_ZOOM} disabled={disabled} onPress={() => zoomBy(1.1)}><ZoomIn size={19} aria-hidden="true"/></HoldButton>
      <output className="frame-value">{zoomText}</output>
    </div>
    <div className="frame-row">
      <HoldButton className="frame-step" aria-label={t('Incliner vers la gauche')} disabled={disabled} onPress={() => tilt(-1)}><RotateCcw size={18} aria-hidden="true"/></HoldButton>
      <RotationDial value={frame.rotation} label={t('Inclinaison')} valueText={format.spokenAngle(frame.rotation)} disabled={disabled} onTurn={turnTo} onStep={turnBy}/>
      <HoldButton className="frame-step" aria-label={t('Incliner vers la droite')} disabled={disabled} onPress={() => tilt(1)}><RotateCw size={18} aria-hidden="true"/></HoldButton>
      <output className="frame-value">{format.angle(frame.rotation)}</output>
    </div>
    <div className="frame-presets">
      <button type="button" className="frame-preset" disabled={disabled} onClick={() => update((value, media) => fitFrame(value, media), {animate: true, announce: true})}><Minimize size={18} aria-hidden="true"/><span>{t('Ajuster')}</span></button>
      <button type="button" className="frame-preset" disabled={disabled} onClick={() => update((value, media) => coverFrame(value, media), {animate: true, announce: true})}><Maximize size={18} aria-hidden="true"/><span>{t('Remplir')}</span></button>
      <button type="button" className="frame-preset" disabled={disabled} aria-label={t('Tourner d’un quart de tour')} onClick={() => update(value => transformFrame(value, {rotate: 90}), {animate: true, turning: true, announce: true})}><RotateCwSquare size={18} aria-hidden="true"/><span>{t('Tourner')}</span></button>
      <button type="button" className="frame-preset" disabled={disabled} aria-label={t('Réinitialiser le cadrage')} onClick={() => update(() => DEFAULT_FRAME, {animate: true, announce: true})}><RefreshCw size={18} aria-hidden="true"/><span>{t('Réinitialiser')}</span></button>
    </div>
    <div className="frame-nudges" role="group" aria-label={t('Déplacer pas à pas')}>
      <HoldButton className="frame-step" aria-label={t('Vers la gauche')} disabled={disabled} onPress={() => nudge(-NUDGE, 0)}><ArrowLeft size={18} aria-hidden="true"/></HoldButton>
      <HoldButton className="frame-step" aria-label={t('Vers le haut')} disabled={disabled} onPress={() => nudge(0, -NUDGE)}><ArrowUp size={18} aria-hidden="true"/></HoldButton>
      <HoldButton className="frame-step" aria-label={t('Vers le bas')} disabled={disabled} onPress={() => nudge(0, NUDGE)}><ArrowDown size={18} aria-hidden="true"/></HoldButton>
      <HoldButton className="frame-step" aria-label={t('Vers la droite')} disabled={disabled} onPress={() => nudge(NUDGE, 0)}><ArrowRight size={18} aria-hidden="true"/></HoldButton>
    </div>
    <p className="sr-only" role="status">{announced ? describe(announced) : ''}</p>
  </div>;
}
