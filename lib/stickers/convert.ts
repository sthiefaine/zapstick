import {muxWebp,type WebpMuxFrame} from './webp-mux';
import {inferMediaKind} from './media-kind';
import type {AnimationPreview} from './animation-preview';
import {paintOverlays,type OverlayOptions} from './overlays';
import {DEFAULT_ANIMATION_SECONDS,animationLimit} from './timeline';
import {SPARSE_SAVING,planFrame,type FramePatch} from './webp-delta';
import {ANIMATION_BYTES,FIRST_ENCODING,PROBE_QUALITIES,TYPICAL_SIZES,nextEncoding,qualityModel,type Encoding,type QualityModel} from './animation-budget';
import {normalizeFrame} from './framing';
import {WebpEncodingError,encodeWebp} from './webp-encoder';
export type EditOptions=OverlayOptions & {zoom:number;rotation:number;text:string;background:string;animated:boolean;duration:number;start:number;offsetX?:number;offsetY?:number;holdStill?:boolean;
 /** Longest animation this edit may produce, in seconds: six unless the long format was chosen. */
 limit?:number};
export const defaults:EditOptions={zoom:1,rotation:0,text:'',background:'transparent',animated:true,duration:DEFAULT_ANIMATION_SECONDS,start:0,offsetX:0,offsetY:0};
function canvas(){const c=document.createElement('canvas');c.width=c.height=512;return c;}
/** Bytes an ANMF frame adds around its image in the file. */
const FRAME_OVERHEAD=32,MAX_PASSES=5;
function draw(part:HTMLCanvasElement,patch:FramePatch){part.width=patch.width;part.height=patch.height;part.getContext('2d')!.putImageData(new ImageData(patch.pixels as Uint8ClampedArray<ArrayBuffer>,patch.width,patch.height),0,0);return part;}
export function paint(c:HTMLCanvasElement,source:CanvasImageSource,w:number,h:number,o:EditOptions){const ctx=c.getContext('2d')!;ctx.clearRect(0,0,512,512);if(o.background!=='transparent'){ctx.fillStyle=o.background;ctx.fillRect(0,0,512,512);}
 // Validated like the preview: a non-finite value would silently skip the drawing.
 const frame=normalizeFrame(o,{w,h}),ratio=Math.min(512/w,512/h)*frame.zoom;ctx.save();ctx.imageSmoothingQuality='high';ctx.translate(256+frame.offsetX,256+frame.offsetY);ctx.rotate(frame.rotation*Math.PI/180);ctx.drawImage(source,-w*ratio/2,-h*ratio/2,w*ratio,h*ratio);ctx.restore();paintOverlays(ctx,o);
}
function checkSignal(signal?:AbortSignal):void{if(signal?.aborted)throw signal.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError');}
function withSignal<T>(promise:Promise<T>,signal?:AbortSignal):Promise<T>{
 if(!signal)return promise;
 return new Promise((resolve,reject)=>{
  const abort=()=>{cleanup();reject(signal.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError'));};
  const cleanup=()=>signal.removeEventListener('abort',abort);
  signal.addEventListener('abort',abort,{once:true});
  promise.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
  if(signal.aborted)abort();
 });
}
export async function loadImage(url:string,signal?:AbortSignal):Promise<HTMLImageElement>{
 checkSignal(signal);
 return new Promise((resolve,reject)=>{
  const image=new Image();let settled=false;
  const timer=setTimeout(()=>finish(new Error('Impossible de charger ce média.')),10000);
  const abort=()=>finish(signal?.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError'));
  function finish(error?:Error){if(settled)return;settled=true;clearTimeout(timer);image.onload=image.onerror=null;signal?.removeEventListener('abort',abort);if(error){image.removeAttribute('src');reject(error);}else resolve(image);}
  image.onload=()=>finish(image.width*image.height>40_000_000?new Error('Cette image est trop grande (40 mégapixels maximum).'):undefined);
  image.onerror=()=>finish(new Error('Image illisible. Essaie un PNG, JPEG, WebP ou GIF.'));
  signal?.addEventListener('abort',abort,{once:true});image.src=url;
 });
}
export async function loadVideo(url:string,signal?:AbortSignal):Promise<HTMLVideoElement>{
 checkSignal(signal);
 return new Promise((resolve,reject)=>{
  const video=document.createElement('video');video.muted=true;video.playsInline=true;video.preload='auto';let settled=false;
  const timer=setTimeout(()=>finish(new Error('La lecture vidéo prend trop de temps.')),10000);
  const abort=()=>finish(signal?.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError'));
  function finish(error?:Error){if(settled)return;settled=true;clearTimeout(timer);video.onloadeddata=video.onerror=null;signal?.removeEventListener('abort',abort);if(error){video.pause();video.removeAttribute('src');video.load();reject(error);}else resolve(video);}
  video.onloadeddata=()=>finish(!Number.isFinite(video.duration)||video.duration<=0?new Error('Durée vidéo invalide.'):undefined);
  video.onerror=()=>finish(new Error('Cette vidéo ne peut pas être décodée par ton navigateur.'));
  signal?.addEventListener('abort',abort,{once:true});video.src=url;
 });
}
export async function seek(video:HTMLVideoElement,time:number,signal?:AbortSignal){
 checkSignal(signal);if(Math.abs(video.currentTime-time)<.001&&video.readyState>=2)return;
 await new Promise<void>((resolve,reject)=>{
  let settled=false;const previousSeek=video.onseeked,previousError=video.onerror;
  const timer=setTimeout(()=>finish(new Error('La lecture vidéo prend trop de temps.')),8000);
  const abort=()=>{video.pause();finish(signal?.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError'));};
  function finish(error?:Error){if(settled)return;settled=true;clearTimeout(timer);video.onseeked=previousSeek;video.onerror=previousError;signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve();}
  video.onseeked=()=>finish();video.onerror=()=>finish(new Error('Cette vidéo ne peut pas être décodée par ton navigateur.'));
  signal?.addEventListener('abort',abort,{once:true});try{video.currentTime=time;}catch(error){finish(error instanceof Error?error:new Error('Cette vidéo ne peut pas être lue.'));}
 });
}
async function webp(canvas:HTMLCanvasElement,quality:number,signal?:AbortSignal):Promise<Blob>{
 // Safari has no WebP encoder behind its canvas: `encodeWebp` then uses its own.
 try{return await encodeWebp(canvas,quality,signal);}
 catch(error){if(error instanceof WebpEncodingError)throw new Error('L’export WebP nécessite un navigateur récent, comme Chrome, Edge ou Safari.');throw error;}
}
export {muxWebp} from './webp-mux';
export async function convert(blob:Blob,o:EditOptions,onProgress:(n:number)=>void,signal?:AbortSignal):Promise<{blob:Blob;animated:boolean}>{
 checkSignal(signal);const controller=new AbortController(),relay=()=>controller.abort(signal?.reason);signal?.addEventListener('abort',relay,{once:true});
 // A long sticker has half as many frames again to read and encode.
 const timer=setTimeout(()=>controller.abort(new Error('La préparation de l’animation prend trop de temps. Essaie un média plus court.')),Math.round(90000*Math.max(1,Math.min(animationLimit(o.limit),Number.isFinite(o.duration)?o.duration:0)/DEFAULT_ANIMATION_SECONDS))),operation=controller.signal;
 const url=URL.createObjectURL(blob),c=canvas();
 let video:HTMLVideoElement|undefined,preview:AnimationPreview|undefined,frame:HTMLCanvasElement|undefined;
 try{
  const isVideo=blob.type.startsWith('video/'),animatedImage=!isVideo&&await withSignal(inferMediaKind(blob),operation)==='animated';
  let duration=0,frameAt:(time:number)=>Promise<{source:CanvasImageSource;w:number;h:number}>;
  if(isVideo){
   video=await loadVideo(url,operation);duration=video.duration;
   frameAt=async(time)=>{await seek(video!,Math.min(Math.max(0,time),Math.max(0,duration-.001)),operation);return{source:video!,w:video!.videoWidth,h:video!.videoHeight};};
  }else if(animatedImage){
   const{createAnimationPreview}=await withSignal(import('./animation-preview'),operation);
   preview=await createAnimationPreview(blob,operation,{thumbnails:false});duration=preview.duration;
   frame=document.createElement('canvas');frame.width=frame.height=0;
   frameAt=async(time)=>{await preview!.drawAt!(frame!,Math.min(Math.max(0,time),Math.max(0,duration-.001)));return{source:frame!,w:frame!.width,h:frame!.height};};
  }else{
   const image=await loadImage(url,operation);frameAt=async()=>({source:image,w:image.naturalWidth,h:image.naturalHeight});
  }
  if(o.holdStill){const held=await frameAt(Number.isFinite(o.start)?o.start:0);frameAt=async()=>held;duration=Math.min(animationLimit(o.limit),o.duration);}
  if(!o.animated||(!isVideo&&!animatedImage&&!o.holdStill)){
   const source=await frameAt(Number.isFinite(o.start)?o.start:0);paint(c,source.source,source.w,source.h,o);
   for(const quality of [.9,.75,.55,.35,.18]){const result=await webp(c,quality,operation);if(result.size<=100*1024)return{blob:result,animated:false};}
   throw new Error('L’image dépasse 100 Ko. Réduis le zoom ou simplifie le fond.');
  }
  const start=Math.min(Math.max(0,o.holdStill?0:Number.isFinite(o.start)?o.start:0),Math.max(0,duration-.001)),length=Math.min(o.duration,animationLimit(o.limit),duration-start);
  if(!Number.isFinite(length)||length<=0)throw new Error('Choisis une durée d’animation valide.');
  // A held image is two identical frames: WhatsApp only plays a sticker as animated from two frames on.
  const moving=(isVideo||animatedImage)&&!o.holdStill,context=c.getContext('2d',{willReadFrequently:moving})!,part=document.createElement('canvas');
  const encode=async(encoding:Encoding,pass:number):Promise<{blob?:Blob;bytes:number;model?:QualityModel}>=>{
   const count=moving?Math.max(2,Math.ceil(length*encoding.fps)):2,frames:WebpMuxFrame[]=[];
   // The first pass also encodes a few frames at lower qualities, to learn what this clip gains from them.
   const probes=pass===0&&moving?new Map<number,number>():undefined,every=Math.max(1,Math.floor(count/8));
   const still=async(target:HTMLCanvasElement)=>new Uint8Array(await withSignal((await webp(target,encoding.quality,operation)).arrayBuffer(),operation));
   let total=0,first=0,shown:Uint8ClampedArray|undefined;
   for(let index=0;index<count;index++){
    checkSignal(operation);const source=await frameAt(start+(index/count)*length);paint(c,source.source,source.w,source.h,o);
    const span=Math.round((index+1)*length*1000/count)-Math.round(index*length*1000/count);
    let bytes:Uint8Array,patch:FramePatch|null=null,target=c;
    if(!moving)bytes=await still(c);
    else{
     const pixels=context.getImageData(0,0,512,512).data,plan=shown?planFrame(shown,pixels,512,512):undefined;
     // Only what changed since the previous frame is encoded; a frame where nothing moved just makes it last longer.
     if(plan===null){frames[frames.length-1].duration+=span;continue;}
     shown=pixels;
     if(!plan)bytes=await still(c);
     else{
      patch=plan.whole;target=draw(part,patch);bytes=await still(target);
      const sparse=plan.sparse?await still(draw(part,plan.sparse)):null;
      if(sparse&&sparse.length<=bytes.length*(1-SPARSE_SAVING)){patch=plan.sparse!;bytes=sparse;}
      else if(sparse)target=draw(part,patch);
     }
    }
    frames.push({bytes,duration:span,...(patch?{x:patch.x,y:patch.y,width:patch.width,height:patch.height,blend:patch.blend}:{})});total+=bytes.length+FRAME_OVERHEAD;first||=total;
    if(probes&&index%every===0){probes.set(encoding.quality,(probes.get(encoding.quality)??0)+bytes.length);for(const quality of PROBE_QUALITIES)probes.set(quality,(probes.get(quality)??0)+(await webp(target,quality,operation)).size);}
    // Each pass is half of what remains: the bar keeps moving and never goes back.
    onProgress(Math.round((1-.5**pass*(1-.5*(index+1)/count))*100));
    // Too large already: the rest of the clip is extrapolated from its frames so far.
    if(total>ANIMATION_BYTES&&index<count-1)return{bytes:first+(total-first)*(count-1)/Math.max(1,index),model:probes&&qualityModel(probes)};
   }
   if(frames.length===1){
    // Nothing moved in the whole clip: a second, minimal frame keeps it an animation.
    const whole=frames[0].duration,half=Math.max(8,Math.round(whole/2)),corner={x:0,y:0,width:2,height:2};
    frames[0].duration=half;frames.push({bytes:await still(draw(part,{...corner,pixels:context.getImageData(0,0,2,2).data,blend:false})),duration:Math.max(8,whole-half),...corner});
   }
   checkSignal(operation);const blob=muxWebp(frames,{loopCount:preview?.loopCount});
   return blob.size<=ANIMATION_BYTES?{blob,bytes:blob.size}:{bytes:blob.size,model:probes&&qualityModel(probes)};
  };
  try{
   let model=TYPICAL_SIZES;
   for(let pass=0,encoding:Encoding|null=FIRST_ENCODING;encoding&&pass<MAX_PASSES;pass++){
    const result=await encode(encoding,pass);
    if(result.blob){onProgress(100);checkSignal(operation);return{blob:result.blob,animated:true};}
    model=result.model??model;encoding=nextEncoding(encoding,result.bytes,model);
   }
  }finally{part.width=part.height=0;}
  throw new Error('L’animation dépasse 500 Ko. Essaie une durée plus courte ou « Image fixe ».');
 }catch(error){checkSignal(operation);throw error;}finally{
  clearTimeout(timer);signal?.removeEventListener('abort',relay);preview?.dispose();if(frame)frame.width=frame.height=0;
  if(video){video.pause();video.removeAttribute('src');video.load();}
  c.width=c.height=0;URL.revokeObjectURL(url);
 }
}
