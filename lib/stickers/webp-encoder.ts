/** WebP from a canvas. Chrome, Edge and Firefox encode it themselves. Safari,
 * hence every browser on an iPhone or iPad, answers a WebP request with a PNG:
 * there the pixels go to libwebp in a worker, loaded only when it is needed
 * (see `webp-fallback.ts`). */
export class WebpEncodingError extends Error{constructor(){super('WebP encoding is unavailable.');this.name='WebpEncodingError';}}
/** Whether this browser's canvas encodes WebP; unknown until the first frame. */
let native:boolean|undefined;
function aborted(signal:AbortSignal):Error{return signal.reason instanceof Error?signal.reason:new DOMException('Aborted','AbortError');}
async function encode(canvas:HTMLCanvasElement,quality:number):Promise<Blob>{
 if(native!==false){
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',quality));
  if(blob?.type==='image/webp'){native=true;return blob;}
  // A browser that encoded WebP a moment ago has another problem than its encoder.
  if(native)throw new WebpEncodingError();
  // A blob of another type is the browser saying it has no WebP encoder: it is
  // not asked again. With no blob at all, only this frame tries the fallback.
  if(blob)native=false;
 }
 const {canvasToSoftwareWebp}=await import('./webp-fallback');
 return canvasToSoftwareWebp(canvas,quality);
}
/** The canvas as a still WebP. `quality` runs from 0 to 1. Rejects with
 * `WebpEncodingError` when neither the browser nor the fallback can encode. */
export function encodeWebp(canvas:HTMLCanvasElement,quality:number,signal?:AbortSignal):Promise<Blob>{
 if(!signal)return encode(canvas,quality);
 if(signal.aborted)return Promise.reject(aborted(signal));
 return new Promise<Blob>((resolve,reject)=>{
  const abort=()=>reject(aborted(signal));
  signal.addEventListener('abort',abort,{once:true});
  encode(canvas,quality).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}
