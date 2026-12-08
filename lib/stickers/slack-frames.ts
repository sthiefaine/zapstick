import {parseGIF,decompressFrame,type ParsedFrame} from 'gifuct-js';
import {inspectGifAnimation,isGifBytes,gifOutputSize,gifRepeatFromWebp} from './gif-export-core';
import {parseWebpAnimation,decodeWebpFrames} from './webp-animation';
import {inspectBackgroundImage} from './background-removal-core';
import {SlackExportError} from './slack-export-core';

export type SlackFrameSource={width:number;height:number;durations:number[];repeat:number;frames:()=>AsyncGenerator<{canvas:OffscreenCanvas;index:number}>;dispose:()=>void};
export async function openSlackFrames(blob:Blob):Promise<SlackFrameSource>{
 const bytes=new Uint8Array(await blob.arrayBuffer());
 if(isGifBytes(bytes)){
  inspectGifAnimation(bytes,{allowStill:true,maxFrames:1000,maxDurationMs:30000,maxTotalPixels:80_000_000});
  const gif=parseGIF(bytes.buffer),rows=gif.frames.filter((frame):frame is Extract<typeof gif.frames[number],{image:unknown}>=>'image' in frame);
  const size=gifOutputSize(gif.lsd.width,gif.lsd.height),application=gif.frames.find(frame=>'application' in frame&&frame.application.id==='NETSCAPE2.0');
  const blocks=application&&'application' in application?application.application.blocks:undefined;
  const repeat=blocks&&blocks.length>=3&&blocks[0]===1?blocks[1]|blocks[2]<<8:-1;
  for(const row of rows){const d=row.image.descriptor;if(!d.width||!d.height||d.left+d.width>gif.lsd.width||d.top+d.height>gif.lsd.height)throw new SlackExportError('invalid');}
  return {...size,durations:rows.map(frame=>(frame.gce?.delay||10)*10),repeat,dispose(){},
   async *frames(){
    const surface=new OffscreenCanvas(gif.lsd.width,gif.lsd.height),patch=new OffscreenCanvas(1,1),output=new OffscreenCanvas(size.width,size.height);
    const context=surface.getContext('2d',{willReadFrequently:true})!,target=output.getContext('2d',{willReadFrequently:true})!;
    let previous:ParsedFrame|undefined,snapshot:ImageData|undefined;
    try{for(let index=0;index<rows.length;index++){
     if(previous?.disposalType===2){
      const d=previous.dims;context.clearRect(d.left,d.top,d.width,d.height);
      const background=gif.gct?.[gif.lsd.backgroundColorIndex];
      if(previous.transparentIndex===undefined&&background){context.fillStyle=`rgb(${background.join(',')})`;context.fillRect(d.left,d.top,d.width,d.height);}
     }else if(previous?.disposalType===3&&snapshot)context.putImageData(snapshot,0,0);
     const frame=decompressFrame(rows[index],gif.gct,true);
     snapshot=frame.disposalType===3?context.getImageData(0,0,surface.width,surface.height):undefined;
     patch.width=frame.dims.width;patch.height=frame.dims.height;
     patch.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.patch),patch.width,patch.height),0,0);
     context.drawImage(patch,frame.dims.left,frame.dims.top);previous=frame;
     target.clearRect(0,0,size.width,size.height);target.drawImage(surface,0,0,size.width,size.height);
     yield {canvas:output,index};
    }}finally{surface.width=surface.height=patch.width=patch.height=output.width=output.height=0;}
   },
  };
 }
 const webp=bytes.length>=30&&String.fromCharCode(...bytes.subarray(8,12))==='WEBP'&&String.fromCharCode(...bytes.subarray(12,16))==='VP8X'&&!!(bytes[20]&2);
 if(webp){const animation=parseWebpAnimation(bytes),size=gifOutputSize(animation.width,animation.height);return {...size,durations:animation.frames.map(frame=>frame.durationMs),repeat:gifRepeatFromWebp(animation.loopCount),dispose(){},async *frames(){for await(const frame of decodeWebpFrames(bytes,animation))yield {canvas:frame.canvas,index:frame.index};}};}
 inspectBackgroundImage(bytes);
 const bitmap=await createImageBitmap(blob),scale=Math.min(1,512/Math.max(bitmap.width,bitmap.height));
 const width=Math.max(1,Math.round(bitmap.width*scale)),height=Math.max(1,Math.round(bitmap.height*scale));
 return {width,height,durations:[100],repeat:-1,dispose:()=>bitmap.close(),async *frames(){const canvas=new OffscreenCanvas(width,height);try{canvas.getContext('2d')!.drawImage(bitmap,0,0,width,height);yield {canvas,index:0};}finally{canvas.width=canvas.height=0;}}};
}
