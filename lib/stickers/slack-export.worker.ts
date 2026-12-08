import {createGifFrameEncoder} from './gif-encoder';
import {quantize} from 'gifenc';
import {gifCentisecondDelays,GifExportError} from './gif-export-core';
import {openSlackFrames,type SlackFrameSource} from './slack-frames';
import {SLACK_EXPORT_LIMITS,SLACK_GIF_PASSES,SlackExportError,slackPlacement,slackSamples,unionBounds,visibleBounds,type PixelBounds,type SlackFit,type SlackExportErrorCode,type SlackExportResult} from './slack-export-core';

const scope=globalThis as unknown as {onmessage:((event:MessageEvent<{blob:Blob;fit:SlackFit}>)=>void)|null;postMessage:(message:unknown)=>void};
const progress=(percent:number)=>scope.postMessage({type:'progress',percent});
scope.onmessage=async({data:{blob,fit}})=>{
 let source:SlackFrameSource|undefined;const output=new OffscreenCanvas(128,128);
 try{
  if(blob.size>SLACK_EXPORT_LIMITS.inputBytes)throw new SlackExportError('large');
  if(fit!=='fill'&&fit!=='fit')throw new SlackExportError('invalid');
  source=await openSlackFrames(blob);let bounds:PixelBounds|null=null;
  for await(const frame of source.frames()){
   const context=frame.canvas.getContext('2d',{willReadFrequently:true})!;
   bounds=unionBounds(bounds,visibleBounds(context.getImageData(0,0,source.width,source.height).data,source.width,source.height));
   progress(Math.round((frame.index+1)/source.durations.length*30));
  }
  if(!bounds)throw new SlackExportError('empty');
  const rect=slackPlacement(bounds,fit),samples=slackSamples(source.durations),selected=new Set(samples.map(frame=>frame.sourceIndex));
  const context=output.getContext('2d',{willReadFrequently:true})!,frames:Uint8ClampedArray[]=[];
  context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';
  for await(const frame of source.frames()){
   if(!selected.has(frame.index))continue;
   context.clearRect(0,0,128,128);context.drawImage(frame.canvas,rect.sx,rect.sy,rect.sw,rect.sh,rect.dx,rect.dy,rect.dw,rect.dh);
   frames.push(context.getImageData(0,0,128,128).data);progress(30+Math.round(frames.length/samples.length*35));
  }
  let result:SlackExportResult|undefined;
  if(frames.length===1){const png=await output.convertToBlob({type:'image/png'});if(png.size>=SLACK_EXPORT_LIMITS.bytes)throw new SlackExportError('output');result={blob:png,extension:'png',frames:1,width:128,height:128};}
  else {
   // One small palette sample covers the entire loop. Quantizing every photo
   // frame independently is needlessly slow on phones and causes color flicker.
   const count=Math.min(32768,frames.length*128*128),paletteSample=new Uint8Array(count*4);
   for(let i=0;i<count;i++){const pixel=Math.floor(i*frames.length*128*128/count),frame=frames[Math.floor(pixel/(128*128))],at=pixel%(128*128)*4;if(frame[at+3]>=128)paletteSample.set(frame.subarray(at,at+4),i*4);}
   const attempted=new Set<string>();
   for(let pass=0;pass<SLACK_GIF_PASSES.length;pass++){
   const strategy=SLACK_GIF_PASSES[pass],plan=slackSamples(samples.map(frame=>frame.durationMs),strategy.frames);
   const key=`${strategy.colors}:${plan.map(row=>`${row.sourceIndex}/${row.durationMs}`).join(',')}`;if(attempted.has(key))continue;attempted.add(key);
   const palette=quantize(paletteSample,strategy.colors,{format:'rgb444'});
   const delays=gifCentisecondDelays(plan.map(frame=>frame.durationMs)),encoder=createGifFrameEncoder(128,128,source.repeat,{maxColors:strategy.colors,maxBytes:SLACK_EXPORT_LIMITS.bytes-1,format:'rgb444',palette});
   try{for(let i=0;i<plan.length;i++)encoder.add(frames[plan[i].sourceIndex].slice(),delays[i]);const gif=encoder.finish();result={blob:gif,extension:'gif',frames:plan.length,width:128,height:128};break;}
   catch(error){if(!(error instanceof GifExportError&&error.code==='output'))throw error;}
   progress(65+Math.round((pass+1)/SLACK_GIF_PASSES.length*33));
   }
  }
  if(!result)throw new SlackExportError('output');
  scope.postMessage({type:'result',result});
 }catch(error){const code:SlackExportErrorCode=error instanceof SlackExportError?error.code:error instanceof GifExportError&&error.code==='too-large'?'large':'invalid';scope.postMessage({type:'error',code});}
 finally{source?.dispose();output.width=output.height=0;}
};
