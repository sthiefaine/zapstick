import {softwareWebp} from './webp-software';

type Request={id:number;width:number;height:number;pixels:ArrayBuffer;quality:number};
const scope=globalThis as unknown as {location:Location;onmessage:((event:MessageEvent<Request>)=>void)|null;postMessage:(message:unknown,transfer?:Transferable[])=>void};
// One frame at a time, in the order asked: the encoder is not reentrant.
let tail:Promise<void>=Promise.resolve();
scope.onmessage=({data:{id,width,height,pixels,quality}})=>{
 tail=tail.then(async()=>{
  try{
   const bytes=await softwareWebp(new Uint8Array(pixels),width,height,quality,scope.location.origin);
   const buffer=bytes.buffer as ArrayBuffer;
   scope.postMessage({id,bytes:buffer},[buffer]);
  }catch{scope.postMessage({id,failed:true});}
 });
};
