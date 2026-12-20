'use client';
import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { ClipboardPaste, ArrowRight, Check, Download, LoaderCircle, Plus, Type, Palette, Crop, RotateCcw, Play, Pause, X, FolderPlus, Smile, AudioLines, Maximize2, Minimize2, MessageCircle } from 'lucide-react';
import { defaults, loadImage, type EditOptions } from '@/lib/stickers/convert';
import type { Sticker, Pack } from '@/lib/stickers/types';
import { resolveImport, downloadRemote, type RemoteMedia } from '@/lib/stickers/import';
import { MAX_SAVED_AUDIO_BYTES, download } from '@/lib/stickers/store';
import {createClipboardReadSession} from '@/lib/stickers/clipboard';
import {inferMediaKind} from '@/lib/stickers/media-kind';
import { useMediaUrl } from './media';
import { usePreferences } from '@/components/preferences-provider';
import { AnimationTimeline, GifAnimationCanvas } from './animation-timeline';
import { ANIMATION_LIMITS, DEFAULT_ANIMATION_SECONDS, MAX_ANIMATION_SECONDS, animationLimit, limitFor, limitsFor, normalizeTrim, type AnimationLimit, type TrimSelection } from '@/lib/stickers/timeline';
import { MAX_SEEK_LEAD, followClock } from '@/lib/stickers/video-sync';
import { createPlayhead } from '@/lib/stickers/playhead';
import type { AnimationPreview } from '@/lib/stickers/animation-preview';
import {TextStyleControls} from './text-style-controls';
import {OverlayStage} from './overlay-stage';
import {BackgroundRemovalControl} from './background-removal-control';
import {ColorWheel} from './color-wheel';
import {StickerPreview} from './sticker-preview';
import {MediaImportCard} from './media-import-card';
import {HomeMemes} from './home-memes';
import {IntroVideo} from './intro-video';
import {AnimatedDownloads} from './animated-downloads';
import {SoundControls} from './sound-controls';
import {SoundDownload} from './sound-download';
import {SlackDownload} from './slack-download';
import {WhatsAppTransfer} from './whatsapp-transfer';
import {useSoundEditor} from './use-sound-editor';
import {useSoundTransport} from './use-sound-transport';
import {resolveAudioRecipes,planTrackAudioWindow,audioSourceDuration,type AudioLayer} from '@/lib/stickers/audio';
import type {EmojiOverlay,TextStyle,OverlaySelection} from '@/lib/stickers/overlays';
import {useConfirmAction} from './confirm-action';
import {useFraming} from './use-framing';
import {FramingControls,FrameGuides} from './framing-controls';
import type {Frame} from '@/lib/stickers/framing';
import './studio-controls.css';
import './studio-workspace.css';
import './studio-hints.css';
import {ownMessage} from '@/lib/stickers/errors';
import {StageState} from './stage-state';
import {playRejection,revealFirstFrame} from './first-frame';
const EMPTY_SOUND_LAYERS:readonly AudioLayer[]=[];
const message = (e: unknown) => ownMessage(e, 'Impossible de charger ce média.');
const accepted = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime';
type Props = {
    draft: Sticker | null;
    active: boolean;
    packs: Pack[];
    stickers: Sticker[];
    onDraft: (s: Sticker | null) => void;
    onSave: (s: Sticker) => void;
    /** The app's single notice: a confirmation, or a failure when `tone` says so. */
    onNotice: (s: string, tone?: 'error') => void;
    onCollection: () => void;
    onHelp: () => void;
    onWorking: (value: boolean) => void;
    onEnsureSaved?: () => Promise<void>;
};
type BackgroundOriginal={blob:Blob;mime:string;kind:Sticker['kind'];isSticker:boolean;start:number;duration:number;animated:boolean;audioOrigin:number};
type Tool = 'crop' | 'text' | 'emoji' | 'background' | 'animation' | 'sound' | 'organize' | null;
export function Studio({ draft, active, packs, stickers, onDraft, onSave, onNotice, onCollection, onHelp, onWorking, onEnsureSaved }: Props) {
    const { t,reduceMotion } = usePreferences(),confirm=useConfirmAction();
    const [link, setLink] = useState(''), [remote, setRemote] = useState<RemoteMedia[]>([]), [remoteSource, setRemoteSource] = useState('');
    const [o, setOptions] = useState<EditOptions>({ ...defaults }), [tool, setTool] = useState<Tool>(null), [name, setName] = useState(''), [packId, setPackId] = useState('');
    const [loading, setLoading] = useState(''), [error, setErrorState] = useState(''), [progress, setProgress] = useState(-1), [duration, setDuration] = useState(0), [playing, setPlaying] = useState(!reduceMotion), [result, setResult] = useState<Sticker | null>(null), [dragging, setDragging] = useState(false), [staticFrame, setStaticFrame] = useState('');
    const [animationPreview, setAnimationPreview] = useState<AnimationPreview | null>(null), [timelineLoading, setTimelineLoading] = useState(false), [playhead] = useState(() => createPlayhead()), [seekRequest, setSeekRequest] = useState({ time: 0, revision: 0 });
    const [overlaySelection,setOverlaySelection]=useState<OverlaySelection>(null),[backgroundBusy,setBackgroundBusy]=useState(false),[gifBusy,setGifBusy]=useState(false),[soundExportBusy,setSoundExportBusy]=useState(false),[backgroundOriginal,setBackgroundOriginal]=useState<BackgroundOriginal|null>(null);
    const [clipboardWaiting,setClipboardWaiting]=useState(false),[clipboardSession]=useState(createClipboardReadSession);
    const [audioOrigin,setAudioOrigin]=useState(0),[previewExpanded,setPreviewExpanded]=useState(false),[keyboardOpen,setKeyboardOpen]=useState(false);
    const [media,setMedia]=useState<{key:string;stage:'ready'|'tap'|'failed';reason?:string}|null>(null),[mediaAttempt,setMediaAttempt]=useState(0),[playRefused,setPlayRefused]=useState(''),[timelineIssue,setTimelineIssue]=useState(''),[timelineAttempt,setTimelineAttempt]=useState(0);
    const inspector=useRef<HTMLDivElement>(null);
    const clipboardAbort=useRef<AbortController|null>(null);
    const file = useRef<HTMLInputElement>(null), video = useRef<HTMLVideoElement>(null), alive = useRef(true), generation = useRef(0), importOperation=useRef(false);
    const stage = useRef<HTMLDivElement>(null), stageArea = useRef<HTMLDivElement>(null);
    const src = useMediaUrl(draft?.blob, draft?.src);
    const pendingVideoSeek=useRef<number|null>(null),seekLead=useRef(0),[timelineEditing,setTimelineEditing]=useState(false);
    useEffect(()=>{pendingVideoSeek.current=null;},[src]);
    // The media on the stage, by identity: nothing is known about a new source (or a new attempt) until its element says so.
    const mediaKey=draft&&src?`${src}#${mediaAttempt}`:'',mediaStage=media?.key===mediaKey?media.stage:'loading',editing=!!draft&&!result;
    const mediaShown=()=>setMedia(current=>current?.key===mediaKey&&current.stage==='ready'?current:{key:mediaKey,stage:'ready'});
    // 2: HAVE_CURRENT_DATA. An event alone proves nothing on a phone: a seek can complete with no frame decoded.
    const frameShown=(v:HTMLVideoElement)=>{if(v.readyState>=2)mediaShown();};
    function mediaFailed(reason:string){setMedia({key:mediaKey,stage:'failed',reason});setPlaying(false);onNotice('');}
    // The editor has a fixed height and no room for a banner: there a failure goes to the app's single notice.
    // Before and after it, the page scrolls and the message stays beside the form it concerns.
    // A media that cannot be shown already says so in the preview: what fails behind it (its sound, its thumbnails) adds nothing.
    function setError(text:string){if(!text||!editing)setErrorState(text);else if(mediaStage!=='failed')onNotice(text,'error');}
    const canAnimate = !!draft && (draft.mime === 'image/gif' || draft.mime.startsWith('video/') || draft.mime==='image/webp'&&draft.kind==='animated');
    const isStillSource=!canAnimate||animationPreview?.still===true||animationPreview?.frameCount===1;
    const soundStart=isStillSource?0:audioOrigin+o.start,previewStart=isStillSource?0:o.start;
    const limit=animationLimit(o.limit);
    const soundWindow=isStillSource?limit:o.duration;
    const sound=useSoundEditor(draft,active,()=>setPlaying(false),setError,soundStart,soundWindow,limit);
    const soundRecipes=useMemo(()=>resolveAudioRecipes(sound.tracks,sound.recipes,soundStart,soundWindow),[sound.recipes,sound.tracks,soundStart,soundWindow]);
    const soundLayers=useMemo<AudioLayer[]>(()=>sound.tracks.flatMap((track,index)=>track?[{track,recipe:soundRecipes[index]}]:[]),[sound.tracks,soundRecipes]);
    const outputDuration=!isStillSource?o.duration:soundLayers.length?Math.max(.1,...soundLayers.map(({track,recipe})=>{const window=planTrackAudioWindow(track,recipe,limit);return(window.targetStart+window.count)/track.buffer.sampleRate;})):o.duration;
    const isAnimated = o.animated, kind = isAnimated ? 'animated' : 'static';
    const soundTransport=useSoundTransport({layers:isAnimated?soundLayers:EMPTY_SOUND_LAYERS,length:outputDuration,start:previewStart,playing:playing&&!result&&sound.excerptsReady,active,seek:seekRequest,onError:setError});
    const previousSoundTracks=useRef(sound.tracks),classifiedStillDraft=useRef<string|null>(null);
    useEffect(()=>{
        const previous=previousSoundTracks.current;previousSoundTracks.current=sound.tracks;
        if(sound.tracks.some((track,index)=>track&&track!==previous[index])){setOptions(current=>({...current,animated:true,...(isStillSource?{start:0}:{})}));setPackId('');}
        else if(isStillSource&&previous.some(Boolean)&&!sound.tracks.some(Boolean)){setOptions(current=>({...current,animated:false,start:0}));setPackId('');}
    },[sound.tracks,isStillSource]);
    const matchingPacks = packs.filter(p => p.kind === kind);
    useEffect(() => { if(!active)cancelClipboard(); }, [active]);
    useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++;clipboardAbort.current?.abort();clipboardAbort.current=null; }; }, []);
    useEffect(() => { cancelClipboard();generation.current++;setOptions({ ...defaults,duration:draft?.sound?.duration??defaults.duration,limit:limitFor(draft?.sound?.duration), animated: draft?.kind === 'animated' }); setName(draft?.name ?? ''); setPackId(''); setTool(draft?'crop':null);setPreviewExpanded(false); setResult(null); setError(''); setDuration(0); setPlaying(!reduceMotion&&!draft?.sound); setOverlaySelection(null); setBackgroundOriginal(null);setAudioOrigin(0); playhead.set(0); setSeekRequest({ time: 0, revision: 0 }); }, [draft?.id]);
    useEffect(() => {
        const controller = new AbortController(); let preview: AnimationPreview | undefined;
        setAnimationPreview(null); setTimelineLoading(false); setTimelineIssue('');
        if (!canAnimate || !draft?.blob) return;
        setTimelineLoading(true);
        import('@/lib/stickers/animation-preview').then(({ createAnimationPreview }) => createAnimationPreview(draft.blob!, controller.signal)).then(value => {
            preview = value;
            if (controller.signal.aborted) { value.dispose(); return; }
            setAnimationPreview(value); setDuration(value.duration);
            if(value.still||value.frameCount===1){const first=classifiedStillDraft.current!==draft.id;classifiedStillDraft.current=draft.id;setOptions(current=>({...current,start:0,...(first?{duration:draft.sound?.duration??defaults.duration,animated:!!draft.sound||!!draft.soundLayers?.length}:{})}));if(first)setPlaying(false);}
            else{
                // A sticker saved in the long format opens whole, not cut back to six seconds.
                const saved=draft.mime==='image/webp'&&value.duration<=MAX_ANIMATION_SECONDS+.1?limitFor(value.duration):DEFAULT_ANIMATION_SECONDS,long=saved>DEFAULT_ANIMATION_SECONDS;
                setOptions(current => current.animated ? ({ ...current, ...(long?{limit:saved}:{}), ...normalizeTrim(value.duration, current.start, long?value.duration:current.duration, long?saved:animationLimit(current.limit)) }) : ({...current,start:Math.min(Math.max(0,current.start),Math.max(0,value.duration-.001))}));
            }
        // Without its frames the timeline only loses its thumbnails: said in the Animation tool, with a way to try again, not in an alert.
        }).catch(reason => { if (!controller.signal.aborted) setTimelineIssue(message(reason)); }).finally(() => { if (!controller.signal.aborted) setTimelineLoading(false); });
        return () => { controller.abort(); preview?.dispose(); };
    }, [draft?.id, draft?.blob, canAnimate, timelineAttempt]);
    useEffect(()=>{if(reduceMotion)setPlaying(false);},[reduceMotion]);
    useEffect(()=>{
        if(!active||!draft||result)return;
        const viewport=window.visualViewport;let fitted=0;
        // An iPhone pans the page to bring a focused field above the keyboard, before the editor has shrunk to the room that is left.
        // Once the editor fits, that offset only hides its top: the page is put back and the field is shown by scrolling its own panel.
        // A page the person has zoomed is theirs to pan.
        const settle=()=>{if(!viewport||viewport.scale>1.01||(viewport.offsetTop<1&&window.scrollY<1))return;window.scrollTo({top:0,left:0,behavior:'instant'});const field=document.activeElement;if(field instanceof HTMLElement&&inspector.current?.contains(field))field.scrollIntoView({block:'nearest'});};
        const resize=()=>{const height=viewport?.height??window.innerHeight;fitted=height;document.documentElement.style.setProperty('--studio-viewport-height',`${height}px`);setKeyboardOpen(height<560||height<window.innerHeight*.75);settle();};
        const panned=()=>{if(viewport&&Math.abs(viewport.height-fitted)<1)settle();};
        resize();viewport?.addEventListener('resize',resize);viewport?.addEventListener('scroll',panned);window.addEventListener('resize',resize);
        return()=>{viewport?.removeEventListener('resize',resize);viewport?.removeEventListener('scroll',panned);window.removeEventListener('resize',resize);document.documentElement.style.removeProperty('--studio-viewport-height');};
    },[active,!!draft,!!result]);
    useEffect(()=>{
        if(!soundLayers.length||!playing||!isAnimated||!active||result)return;
        let frame=0,last=0,seeking:number|null=null;
        // The sound is the clock. The video follows it by adjusting its speed, and seeks only for a real jump: see `followClock`.
        const sync=(now:number)=>{
            const time=soundTransport.clock();
            if(time!==null){
                const v=video.current;
                if(v&&!v.seeking){
                    if(seeking!==null){seekLead.current=Math.min(MAX_SEEK_LEAD,Math.max(0,(now-seeking)/1000));seeking=null;}
                    const step=followClock(v.currentTime,time,{start:previewStart,length:outputDuration,lead:seekLead.current});
                    if(step.seek!==null){seeking=now;v.currentTime=step.seek;}
                    if(v.playbackRate!==step.rate)v.playbackRate=step.rate;
                }
                if(now-last>60){playhead.set(time);last=now;}
            }
            frame=requestAnimationFrame(sync);
        };
        frame=requestAnimationFrame(sync);
        return()=>{cancelAnimationFrame(frame);const v=video.current;if(v&&v.playbackRate!==1)v.playbackRate=1;};
    },[soundLayers,playing,isAnimated,active,result,soundTransport.clock,previewStart,outputDuration,playhead]);
    useEffect(() => { const v = video.current; if (!v)
        return; if (active && playing && isAnimated && !result)
        // Refused without a gesture (Low Power Mode on an iPhone): the preview stops pretending to play and offers the tap.
        v.play().catch(reason => { const why = playRejection(reason); if (video.current !== v || why === 'interrupted') return; setPlaying(false); if (why === 'refused') setPlayRefused(mediaKey); revealFirstFrame(v, o.start); });
    else {
        v.pause(); revealFirstFrame(v, o.start); } }, [active, playing, isAnimated, result, mediaKey, o.start]);
    useEffect(() => {
        if (!editing || mediaStage !== 'loading') return;
        const key = mediaKey;
        // A paused video that has its metadata and still no picture is waiting for playback: a tap starts it, a spinner would turn for ever.
        const waiting = () => { const v = video.current; return !!v && v.paused && v.readyState === 1; };
        const tap = setInterval(() => { if (waiting()) setMedia(current => current?.key === key ? current : { key, stage: 'tap' }); }, 1800);
        const stalled = setTimeout(() => setMedia(current => current?.key === key ? current : waiting() ? { key, stage: 'tap' } : { key, stage: 'failed', reason: 'Ce média met trop de temps à s’afficher.' }), 10000);
        return () => { clearInterval(tap); clearTimeout(stalled); };
    }, [editing, mediaStage, mediaKey]);
    useEffect(() => { let cancelled = false; setStaticFrame(''); if (canAnimate && draft?.mime.startsWith('image/') && !animationPreview && (!o.animated||!playing) && src) {
        loadImage(src).then(image => { if (cancelled)
            return; const canvas = document.createElement('canvas'), ratio = Math.min(512 / image.naturalWidth, 512 / image.naturalHeight, 1); canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio)); canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height); setStaticFrame(canvas.toDataURL('image/png')); }).catch(() => { /* The stage keeps the source itself, and says so if that cannot be read either. */ });
    } return () => { cancelled = true; }; }, [draft?.mime, src, o.animated,playing,animationPreview,canAnimate]);
    function flushPreviewSeek(){
        const target=video.current,time=pendingVideoSeek.current;
        if(!target||target.seeking||time===null)return;
        pendingVideoSeek.current=null;
        if(Math.abs(target.currentTime-time)>.001)target.currentTime=time;
    }
    function seekPreview(time: number) {
        const value = Math.max(0, Math.min(Math.max(0, duration - .001), time));
        setPlaying(false); playhead.set(value); setSeekRequest(current => ({ time: value, revision: current.revision + 1 }));
        // Never interrupt an in-flight video seek with every pointer event.
        // Its completion will pick up the latest requested frame.
        pendingVideoSeek.current=value;flushPreviewSeek();
    }
    /** Six seconds unless asked otherwise. A longer format stretches the selection as far as the source allows; a shorter one keeps its beginning. */
    function chooseLimit(seconds: AnimationLimit) {
        if (seconds === limit) return;
        setOptions(current => ({ ...current, limit: seconds, ...(!isStillSource && duration ? normalizeTrim(duration, current.start, seconds > animationLimit(current.limit) ? seconds : current.duration, seconds) : {}) }));
    }
    function changeSelection(selection: TrimSelection, time: number) { setOptions(current => current.start===selection.start&&current.duration===selection.duration?current:({ ...current, ...selection })); seekPreview(time); }
    async function togglePlayback() {
        pendingVideoSeek.current=null;
        if(!isAnimated&&soundLayers.length){setOptions(current=>({...current,animated:true}));setPackId('');}
        if (playing&&isAnimated) {
            const time = soundTransport.clock() ?? video.current?.currentTime ?? playhead.get();
            setSeekRequest(current => ({ time, revision: current.revision + 1 })); setPlaying(false);
        } else {
            // Started inside the tap itself: after the wait below, Safari no longer counts it as the person's gesture.
            const tapped=video.current;if(tapped)tapped.play().catch(()=>{});
            if(soundLayers.length&&!await soundTransport.unlock()){tapped?.pause();return;}
            const now = playhead.get(), time = now >= previewStart && now < previewStart + outputDuration ? now : previewStart;
            if (video.current) video.current.currentTime = time;
            setSeekRequest(current => ({ time, revision: current.revision + 1 })); setPlaying(true);
        }
    }
    function update<K extends keyof EditOptions>(key: K, value: EditOptions[K]) { setOptions(p => ({ ...p, [key]: value })); }
    function setSource(sticker: Sticker) { generation.current++; setLoading(''); setRemote([]); onDraft(sticker); }
    async function chooseFile(f?: File) {
        if (!f)
            return;
        setError('');
        if (f.size > 20 * 1024 * 1024) {
            setError(t("Choisis un fichier de moins de 20 Mo."));
            return;
        }
        if (!accepted.split(',').includes(f.type)) {
            setError(t("Formats acceptés : JPG, PNG, WebP, GIF et vidéo MP4 / WebM."));
            return;
        }
        const request=++generation.current,kind=await inferMediaKind(f);
        if(request!==generation.current||!alive.current)return;
        setSource({ id: crypto.randomUUID(), name: f.name.replace(/\.[^.]+$/, '').slice(0, 120), packId: '', kind, mime: f.type, blob: f, favorite: false, createdAt: Date.now(), isSticker: false });
    }
    async function loadRemote(item: RemoteMedia, source: string, request: number) {
        setLoading(t("Téléchargement…"));
        const blob = await downloadRemote(item.url),kind=await inferMediaKind(blob);
        if (request !== generation.current || !alive.current)
            return;
        setSource({ id: crypto.randomUUID(), name: item.name, packId: '', kind, mime: blob.type, blob, favorite: false, createdAt: Date.now(), isSticker: false, sourceUrl: source });
    }
    async function resolveLink(value:string) {
        const request=++generation.current;
        setError('');setRemote([]);setLoading(t('Recherche du média…'));
        try {
            // resolveImport validates the complete URL and supported host before
            // any request is made. Always use this argument, not the link state.
            const data=await resolveImport(value.trim());
            if(request!==generation.current||!alive.current)return;
            setRemoteSource(data.source);
            if(data.media.length===1)await loadRemote(data.media[0],data.source,request);
            else setRemote(data.media);
        } catch(e) {
            if(request===generation.current&&alive.current)setError(message(e));
        } finally {
            if(request===generation.current&&alive.current)setLoading('');
        }
    }
    async function importLink(value=link) {
        if(!value.trim()||importOperation.current||progress>=0)return;
        importOperation.current=true;
        try{await resolveLink(value);}finally{importOperation.current=false;}
    }
    function cancelClipboard(){
        const controller=clipboardAbort.current;
        if(!controller)return;
        clipboardAbort.current=null;controller.abort();generation.current++;
        importOperation.current=false;setClipboardWaiting(false);setLoading('');
    }
    async function pasteAndImport() {
        if(importOperation.current||progress>=0)return;
        importOperation.current=true;
        const controller=new AbortController();clipboardAbort.current=controller;
        const request=generation.current;
        setError('');setClipboardWaiting(true);setLoading('En attente de ton autorisation…');
        try {
            const reading=clipboardSession.read({
                secure:window.isSecureContext,
                readText:typeof navigator.clipboard?.readText==='function'?()=>navigator.clipboard.readText():undefined,
                signal:controller.signal,
            });
            if(!reading)return;
            const value=await reading;
            if(controller.signal.aborted||!alive.current||request!==generation.current)return;
            setClipboardWaiting(false);
            setLink(value);
            await resolveLink(value);
        }catch(e){
            if(!controller.signal.aborted&&alive.current&&request===generation.current){setError(message(e));requestAnimationFrame(()=>{if(alive.current&&request===generation.current)document.getElementById('source-link')?.focus();});}
        }finally{
            if(clipboardAbort.current===controller){clipboardAbort.current=null;importOperation.current=false;if(alive.current){setClipboardWaiting(false);if(request===generation.current)setLoading('');}}
        }
    }
    async function selectRemote(item: RemoteMedia) { const request = ++generation.current; setError(''); try {
        await loadRemote(item, remoteSource, request);
    }
    catch (e) {
        if (alive.current)
            setError(message(e));
    }
    finally {
        if (alive.current)
            setLoading('');
    } }
    async function save() {
        if (!draft?.blob || progress >= 0 || !sound.excerptsReady || sound.pending || timelineEditing)
            return;
        setError('');onNotice('');
        setPlaying(false);soundTransport.stop();
        setProgress(0);
        onWorking(true);
        try {
            if (packId && stickers.filter(s => s.packId === packId).length >= 30)
                throw new Error(t("Ce pack est plein. Choisis un autre pack."));
            const { convert } = await import('@/lib/stickers/convert');
            const converted = await convert(draft.blob, { ...o, animated:isAnimated,holdStill:isStillSource&&isAnimated,duration:outputDuration }, n => { if (alive.current)
                setProgress(n); });
            if (!alive.current)
                return;
            let savedSound:Sticker['sound'],savedLayers:Sticker['soundLayers'];
            if(converted.animated&&soundLayers.length){
                const {createAnimationPreview}=await import('@/lib/stickers/animation-preview');
                const preview=await createAnimationPreview(converted.blob,new AbortController().signal,{thumbnails:false});
                try{const {renderAudio,renderAudioMix,encodeWav}=await import('@/lib/stickers/audio');const buffer=renderAudioMix(soundLayers,preview.duration);savedSound={blob:encodeWav(buffer),duration:buffer.duration,name:soundLayers.map(layer=>layer.track.name).join(' + ').slice(0,120)};savedLayers=soundLayers.map(layer=>{const start=Math.max(0,layer.recipe.start),source=layer.track.buffer,room=(MAX_SAVED_AUDIO_BYTES-44)/(source.sampleRate*source.numberOfChannels*2),length=Math.max(1/source.sampleRate,Math.min(limit,room,layer.recipe.duration??preview.duration,Math.max(0,audioSourceDuration(layer.track)-start)));const audio=renderAudio(layer.track,{start,offset:0,volume:1,duration:length},length);return{blob:encodeWav(audio),duration:audio.duration,name:layer.track.name,volume:layer.recipe.volume,offset:Math.max(-MAX_ANIMATION_SECONDS,Math.min(MAX_ANIMATION_SECONDS,layer.recipe.offset))};});}finally{preview.dispose();}
            }
            if(!alive.current)return;
            const sticker: Sticker = { id: crypto.randomUUID(), name: name.trim() || t("Mon sticker"), packId, kind: converted.animated ? 'animated' : 'static', mime: 'image/webp', blob: converted.blob, favorite: false, createdAt: Date.now(), isSticker: true, sourceUrl: draft.sourceUrl,...(savedSound?{sound:savedSound,soundLayers:savedLayers}:{}) };
            onSave(sticker);
            setResult(sticker);
            setTool(null);
            setProgress(-1);
            video.current?.pause();
        }
        catch (e) {
            if (alive.current) {
                setError(message(e));
                setProgress(-1);
            }
        }
        finally {
            onWorking(false);
        }
    }
    function reset() { cancelClipboard();sound.cancel();soundTransport.stop();generation.current++;onNotice(''); onDraft(null); setResult(null); setLoading(''); setRemote([]); setLink(''); setError('');setDragging(false);window.scrollTo({top:0,behavior:'instant'});requestAnimationFrame(()=>{if(alive.current)document.getElementById('studio-import-media')?.focus({preventScroll:true});}); }
    // A media that cannot be shown cannot be edited either: the preview says what to do instead.
    const mediaBroken = editing && mediaStage === 'failed';
    // A video already gave its duration on the stage: its timeline only waits for thumbnails, and nothing else has to wait with it.
    const timelinePending = timelineLoading && !(!!draft?.mime.startsWith('video/') && duration > 0);
    const disabled = !!loading || timelinePending || progress >= 0 || backgroundBusy || gifBusy || soundExportBusy || sound.pending || sound.microphone!=='idle' || mediaBroken;
    const preparing = editing && !mediaBroken && progress < 0 && !backgroundBusy && (timelinePending || (sound.pending && sound.microphone==='idle'));
    const stageState = !editing ? null : mediaStage === 'failed' ? 'failed' as const : mediaStage === 'loading' ? 'loading' as const : mediaStage === 'tap' || (playRefused === mediaKey && !playing && isAnimated) ? 'tap' as const : null;
    // In Image fixe nothing plays: the tap only fetches the picture the browser withheld.
    function tapToPlay(){if(isAnimated){void togglePlayback();return;}const v=video.current;if(v)v.play().then(()=>v.pause()).catch(()=>{});}
    // Framing is a mode of the preview: while "Cadrer" is open the stage is large and follows the fingers.
    const framingMode = !!draft && !result && tool === 'crop', framingReady = framingMode && active && progress < 0 && !backgroundBusy && mediaStage === 'ready';
    const frame = useMemo<Frame>(() => ({ zoom: o.zoom, rotation: o.rotation, offsetX: o.offsetX ?? 0, offsetY: o.offsetY ?? 0 }), [o.zoom, o.rotation, o.offsetX, o.offsetY]);
    const applyFrame = useCallback((next: Frame) => setOptions(p => p.zoom === next.zoom && p.rotation === next.rotation && (p.offsetX ?? 0) === next.offsetX && (p.offsetY ?? 0) === next.offsetY ? p : { ...p, ...next }), []);
    const framing = useFraming({ stage, surface: stageArea, frame, enabled: framingReady, resetKey: draft?.id, haptics: !reduceMotion, onChange: applyFrame });
    const overlayControls={text:o.text,textStyle:o.textStyle,emojis:o.emojis,selectedId:overlaySelection,onSelect:setOverlaySelection,onChangeTextStyle:(value:TextStyle)=>update('textStyle',value),onChangeEmojis:async(value:EmojiOverlay[])=>{if(value.length<(o.emojis?.length??0)&&!await confirm({title:t('Supprimer l’émoji'),description:t('Supprimer « {name} » ?',{name:o.emojis?.find(item=>!value.some(next=>next.id===item.id))?.emoji??'😊'})}))return;update('emojis',value);},disabled};
    function backgroundWorking(value:boolean){setBackgroundBusy(value);onWorking(value);}
    function gifWorking(value:boolean){setGifBusy(value);onWorking(value||soundExportBusy);}
    function soundWorking(value:boolean){setSoundExportBusy(value);onWorking(value||gifBusy);}
    async function prepareBackgroundSource(signal:AbortSignal,onProgress:(percent:number)=>void){
        if(!draft?.blob)throw new Error('Le média est introuvable.');
        if(!canAnimate)return draft.blob;
        const {convert}=await import('@/lib/stickers/convert');
        const converted=await convert(draft.blob,{...defaults,animated:isAnimated,start:o.start,duration:o.duration,limit},percent=>{if(signal.aborted)throw new DOMException('Aborted','AbortError');onProgress(percent);},signal);
        if(signal.aborted)throw new DOMException('Aborted','AbortError');
        return converted.blob;
    }
    function removedBackground(blob:Blob){
        if(!draft?.blob)return;
        if(!backgroundOriginal)setBackgroundOriginal({blob:draft.blob,mime:draft.mime,kind:draft.kind,isSticker:draft.isSticker,start:o.start,duration:o.duration,animated:o.animated,audioOrigin});
        onDraft({...draft,blob,mime:blob.type,kind:!isStillSource&&isAnimated?'animated':'static',isSticker:false});
        if(canAnimate){setAudioOrigin(value=>value+o.start);setOptions(current=>({...current,start:0}));playhead.set(0);setSeekRequest(current=>({time:0,revision:current.revision+1}));}
    }
    function restoreBackground(){
        if(!draft||!backgroundOriginal)return;
        const original=backgroundOriginal;
        onDraft({...draft,blob:original.blob,mime:original.mime,kind:original.kind,isSticker:original.isSticker});
        setAudioOrigin(original.audioOrigin);setOptions(current=>({...current,start:original.start,duration:original.duration,animated:original.animated}));playhead.set(original.start);setSeekRequest(current=>({time:original.start,revision:current.revision+1}));setBackgroundOriginal(null);
    }
    return <section className={`studio screen ${draft ? 'has-media' : ''} ${draft&&!result?'studio-editing':''} ${framingMode?'framing':''} ${previewExpanded&&!framingMode?'preview-expanded':''} ${keyboardOpen&&!framingMode?'keyboard-open':''} ${result ? 'studio-complete' : ''} ${tool ? 'has-active-tool' : ''}`} aria-label={t("Créer un sticker")} hidden={!active}>
  <div className="studio-preview-dock">
  {draft || result ? <div className="screen-title studio-title"><div><h1>{result ? t("Enregistré") : t("Modifier")}</h1></div>{draft && !result ? <div className="studio-title-actions"><button type="button" className="studio-reset" disabled={progress>=0||backgroundBusy||gifBusy||soundExportBusy} onClick={reset}><RotateCcw size={17} aria-hidden="true"/>{t('Recommencer')}</button></div> : null}</div> : <h1 className="sr-only">{t("Créer un sticker")}</h1>}
  <input ref={file} hidden type="file" accept={accepted} onChange={e => { chooseFile(e.target.files?.[0]); e.target.value = ''; }}/>
  {!draft ? <form className="link-entry" aria-busy={!!loading} onSubmit={e => { e.preventDefault(); importLink(); }}><label className="sr-only" htmlFor="source-link">{t("Lien X ou lien direct vers un média")}</label><input id="source-link" type="url" placeholder={t("Lien X ou média direct")} value={link} onChange={e => setLink(e.target.value)} required disabled={!!loading}/><button className="clipboard-import" type="button" disabled={disabled} onClick={pasteAndImport} aria-label={t('Coller et importer')}><ClipboardPaste size={18} aria-hidden="true"/><span>{t('Coller et importer')}</span></button><button className="round-button dark" type="submit" disabled={!!loading || !link.trim()} aria-label={t("Récupérer le média")}>{loading ? <LoaderCircle size={18} className="spin"/> : <ArrowRight size={20}/>}</button></form> : null}
  {clipboardWaiting ? <div className="clipboard-permission"><p role="status">{t('En attente de ton autorisation…')}</p><button className="clipboard-cancel" type="button" onClick={cancelClipboard} aria-label={t('Annuler le collage')}>{t('Annuler')}</button></div> : null}
  {remote.length > 1 && !draft ? <div className="remote-choice" aria-label={t("Médias disponibles")}>{remote.map((m, i) => <button key={m.url} disabled={!!loading} onClick={() => selectRemote(m)} aria-label={t('Utiliser le média {count}', { count: i + 1 })}>{m.mime.startsWith('video/') ? <video src={m.url} crossOrigin="anonymous" muted playsInline preload="metadata" onLoadedMetadata={e => revealFirstFrame(e.currentTarget)}/> : <img src={m.url} crossOrigin="anonymous" referrerPolicy="no-referrer" alt={t('Média {count}', { count: i + 1 })}/>}<span>{i + 1}<ArrowRight size={14}/></span></button>)}</div> : null}
  <div className="stage-area" ref={stageArea} {...(framingMode ? framing.surfaceProps : {})}>
  <div className={`stage-shell ${!draft ? 'stage-empty' : ''} ${dragging ? 'stage-dragging' : ''} ${result ? 'stage-success' : ''}`} onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); if (!disabled)
        chooseFile(e.dataTransfer.files[0]); }}>
   <div ref={stage} className={`stage ${draft ? 'checker' : ''} ${framingMode ? 'stage-interactive' : ''}`} style={{ backgroundColor: result ? 'transparent' : o.background === 'transparent' ? undefined : o.background, backgroundImage: !result && o.background !== 'transparent' ? 'none' : undefined }} tabIndex={framingMode?0:undefined} role={framingMode?'application':draft&&!result?'group':undefined} aria-label={framingMode?t('Cadrage'):draft&&!result?t('Aperçu du sticker'):undefined} aria-describedby={framingMode?'sticker-keyboard-help':undefined} onKeyDown={framingMode?framing.keyDown:undefined}>
    {result ? <StickerPreview sticker={result} active={active} className="finished-sticker"/> : draft ? <>{src ? <>
     {draft.mime.startsWith('video/') ? <video key={mediaKey} ref={video} className="stage-media" src={src} aria-label={draft.name} muted playsInline disablePictureInPicture disableRemotePlayback autoPlay={active && playing && isAnimated} preload="auto" onLoadedData={e => frameShown(e.currentTarget)} onPlaying={e => { frameShown(e.currentTarget); setPlayRefused(''); }} onLoadedMetadata={e => { const d = e.currentTarget.duration; if (!Number.isFinite(d) || d <= 0) {
            mediaFailed("Cette vidéo ne peut pas être lue.");
            return;
        } revealFirstFrame(e.currentTarget, o.start); setDuration(d); setOptions(p => p.animated ? ({ ...p, ...normalizeTrim(d, p.start, p.duration, animationLimit(p.limit)) }) : ({...p,start:Math.min(Math.max(0,p.start),Math.max(0,d-.001))})); }} onTimeUpdate={e => { if (playing && isAnimated && soundTransport.clock()===null && e.currentTarget.currentTime >= Math.min(duration, o.start + o.duration) && duration > 0)
            e.currentTarget.currentTime = o.start; if(playing&&soundTransport.clock()===null)playhead.set(e.currentTarget.currentTime); }} onSeeked={e => { frameShown(e.currentTarget); flushPreviewSeek(); }} onEnded={e => { if (playing && isAnimated) { e.currentTarget.currentTime = o.start; e.currentTarget.play().catch(() => {}); } }} onError={() => mediaFailed("Vidéo illisible dans ce navigateur.")}/> : !draft.mime.startsWith('video/') && animationPreview?.drawAt ? <GifAnimationCanvas clock={soundTransport.clock} preview={animationPreview} playing={playing && isAnimated} active={active && !result} start={o.start} length={o.duration} seek={seekRequest} onTimeUpdate={playhead.set} onReady={mediaShown} onError={reason => { if (mediaStage === 'ready') setError(message(reason)); else mediaFailed(message(reason)); }} label={draft.name}/> : <img key={mediaKey} className="stage-media" src={staticFrame || src} alt={draft.name} draggable={false} onLoad={mediaShown} onError={() => mediaFailed("Cette image ne peut pas être lue.")}/>}
     <div className="studio-overlays"><OverlayStage {...overlayControls} interactive={!framingMode} onSelect={id=>{setOverlaySelection(id);if(id)setTool(id==='text'?'text':'emoji');}}/></div>
     {framingMode && !stageState ? <FrameGuides frame={frame} guides={framing.guides} active={framing.active} hint={!framing.touched}/> : null}
    </> : null}{stageState ? <StageState kind={stageState} reason={media?.key === mediaKey ? media.reason : undefined} onPlay={tapToPlay} onRetry={() => setMediaAttempt(value => value + 1)} onReset={reset} resetDisabled={progress>=0||backgroundBusy||gifBusy||soundExportBusy}/> : null}</> : <><MediaImportCard onChoose={() => file.current?.click()} disabled={disabled} dragActive={dragging}/><HomeMemes disabled={disabled||!active}/></>}
    {(loading && !clipboardWaiting) || progress >= 0 ? <div className="stage-loading" role="status"><LoaderCircle className="spin" size={27}/><strong>{progress >= 0 ? t("Création du sticker…") : t(loading)}</strong>{progress >= 0 ? <><div className="progress-track"><span style={{ width: `${Math.max(4, progress)}%` }}/></div><small>{progress} %</small></> : null}</div> : null}
   </div>
   {draft && !result ? <>{stageState === 'failed' ? null : <span className="stage-format">{isAnimated ? <><Play size={9} fill="currentColor"/>{t("ANIMÉ")}</> : t("FIXE")}</span>}{isAnimated && !stageState ? <button className="stage-play" aria-label={playing ? t("Mettre en pause") : t("Lire l’animation")} onClick={togglePlayback}>{playing ? <Pause size={15}/> : <Play size={15}/>}</button> : null}</> : null}
   {draft&&!result&&!framingMode?<button type="button" className="preview-resize" aria-label={previewExpanded?t('Réduire l’aperçu'):t('Agrandir l’aperçu')} aria-pressed={previewExpanded} onClick={()=>setPreviewExpanded(value=>!value)}>{previewExpanded?<Minimize2 size={18}/>:<Maximize2 size={18}/>}<span className="sr-only">{previewExpanded?t('Réduire'):t('Agrandir')}</span></button>:null}
  </div>
  </div>
  {error && !editing ? <div className="inline-error" role="alert">{t(error)}<button aria-label={t("Fermer le message")} onClick={() => setError('')}><X size={16}/></button></div> : null}
  </div>
  {!draft&&!result?<><a className="home-bot-link" href="https://wa.me/33743587600?text=Aide" target="_blank" rel="noopener noreferrer"><MessageCircle size={18} aria-hidden="true"/>{t('Ouvrir le bot WhatsApp')}</a><IntroVideo active={active&&!disabled}/></>:null}
  {result ? <div className="completed-actions">
   <WhatsAppTransfer sticker={result} active={active} disabled={gifBusy||soundExportBusy} beforePrepare={onEnsureSaved}/>
   {result.sound ? <SoundDownload sticker={result} disabled={gifBusy||soundExportBusy} onBusy={soundWorking}/> : result.kind==='animated' ? <AnimatedDownloads disabled={gifBusy||soundExportBusy} blob={result.blob!} name={result.name} onBusyChange={gifWorking} onError={setError}/> : <button className="button secondary" disabled={gifBusy||soundExportBusy} onClick={() => download(result.blob!, `${result.name.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 70) || 'sticker'}.webp`)}><Download size={18}/>{t('Enregistrer')}</button>}
   <SlackDownload key={result.id} sticker={result} disabled={gifBusy||soundExportBusy} onBusy={gifWorking}/>
   <button className="quiet-button result-another" disabled={gifBusy||soundExportBusy} onClick={reset}><Plus size={18}/>{t('Un autre')}</button>
  </div> : draft ? <>
   <span id="sticker-keyboard-help" className="sr-only">{t("Flèches : déplacer (Maj : plus vite). + et − : zoomer. Les mêmes réglages existent en boutons sous l’aperçu.")}</span>{draft.kind === 'animated' && !canAnimate ? <p className="subtle-note">{t("Cette variante sera fixe. Utilise le GIF ou la vidéo d’origine pour garder l’animation.")}</p> : null}
   <div className="studio-inspector" ref={inspector}>
   {tool ? <div className="studio-inline-settings" id="studio-inline-settings" role="group" aria-labelledby="studio-settings-label">
    <span className="sr-only" id="studio-settings-label">{{ crop: t("Cadrage"), text: t("Texte"), emoji:t("Émojis"), background: t("Fond"), animation: t("Animation"), sound:t("Son"), organize: t("Nom et pack") }[tool]}</span>
    {tool === 'crop' ? <FramingControls frame={frame} update={framing.update} announced={framing.announced} disabled={!framingReady}/> : null}
    {tool==='text'||tool==='emoji'?<TextStyleControls {...overlayControls} mode={tool==='emoji'?'emoji':'text'} onChangeText={value=>update('text',value)}/>:null}
    {tool === 'background' ? <>{draft.blob?<><BackgroundRemovalControl blob={draft.blob} animated={!isStillSource&&isAnimated} prepareSource={!isStillSource?prepareBackgroundSource:undefined} disabled={progress>=0||timelineLoading} onResult={removedBackground} onBusyChange={backgroundWorking}/>{backgroundOriginal?<button className="button light background-restore" disabled={backgroundBusy} onClick={restoreBackground}>{t('Rétablir le fond')}</button>:null}</>:null}<div className="swatches">{['transparent', '#ffffff', '#bfe8b0', '#e7f0df', '#f6c1a3', '#25252b'].map(color => <button key={color} className={`${color === 'transparent' ? 'checker' : ''} ${o.background === color ? 'chosen' : ''}`} style={{ backgroundColor: color === 'transparent' ? undefined : color, color: color === '#25252b' ? '#fff' : '#222' }} aria-label={color === 'transparent' ? t("Fond transparent") : t('Fond {color}', { color })} aria-pressed={o.background === color} onClick={() => update('background', color)}>{o.background === color ? <Check size={18}/> : null}</button>)}</div><ColorWheel value={o.background} onChange={color=>update('background',color)} disabled={backgroundBusy||progress>=0}/></> : null}
    {tool === 'animation' ? <><div className="segmented"><button className={o.animated ? 'selected' : ''} aria-pressed={o.animated} onClick={() => { setOptions(current => ({ ...current, animated: true, ...(!isStillSource&&duration ? normalizeTrim(duration, current.start, current.duration, animationLimit(current.limit)) : {}) })); setPackId(''); }}>{t("Animé")}</button><button className={!o.animated ? 'selected' : ''} aria-pressed={!o.animated} onClick={() => { const time = isStillSource ? 0 : playhead.get(); setOptions(current => ({ ...current, animated: false, start: time })); setPackId(''); seekPreview(time); }}>{t("Image fixe")}</button></div>{o.animated&&(isStillSource||duration>DEFAULT_ANIMATION_SECONDS) ? <div className="animation-limit"><div className="animation-limit-row" role="group" aria-label={t('Durée maximale')}><span>{t('Durée maximale')}</span><div className="segmented">{(isStillSource?ANIMATION_LIMITS:limitsFor(duration)).map(seconds => <button key={seconds} type="button" className={limit === seconds ? 'selected' : ''} aria-pressed={limit === seconds} disabled={progress >= 0} onClick={() => chooseLimit(seconds)}>{t('{seconds} s', { seconds })}</button>)}</div></div>{limit>DEFAULT_ANIMATION_SECONDS ? <p className="animation-limit-hint">{t('Plus long, donc un peu moins fluide ou net pour rester sous 500 Ko.')}</p> : null}</div> : null}{timelineIssue&&!timelineLoading ? <p className="timeline-issue" role="status"><span>{t('Aperçu de la timeline indisponible.')} {t(timelineIssue)}</span><button type="button" disabled={progress >= 0} onClick={() => setTimelineAttempt(value => value + 1)}>{t('Réessayer')}</button></p> : null}{o.animated&&!isStillSource ? <AnimationTimeline compact duration={duration} selection={{ start: o.start, duration: o.duration }} thumbnails={animationPreview?.thumbnails ?? []} limit={limit} playhead={playhead} playing={playing && isAnimated} disabled={progress >= 0} loading={timelineLoading} onChange={changeSelection} onInteractionChange={setTimelineEditing} onSeek={seekPreview} onTogglePlay={togglePlayback}/> : null}</> : null}
    {tool==='sound'?<SoundControls editor={sound} recipes={soundRecipes} length={outputDuration} maximumLength={isStillSource?limit:undefined} recordingLimit={limit} playhead={playhead} origin={previewStart} playing={playing&&isAnimated} onTogglePlay={togglePlayback} onPause={()=>setPlaying(false)} onError={setError} disabled={!active||progress>=0||backgroundBusy||gifBusy||soundExportBusy}/>:null}
    {tool === 'organize' ? <><input className="field" aria-label={t("Nom du sticker")} maxLength={120} value={name} placeholder={t("Nom du sticker")} onChange={e => setName(e.target.value)}/><select className="field" aria-label={t("Pack du nouveau sticker")} value={packId} onChange={e => setPackId(e.target.value)}><option value="">{t("Sans pack")}</option>{matchingPacks.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="quiet-button" disabled={disabled} onClick={() => { if (draft.blob) {
            onSave({ ...draft, id: crypto.randomUUID(), name: name.trim() || draft.name, packId: '', createdAt: Date.now() });
            onNotice(t("Original ajouté à la collection."));
        } }}>{t("Garder seulement l’original")}</button></> : null}
   </div> : null}
   </div>
   <div className="toolbelt" role="group" aria-label={t("Personnaliser le sticker")}>{([{ id: 'crop', label: t("Cadrer"), icon: Crop }, { id: 'text', label: t("Texte"), icon: Type }, { id: 'emoji', label: t("Émojis"), icon: Smile }, { id: 'background', label: t("Fond"), icon: Palette }, { id: 'animation', label: t("Animation"), icon: Play }, {id:'sound',label:t('Son'),icon:AudioLines}] as const).map(item => <button key={item.id} data-tool={item.id} className={tool === item.id ? 'selected' : ''} aria-pressed={tool === item.id} aria-expanded={tool === item.id} aria-controls="studio-inline-settings" onClick={() => {setTool(item.id as Tool);setPreviewExpanded(false);inspector.current?.scrollTo({top:0});if(item.id==='text')setOverlaySelection('text');if(item.id==='emoji'&&overlaySelection==='text')setOverlaySelection(null);}} disabled={disabled}><span><item.icon size={20}/></span>{item.label}</button>)}</div>
   <div className="studio-save"><button className="button primary" disabled={disabled || !draft.blob || !sound.excerptsReady || timelineEditing} onClick={save}>{progress >= 0 ? <><LoaderCircle className="spin" size={18}/>{progress} %</> : preparing ? <><LoaderCircle className="spin" size={18}/><span>{t("Préparation…")}</span></> : <><Check size={19}/>{t("Créer mon sticker")}<ArrowRight size={19}/></>}</button><button className="organize-shortcut" onClick={() => {setTool('organize');setPreviewExpanded(false);inspector.current?.scrollTo({top:0});}} disabled={disabled}><FolderPlus size={14}/>{packId ? packs.find(p => p.id === packId)?.name : t("Nom et pack")}<span>·</span><span>{isAnimated ? t("Animé") : t("Fixe")}</span></button></div>
  </> : null}
 </section>;
}
