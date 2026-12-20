/** libwebp compiled to WebAssembly, for a browser whose canvas cannot encode
 * WebP. Its files are copied unmodified from the locked `@jsquash/webp`
 * package to `public/vendor/webp` before dev and build, and loaded from our
 * own origin on first use. This module has no DOM access: it runs in a worker. */
type Codec={encode(data:Uint8Array|Uint8ClampedArray,width:number,height:number,options:Record<string,number>):Uint8Array|null};
type Factory=(options:{noInitialRun:boolean;locateFile:(file:string)=>string})=>Promise<Codec>;
export const WEBP_RUNTIME_PATH='/vendor/webp/1.5.0/';
/** libwebp's own defaults, except `method`: 3 instead of 4 measured about 15 % faster for the same size on a sticker frame. */
export const WEBP_ENCODER_OPTIONS={quality:75,target_size:0,target_PSNR:0,method:3,sns_strength:50,filter_strength:60,filter_sharpness:0,filter_type:1,partitions:0,segments:4,pass:1,show_compressed:0,preprocessing:0,autofilter:0,partition_limit:0,alpha_compression:1,alpha_filtering:1,alpha_quality:100,lossless:0,exact:0,image_hint:0,emulate_jpeg_size:0,thread_level:0,low_memory:0,near_lossless:100,use_delta_palette:0,use_sharp_yuv:0};
let codec:Promise<Codec>|undefined;
function load(origin:string):Promise<Codec>{
 const prefix=new URL(WEBP_RUNTIME_PATH,origin).href;
 const open=async(name:string)=>{
  const loaded=await import(/* webpackIgnore: true */ /* @vite-ignore */ `${prefix}${name}.js`) as {default:Factory};
  return loaded.default({noInitialRun:true,locateFile:file=>prefix+file});
 };
 // The SIMD build is close to twice as fast; an engine without SIMD refuses to compile it.
 return open('webp_enc_simd').catch(()=>open('webp_enc'));
}
/** A still WebP of `width` × `height` RGBA pixels. `quality` runs from 0 to 1, as for a canvas. */
export async function softwareWebp(pixels:Uint8Array|Uint8ClampedArray,width:number,height:number,quality:number,origin:string):Promise<Uint8Array>{
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>16383||height>16383||pixels.length!==width*height*4)throw new Error('Invalid WebP frame.');
 const pending=codec??=load(origin);
 let encoder:Codec;
 // A failed download is tried again on the next frame instead of failing for good.
 try{encoder=await pending;}catch(error){if(codec===pending)codec=undefined;throw error;}
 const bytes=encoder.encode(pixels,width,height,{...WEBP_ENCODER_OPTIONS,quality:Math.round(Math.min(1,Math.max(0,Number.isFinite(quality)?quality:.75))*100)});
 if(!bytes?.length)throw new Error('WebP encoding failed.');
 // Never a view on the encoder's own memory, which its next frame overwrites.
 return bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?bytes:bytes.slice();
}
