import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
import {parseGIF,decompressFrames} from 'gifuct-js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),nodeRequire=createRequire(import.meta.url),cache=new Map();
const sharp=nodeRequire('sharp');
function load(file){
 const absolute=path.resolve(root,file);if(cache.has(absolute))return cache.get(absolute).exports;
 const compiledModule={exports:{}};cache.set(absolute,compiledModule);
 const source=fs.readFileSync(absolute,'utf8').replaceAll('import.meta.url',JSON.stringify(pathToFileURL(absolute).href));
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports',code)(specifier=>specifier.startsWith('.')?load(path.resolve(path.dirname(absolute),specifier+(path.extname(specifier)?'':'.ts'))):nodeRequire(specifier),compiledModule,compiledModule.exports);return compiledModule.exports;
}
const core=load('lib/stickers/slack-export-core.ts'),{createGifFrameEncoder}=load('lib/stickers/gif-encoder.ts'),{exportSlackEmoji}=load('lib/stickers/slack-export.ts');
const oldHandler=globalThis.onmessage;load('lib/stickers/slack-export.worker.ts');const workerHandler=globalThis.onmessage;if(oldHandler===undefined)delete globalThis.onmessage;else globalThis.onmessage=oldHandler;
const pixels=(width,height,color=[0,0,0,0])=>new Uint8ClampedArray(Array.from({length:width*height},()=>color).flat());
function paint(data,width,x,y,w,h,color){for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)data.set(color,(j*width+i)*4);}

class RasterCanvas{
 _width=0;_height=0;data=new Uint8ClampedArray();
 constructor(width,height){this.width=width;this.height=height;}
 get width(){return this._width;}set width(value){this._width=value;this.data=new Uint8ClampedArray(value*this._height*4);}
 get height(){return this._height;}set height(value){this._height=value;this.data=new Uint8ClampedArray(this._width*value*4);}
 getContext(){const canvas=Object(this);return {
  fillStyle:'rgb(0,0,0)',
  clearRect(x,y,w,h){for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)if(i>=0&&j>=0&&i<canvas.width&&j<canvas.height)canvas.data.fill(0,(j*canvas.width+i)*4,(j*canvas.width+i)*4+4);},
  fillRect(x,y,w,h){const color=this.fillStyle.match(/[\d.]+/g).map(Number);paint(canvas.data,canvas.width,x,y,w,h,[...color.slice(0,3),255]);},
  getImageData(){return {data:canvas.data.slice(),width:canvas.width,height:canvas.height};},
  putImageData(image,x,y){for(let j=0;j<image.height;j++)for(let i=0;i<image.width;i++)canvas.data.set(image.data.subarray((j*image.width+i)*4,(j*image.width+i)*4+4),((j+y)*canvas.width+i+x)*4);},
  drawImage(source,...args){
   let sx=0,sy=0,sw=source.width,sh=source.height,dx,dy,dw=sw,dh=sh;
   if(args.length===2)[dx,dy]=args;else if(args.length===4)[dx,dy,dw,dh]=args;else [sx,sy,sw,sh,dx,dy,dw,dh]=args;
   for(let y=Math.max(0,Math.ceil(dy));y<Math.min(canvas.height,dy+dh);y++)for(let x=Math.max(0,Math.ceil(dx));x<Math.min(canvas.width,dx+dw);x++){
    const fromX=Math.min(source.width-1,Math.max(0,Math.floor(sx+(x+.5-dx)*sw/dw))),fromY=Math.min(source.height-1,Math.max(0,Math.floor(sy+(y+.5-dy)*sh/dh))),from=(fromY*source.width+fromX)*4,to=(y*canvas.width+x)*4;
    const alpha=source.data[from+3]/255,old=canvas.data[to+3]/255,total=alpha+old*(1-alpha);
    for(let c=0;c<3;c++)canvas.data[to+c]=total?Math.round((source.data[from+c]*alpha+canvas.data[to+c]*old*(1-alpha))/total):0;canvas.data[to+3]=Math.round(total*255);
   }
  },
 };}
 async convertToBlob(){return new Blob([await sharp(Buffer.from(this.data),{raw:{width:this.width,height:this.height,channels:4}}).png().toBuffer()],{type:'image/png'});}
}
async function fixture(t){
 const saved=new Map(['OffscreenCanvas','ImageData','createImageBitmap','postMessage'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));let live=0;
 for(const [key,value]of Object.entries({OffscreenCanvas:RasterCanvas,ImageData:class{constructor(data,width,height){Object.assign(this,{data,width,height});}},createImageBitmap:async blob=>{const {data,info}=await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw().toBuffer({resolveWithObject:true});live++;return {data,width:info.width,height:info.height,close(){live--;}};}}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
 t.after(()=>{assert.equal(live,0,'all decoded bitmaps are closed');for(const[key,descriptor]of saved){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
 return async(blob,fit='fill')=>{const messages=[];globalThis.postMessage=message=>messages.push(message);await workerHandler({data:{blob,fit}});const result=messages.find(message=>message.type==='result');if(!result)throw new Error(JSON.stringify(messages.at(-1)));return result.result;};
}
test('transparent bounds and square framing remove empty margins without stretching',()=>{
 const data=pixels(20,12);paint(data,20,5,3,10,6,[250,20,30,255]);data[3]=3;
 assert.deepEqual(core.visibleBounds(data,20,12),{x:5,y:3,width:10,height:6});assert.equal(core.visibleBounds(pixels(2,2),2,2),null);
 assert.deepEqual(core.slackPlacement({x:5,y:3,width:10,height:6},'fill'),{sx:7,sy:3,sw:6,sh:6,dx:0,dy:0,dw:128,dh:128});
 const fit=core.slackPlacement({x:5,y:3,width:10,height:6},'fit');assert.equal(fit.dw,128);assert.ok(Math.abs(fit.dh-76.8)<1e-10);
 assert.deepEqual(core.unionBounds({x:5,y:3,width:10,height:6},{x:1,y:2,width:2,height:2}),{x:1,y:2,width:14,height:7});
});
test('sampling caps frames at 50 while preserving loop duration, end states and long held frames',()=>{
 const plan=core.slackSamples(Array(90).fill(83));assert.equal(plan.length,50);assert.equal(plan[0].sourceIndex,0);assert.equal(plan.at(-1).sourceIndex,89);assert.equal(plan.reduce((sum,row)=>sum+row.durationMs,0),7470);
 assert.deepEqual(core.slackSamples([20,900,80]),[{sourceIndex:0,durationMs:20},{sourceIndex:1,durationMs:900},{sourceIndex:2,durationMs:80}]);
 assert.throws(()=>core.slackSamples([0]),/lire/);
});
test('static PNG export fills 128 square pixels and fit mode keeps the complete image with transparency',async t=>{
 const run=await fixture(t),data=pixels(64,64);paint(data,64,16,24,32,16,[240,20,30,255]);
 const input=await sharp(Buffer.from(data),{raw:{width:64,height:64,channels:4}}).png().toBuffer(),blob=new Blob([input],{type:'image/png'});
 const output=await run(blob);assert.equal(output.extension,'png');assert.ok(output.blob.size<128000);
 const decoded=await sharp(Buffer.from(await output.blob.arrayBuffer())).ensureAlpha().raw().toBuffer({resolveWithObject:true});assert.equal(decoded.info.width,128);assert.equal(decoded.info.height,128);assert.ok(decoded.data.every((value,index)=>index%4!==3||value===255));
 const fit=await run(blob,'fit'),fitPixels=await sharp(Buffer.from(await fit.blob.arrayBuffer())).ensureAlpha().raw().toBuffer();assert.equal(fitPixels[3],0);assert.equal(fitPixels[(64*128+64)*4+3],255);assert.deepEqual(Buffer.from(await blob.arrayBuffer()),input,'the source file is untouched');
});
test('animated GIF export is a real transparent GIF under the Slack limit with at most 50 frames',async t=>{
 const run=await fixture(t),encoder=createGifFrameEncoder(16,16,2);
 for(let i=0;i<76;i++){const data=pixels(16,16);paint(data,16,4,4,8,8,[i%2?0:255,0,i%2?255:0,255]);encoder.add(data,8);}
 const output=await run(encoder.finish()),bytes=new Uint8Array(await output.blob.arrayBuffer()),gif=parseGIF(bytes.buffer),frames=decompressFrames(gif,true);
 assert.equal(output.extension,'gif');assert.ok(bytes.length<128000);assert.equal(gif.lsd.width,128);assert.equal(gif.lsd.height,128);assert.equal(frames.length,50);assert.equal(frames.reduce((sum,row)=>sum+row.delay,0),6080);
 assert.ok(frames.every(frame=>frame.disposalType===2));assert.ok(frames[0].patch[0]>200);assert.ok(frames.at(-1).patch[2]>200);assert.equal(gif.frames.find(frame=>'application' in frame).application.blocks[1],2,'finite loops are retained');
});
test('GIF compression adapts to noisy frames instead of returning an oversized download',async t=>{
 const palette=Array.from({length:16},(_,i)=>[i*16,(i*48)%256,(i*80)%256]),run=await fixture(t),encoder=createGifFrameEncoder(128,128,0,{palette,maxColors:16,format:'rgb444'});let seed=123456;
 for(let f=0;f<28;f++){const data=pixels(128,128);for(let i=0;i<data.length;i+=4){seed=(Math.imul(seed,1664525)+1013904223)|0;data.set([...palette[seed>>>28],255],i);}encoder.add(data,10);}
 const output=await run(encoder.finish()),gif=parseGIF(await output.blob.arrayBuffer()),frames=decompressFrames(gif,true);assert.ok(output.blob.size<128000);assert.ok(frames.length>=2&&frames.length<28);assert.equal(frames.reduce((sum,row)=>sum+row.delay,0),2800);
});
test('a saved animated WebP becomes a real GIF with transparent corners, opaque black and the original loop',async t=>{
 const run=await fixture(t),{muxWebp}=load('lib/stickers/webp-mux.ts'),source=[];
 for(const [color,duration]of [[[255,0,0,255],120],[[0,0,255,255],180]]){const data=pixels(512,512);paint(data,512,128,128,256,256,color);paint(data,512,128,128,32,32,[0,0,0,0]);paint(data,512,240,240,32,32,[0,0,0,255]);source.push({bytes:new Uint8Array(await sharp(Buffer.from(data),{raw:{width:512,height:512,channels:4}}).webp({lossless:true}).toBuffer()),duration});}
 const output=await run(muxWebp(source,{loopCount:2})),gif=parseGIF(await output.blob.arrayBuffer()),frames=decompressFrames(gif,true);
 assert.equal(output.extension,'gif');assert.ok(output.blob.size<128000);assert.equal(frames.length,2);assert.equal(frames[0].patch[3],0);assert.deepEqual(Array.from(frames[0].patch.subarray((64*128+64)*4,(64*128+64)*4+4)),[0,0,0,255]);assert.ok(frames[0].patch[(16*128+16)*4]>200);assert.ok(frames[1].patch[(16*128+16)*4+2]>200);assert.equal(frames.reduce((sum,row)=>sum+row.delay,0),300);assert.equal(gif.frames.find(frame=>'application' in frame).application.blocks[1],1);
});
test('fit mode uses one shared crop for moving content rather than recentering each frame',async t=>{
 const run=await fixture(t),encoder=createGifFrameEncoder(64,32);
 for(const x of [8,48]){const data=pixels(64,32);paint(data,64,x,8,8,8,[255,0,0,255]);encoder.add(data,20);}
 const output=await run(encoder.finish(),'fit'),frames=decompressFrames(parseGIF(await output.blob.arrayBuffer()),true);
 const a=core.visibleBounds(frames[0].patch,128,128),b=core.visibleBounds(frames[1].patch,128,128);assert.ok(a.x<b.x);assert.equal(a.width,b.width);assert.equal(a.y,b.y);
});
test('entirely transparent inputs produce a clear error rather than an empty file',async t=>{
 const run=await fixture(t),bytes=await sharp(Buffer.from(pixels(8,8)),{raw:{width:8,height:8,channels:4}}).png().toBuffer();await assert.rejects(run(new Blob([bytes],{type:'image/png'})),/empty/);
});
test('worker API validates the Slack budget, runs lazily and terminates on cancellation',async t=>{
 const saved=new Map(['Worker','OffscreenCanvas'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));let starts=0,terminations=0,current;
 class FakeWorker{constructor(){starts++;current=Object(this);}postMessage(){queueMicrotask(()=>{this.onmessage?.({data:{type:'progress',percent:70}});this.onmessage?.({data:{type:'progress',percent:20}});});}terminate(){terminations++;}}
 Object.defineProperty(globalThis,'Worker',{configurable:true,value:FakeWorker});Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:RasterCanvas});t.after(()=>{for(const[key,value]of saved){if(value)Object.defineProperty(globalThis,key,value);else delete globalThis[key];}});
 const before=new AbortController();before.abort();await assert.rejects(exportSlackEmoji(new Blob(['a']),{signal:before.signal}),{name:'AbortError'});assert.equal(starts,0);
 const progress=[],controller=new AbortController(),pending=exportSlackEmoji(new Blob(['a']),{signal:controller.signal,onProgress:value=>progress.push(value)});await Promise.resolve();assert.deepEqual(progress,[0,70,70]);await assert.rejects(exportSlackEmoji(new Blob(['a'])),/déjà/);controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(terminations,1);
 const invalid=exportSlackEmoji(new Blob(['a']));current.onmessage({data:{type:'result',result:{blob:new Blob([new Uint8Array(128000)],{type:'image/png'}),extension:'png',width:128,height:128,frames:1}}});await assert.rejects(invalid,/lire/);assert.equal(terminations,2);
 const valid=exportSlackEmoji(new Blob(['a']));current.onmessage({data:{type:'result',result:{blob:new Blob(['valid'],{type:'image/png'}),extension:'png',width:128,height:128,frames:1}}});assert.equal((await valid).extension,'png');assert.equal(terminations,3);
});
