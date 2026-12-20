'use client';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { LoaderCircle, Pause, Play } from 'lucide-react';
import { usePreferences } from '@/components/preferences-provider';
import { DEFAULT_ANIMATION_SECONDS, formatTimelineTime, moveTrimHandle, normalizeTrim, type TrimSelection } from '@/lib/stickers/timeline';
import type { AnimationPreview } from '@/lib/stickers/animation-preview';
import type { Playhead } from '@/lib/stickers/playhead';
import { usePlayheadTime } from './use-playhead';
import { capturePointer } from './pointer-capture';
import './animation-timeline.css';

type Props = {
 compact?:boolean;
 duration: number;
 selection: TrimSelection;
 /** Longest selection, in seconds. */
 limit?: number;
 thumbnails: string[];
 playhead: Playhead;
 playing: boolean;
 disabled?: boolean;
 loading?: boolean;
 onChange: (selection: TrimSelection, previewTime: number) => void;
 onSeek: (time: number) => void;
 onTogglePlay: () => void;
 onInteractionChange?: (active:boolean) => void;
};
export function AnimationTimeline({ compact=false, duration, selection, limit = DEFAULT_ANIMATION_SECONDS, thumbnails, playhead, playing, disabled = false, loading = false, onChange, onSeek, onTogglePlay, onInteractionChange }: Props) {
 const { t, locale } = usePreferences(), track = useRef<HTMLDivElement>(null);
 type Preview={selection?:TrimSelection;time:number};
 const drag = useRef<{ edge: 'start' | 'end'; pointer: number; x:number; time:number; width:number; selection:TrimSelection } | null>(null);
 const [live,setLive]=useState<Preview|null>(null),pending=useRef<Preview|null>(null),frame=useRef<number|null>(null),lastPreview=useRef(-Infinity),scrubbing=useRef(false);
 const callbacks=useRef({onChange,onSeek,onInteractionChange});callbacks.current={onChange,onSeek,onInteractionChange};
 const trim = live?.selection??normalizeTrim(duration, selection.start, selection.duration, limit), end = trim.start + trim.duration;
 useEffect(()=>()=>{if(frame.current!==null)cancelAnimationFrame(frame.current);drag.current=null;pending.current=null;callbacks.current.onInteractionChange?.(false);},[]);
 function queuePreview(value:Preview){
  pending.current=value;
  if(frame.current!==null)return;
  frame.current=requestAnimationFrame(now=>{
   frame.current=null;const next=pending.current;if(!next)return;
   setLive(next);
   // The handles follow the display refresh rate. Video decoding gets only
   // the latest preview, and the full edit/audio update waits for release.
   if(now-lastPreview.current>=80){lastPreview.current=now;callbacks.current.onSeek(next.time);}
  });
 }
 function finish(){
  if(drag.current||scrubbing.current)callbacks.current.onInteractionChange?.(false);
  const next=pending.current;pending.current=null;drag.current=null;scrubbing.current=false;
  if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null;}
  setLive(null);
  if(next?.selection)callbacks.current.onChange(next.selection,next.time);
  else if(next)callbacks.current.onSeek(next.time);
 }
 const fraction = (time: number) => duration ? Math.max(0, Math.min(100, time / duration * 100)) : 0;
 const selectedSeconds = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(trim.duration);
 function move(edge: 'start' | 'end', value: number) {
  const next = moveTrimHandle(duration, trim, edge, value, limit);
  onChange(next, edge === 'start' ? next.start : Math.max(next.start, next.start + next.duration - .01));
 }
 function timeAt(event: PointerEvent<HTMLElement>) {
  const rect = track.current!.getBoundingClientRect();
  return Math.max(0, Math.min(duration, (event.clientX - rect.left) / rect.width * duration));
 }
 function pointerDown(event: PointerEvent<HTMLButtonElement>, edge: 'start' | 'end') {
  event.preventDefault(); event.stopPropagation();
  event.currentTarget.focus({ preventScroll: true });
  const width=track.current?.getBoundingClientRect().width??0;if(!width)return;
  pending.current=null;lastPreview.current=-Infinity;
  drag.current = { edge, pointer: event.pointerId, x:event.clientX, time:edge==='start'?trim.start:end,width,selection:trim };
  callbacks.current.onInteractionChange?.(true);
  capturePointer(event.currentTarget, event.pointerId);
 }
 function pointerMove(event:PointerEvent<HTMLButtonElement>){
  const current=drag.current;if(!current||current.pointer!==event.pointerId)return;
  const next=moveTrimHandle(duration,current.selection,current.edge,current.time+(event.clientX-current.x)/current.width*duration,limit);
  if(next.start===current.selection.start&&next.duration===current.selection.duration)return;
  current.selection=next;
  queuePreview({selection:next,time:current.edge==='start'?next.start:Math.max(next.start,next.start+next.duration-.01)});
 }
 function keyDown(event: KeyboardEvent<HTMLButtonElement>, edge: 'start' | 'end') {
  const current = edge === 'start' ? trim.start : end, step = event.shiftKey ? 1 : .1;
  const values: Record<string, number> = { ArrowLeft: current - step, ArrowDown: current - step, ArrowRight: current + step, ArrowUp: current + step, PageDown: current - 1, PageUp: current + 1, Home: 0, End: duration };
  if (Object.hasOwn(values, event.key)) { event.preventDefault(); move(edge, values[event.key]); }
 }
 return <div className={`animation-timeline ${compact?'timeline-compact':''}`} aria-label={t('Découper l’animation')}>
  <div className="timeline-heading">
   <button className="timeline-play" type="button" disabled={disabled || !duration} aria-label={playing ? t('Mettre en pause') : t('Lire l’animation')} onClick={onTogglePlay}>{playing ? <Pause size={17} aria-hidden="true"/> : <Play size={17} aria-hidden="true"/>}</button>
   <TimelineClock playhead={playhead} live={live?.time} duration={duration}/>
   <span className="timeline-duration">{t('{duration} s sélectionnées', { duration: selectedSeconds })}</span>
  </div>
  <div className="timeline-filmstrip" ref={track} onPointerDown={event => { if (!disabled && duration) onSeek(timeAt(event)); }}>
   <div className="timeline-thumbnails" aria-hidden="true">{Array.from({ length: 8 }, (_, index) => <div key={index}>{thumbnails[index] ? <img src={thumbnails[index]} alt="" draggable={false}/> : null}</div>)}</div>
   <div className="timeline-dim timeline-dim-left" style={{ width: `${fraction(trim.start)}%` }}/><div className="timeline-dim timeline-dim-right" style={{ width: `${100 - fraction(end)}%` }}/>
   <div className="timeline-selection" style={{ left: `${fraction(trim.start)}%`, width: `${fraction(trim.duration)}%` }} aria-hidden="true"/>
   <TimelineNeedle playhead={playhead} live={live?.time} duration={duration}/>
   {(['start', 'end'] as const).map(edge => <button key={edge} type="button" className={`timeline-handle timeline-handle-${edge}`} role="slider" aria-label={edge === 'start' ? t('Début de la sélection') : t('Fin de la sélection')} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={edge === 'start' ? trim.start : end} aria-valuetext={t('{time} secondes', { time: (edge === 'start' ? trim.start : end).toFixed(2) })} disabled={disabled || !duration} style={{ left: `${fraction(edge === 'start' ? trim.start : end)}%` }} onKeyDown={event => keyDown(event, edge)} onPointerDown={event => pointerDown(event, edge)} onPointerMove={pointerMove} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}><span aria-hidden="true"/></button>)}
   {loading ? <div className="timeline-loading" role="status"><LoaderCircle size={18} className="spin" aria-hidden="true"/><span className="sr-only">{t('Préparation de la timeline…')}</span></div> : null}
  </div>
  <div className="timeline-scale" aria-hidden="true">{[0, .25, .5, .75, 1].map(fraction => <span key={fraction}>{formatTimelineTime(duration * fraction)}</span>)}</div>
  <TimelineScrubber playhead={playhead} live={live?.time} duration={duration} disabled={disabled || !duration} onPointerDown={()=>{scrubbing.current=true;lastPreview.current=-Infinity;callbacks.current.onInteractionChange?.(true);}} onFinish={finish} onChange={time=>{if(scrubbing.current)queuePreview({time});else onSeek(time);}}/>
  <div className="timeline-limits"><span>{t('Début')} <strong>{formatTimelineTime(trim.start)}</strong></span><span>{t('{seconds} s max.', { seconds: limit })}</span><span>{t('Fin')} <strong>{formatTimelineTime(end)}</strong></span></div>
 </div>;
}

/* Only these three read the playhead: a tick during playback re-renders them, not the timeline or the editor. */
type Tick = { playhead: Playhead; live?: number; duration: number };
const share = (time: number, duration: number) => duration ? Math.max(0, Math.min(100, time / duration * 100)) : 0;
function TimelineClock({ playhead, live, duration }: Tick) {
 const now = usePlayheadTime(playhead);
 return <output className="timeline-current">{formatTimelineTime(live ?? now)}<span> / {formatTimelineTime(duration)}</span></output>;
}
function TimelineNeedle({ playhead, live, duration }: Tick) {
 const now = usePlayheadTime(playhead);
 return <span className="timeline-playhead" style={{ left: `${share(live ?? now, duration)}%` }} aria-hidden="true"/>;
}
function TimelineScrubber({ playhead, live, duration, disabled, onPointerDown, onFinish, onChange }: Tick & { disabled: boolean; onPointerDown: () => void; onFinish: () => void; onChange: (time: number) => void }) {
 const { t } = usePreferences(), now = usePlayheadTime(playhead), time = live ?? now;
 return <label className="timeline-scrubber"><span className="sr-only">{t('Position de lecture')}</span><input type="range" min={0} max={duration || 1} step="0.01" value={Math.min(time, duration)} disabled={disabled} aria-valuetext={t('{time} secondes', { time: time.toFixed(2) })} onPointerDown={onPointerDown} onPointerUp={onFinish} onPointerCancel={onFinish} onLostPointerCapture={onFinish} onBlur={onFinish} onChange={event => onChange(Number(event.target.value))}/></label>;
}

/** The timeline needle follows playback at this pace (ms); the picture itself follows the display. */
const PLAYHEAD_INTERVAL = 40;

/** Drawn at its natural size; the stage variables place it like any other media (see `.stage-media`). */
export function GifAnimationCanvas({ preview, playing, active, start, length, seek, clock, onTimeUpdate, onError, onReady, label }: { clock?:()=>number|null; preview: AnimationPreview; playing: boolean; active: boolean; start: number; length: number; seek: { time: number; revision: number }; onTimeUpdate: (time: number) => void; onError: (error: unknown) => void; /** A picture is on the canvas: until then it is empty and has no size. */ onReady?: () => void; label: string }) {
 const canvas = useRef<HTMLCanvasElement>(null), lastTime = useRef(seek.time);
 const callbacks = useRef({ onTimeUpdate, onError, onReady });
 callbacks.current = { onTimeUpdate, onError, onReady };
 useEffect(() => { lastTime.current = seek.time; }, [seek]);
 useEffect(() => {
  let cancelled = false, handle = 0, shown = NaN, told = -Infinity;
  const initial = lastTime.current >= start && lastTime.current < start + length ? lastTime.current : start, began = performance.now(), live = playing && active;
  // Paced by the display, drawn only when the picture changes: a 25 fps source plays at 25 fps and a still moment costs nothing.
  async function render() {
   if (!canvas.current || !preview.drawAt || cancelled) return;
   const external = live ? clock?.() : null;
   const time = external ?? (live && length > 0 ? start + ((initial - start + (performance.now() - began) / 1000) % length) : seek.time);
   const index = preview.frameAt?.(time) ?? NaN;
   if (index !== shown) {
    try { await preview.drawAt(canvas.current, time); if (cancelled) return; if (Number.isNaN(shown)) callbacks.current.onReady?.(); shown = index; }
    catch (error) {
     if (cancelled) return;
     // A superseded request is simply retried on the next frame; a real failure stops playback instead of repeating itself.
     if (!(error instanceof DOMException && error.name === 'AbortError')) { callbacks.current.onError(error); return; }
    }
   }
   lastTime.current = time;
   const now = performance.now();
   if (!live || now - told >= PLAYHEAD_INTERVAL) { told = now; callbacks.current.onTimeUpdate(time); }
   if (live) handle = requestAnimationFrame(() => void render());
  }
  void render();
  return () => { cancelled = true; cancelAnimationFrame(handle); };
 }, [preview, playing, active, start, length, seek,clock]);
 return <canvas className="stage-media" ref={canvas} width={0} height={0} role="img" aria-label={label}/>;
}
