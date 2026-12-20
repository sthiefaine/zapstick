import {WebpEncodingError} from './webp-encoder';

/** The page side of the software WebP encoder: one worker, started on the
 * first frame a browser cannot encode and released once a sticker is done. */
type Reply={id:number;bytes?:ArrayBuffer;failed?:boolean};
type Waiting={resolve:(bytes:Uint8Array)=>void;reject:(error:Error)=>void};
let worker:Worker|undefined,sequence=0,idle:ReturnType<typeof setTimeout>|undefined;
const waiting=new Map<number,Waiting>();
function stop(){
 clearTimeout(idle);idle=undefined;worker?.terminate();worker=undefined;
 for(const request of waiting.values())request.reject(new WebpEncodingError());
 waiting.clear();
}
function request(pixels:ArrayBuffer,width:number,height:number,quality:number):Promise<Uint8Array>{
 return new Promise((resolve,reject)=>{
  clearTimeout(idle);idle=undefined;
  if(!worker){
   try{worker=new Worker(new URL('./webp-encoder.worker.ts',import.meta.url),{type:'module'});}catch{reject(new WebpEncodingError());return;}
   worker.onmessage=({data}:MessageEvent<Reply>)=>{
    const pending=waiting.get(data.id);if(!pending)return;
    waiting.delete(data.id);
    if(data.bytes&&!data.failed)pending.resolve(new Uint8Array(data.bytes));else pending.reject(new WebpEncodingError());
    if(!waiting.size)idle=setTimeout(stop,30_000);
   };
   worker.onerror=worker.onmessageerror=stop;
  }
  const id=++sequence;waiting.set(id,{resolve,reject});
  worker.postMessage({id,width,height,pixels,quality},[pixels]);
 });
}
/** The canvas as a still WebP, encoded by libwebp. `quality` runs from 0 to 1. */
export async function canvasToSoftwareWebp(canvas:HTMLCanvasElement,quality:number):Promise<Blob>{
 let image:ImageData;
 // A canvas without pixels to read, empty or tainted, cannot be encoded here either.
 try{image=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height);}catch{throw new WebpEncodingError();}
 const bytes=await request(image.data.buffer as ArrayBuffer,image.width,image.height,quality);
 return new Blob([bytes as BlobPart],{type:'image/webp'});
}
