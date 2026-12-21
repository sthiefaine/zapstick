import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {PhoneVideo,frameRed,virtualTime} from './support/phone-video.mjs';
const require=createRequire(import.meta.url),root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cache=new Map();
function loadTS(file){const absolute=path.resolve(root,file);if(cache.has(absolute))return cache.get(absolute).exports;const loaded={exports:{}};cache.set(absolute,loaded);const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const localRequire=specifier=>specifier.startsWith('.')?loadTS(path.resolve(path.dirname(absolute),specifier+(path.extname(specifier)?'':'.ts'))):require(specifier);new Function('require','module','exports',code)(localRequire,loaded,loaded.exports);return loaded.exports;}
// Only what the previous code exported as well: these tests also run against it, to show where it stopped.
const {loadVideo,seek}=loadTS('lib/stickers/convert.ts'),{createAnimationPreview}=loadTS('lib/stickers/animation-preview.ts');
const frames=()=>loadTS('lib/stickers/video-frames.ts');

/** One pixel is enough: what matters is whether the video gave a frame, and which one. */
class Canvas{
 width=300;height=150;pixel=[0,0,0,0];
 getContext(){return(canvas=>({clearRect(){canvas.pixel=[0,0,0,0];},drawImage(source){canvas.pixel=source.pixel();},getImageData(x,y,width,height){const data=new Uint8ClampedArray(width*height*4);for(let i=0;i<width*height;i++)data.set(canvas.pixel,i*4);return{data,width,height};}}))(this);}
 toDataURL(){return this.pixel.join(',');}
}
function page(video){
 const original=globalThis.document,body={children:[],appendChild(node){node.isConnected=true;this.children.push(node);}};
 globalThis.document={body,createElement(type){if(type==='canvas')return new Canvas();assert.equal(type,'video');return video;}};
 return{body,restore(){globalThis.document=original;}};
}
const draw=video=>{const canvas=new Canvas();canvas.getContext().drawImage(video);return canvas.pixel;};
const released=video=>{assert.equal(video.src,'');assert.equal(video.listenerCount,0);assert.equal(video.isConnected,false);assert.equal(video.readyState,0);};

test('the phone model keeps the two silences the previous code waited on: no `loadeddata` by itself, no `seeked` at the current time',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo(),heard=[];
 for(const type of ['loadedmetadata','loadeddata','seeked'])video.addEventListener(type,()=>heard.push(type));
 video.muted=true;video.playsInline=true;video.preload='auto';video.src='blob:phone';
 await clock.advance(10000);
 assert.deepEqual(heard,['loadedmetadata']);assert.equal(video.readyState,1);assert.deepEqual(draw(video),[0,0,0,0],'a canvas has nothing to draw');
 // The seek that loads the data is dropped: nothing was seekable yet.
 video.currentTime=1;await clock.advance(1000);
 assert.deepEqual(heard,['loadedmetadata','loadeddata']);assert.equal(video.currentTime,0);
 video.currentTime=0;await clock.advance(10000);
 assert.ok(!heard.includes('seeked'));
 video.currentTime=1;await clock.advance(100);
 assert.equal(heard.at(-1),'seeked');assert.equal(draw(video)[0],frameRed(1,2));
});

const phones=[
 ['an iPhone',{},1000],
 ['an iPhone in Low Power Mode, where play() is refused',{lowPower:true},1000],
 ['an iPhone that loads on an explicit load()',{loadPrepares:true},200],
 ['a phone that only loads once played',{seekPrepares:false},1000],
 ['a phone without even metadata before playback',{needsPlay:true},2000],
 ['a phone that reports data before it knows the dimensions',{lateSize:true},1000],
 ['a phone whose first frame is reported before a canvas can draw it',{paintDelay:400},1500],
 ['a phone that only decodes a video placed in the page',{needsPage:true},4000],
 ['an older iPhone without requestVideoFrameCallback',{frameCallbacks:'none'},1000],
 ['a Safari that preloads, but feeds canvases only from the first drawing on',{preloads:true,paintDelay:300},600],
];
for(const [name,options,within] of phones)test(`a video opens with a drawable first frame on ${name}`,async context=>{
 const clock=virtualTime(context),video=new PhoneVideo(options),env=page(video);
 try{
  const {value,elapsed}=await clock.run(loadVideo('blob:phone'));
  assert.equal(value,video);assert.ok(elapsed<=within,`${elapsed} ms`);
  assert.ok(video.readyState>=2);assert.equal(video.videoWidth,640);assert.equal(video.duration,2);assert.equal(video.paused,true);
  assert.equal(draw(video)[3],255,'the first frame reaches a canvas');
  // Read by the iOS versions that ignore the properties.
  assert.equal(video.muted,true);assert.equal(video.playsInline,true);for(const attribute of ['muted','playsinline','webkit-playsinline'])assert.ok(video.attributes.has(attribute),attribute);
  assert.ok(video.loads>=1,'load() is called');assert.equal(video.isConnected,!!options.needsPage);
  // Exact positions: the start first, where a phone that was played reports to be already, then forwards, backwards and twice the same.
  for(const time of [0,1.5,.5,.5,0,1.99]){const sought=await clock.run(seek(video,time));assert.ok(sought.elapsed<=400,`${sought.elapsed} ms`);assert.equal(video.currentTime,time);assert.equal(draw(video)[0],frameRed(time,2));}
  frames().closeVideo(video);released(video);
 }finally{env.restore();}
});

test('a desktop browser is read as before: no playback, no extra seek, nothing put in the page',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({preloads:true}),env=page(video);
 try{
  const {elapsed}=await clock.run(loadVideo('blob:desktop'));
  assert.ok(elapsed<=100,`${elapsed} ms`);assert.equal(video.plays,0);assert.equal(video.seeks,0);assert.equal(video.pauses,0);assert.equal(env.body.children.length,0);assert.equal(video.frameRequest,0);
  for(const time of [1,0]){const sought=await clock.run(seek(video,time));assert.ok(sought.elapsed<=30,`${sought.elapsed} ms`);}
  assert.equal(video.seeks,2);assert.equal(video.frameRequest,0);
 }finally{env.restore();}
});

test('the timeline of a video is built on a phone: eight thumbnails, each showing its own moment',async context=>{
 for(const options of [{},{lowPower:true},{frameDelay:30},{lateSize:true,paintDelay:200}]){
  const clock=virtualTime(context),video=new PhoneVideo(options),env=page(video);
  try{
   const {value,elapsed}=await clock.run(createAnimationPreview(new Blob(['video'],{type:'video/mp4'}),new AbortController().signal));
   assert.ok(elapsed<=2500,`${elapsed} ms`);assert.equal(value.duration,2);assert.equal(value.thumbnails.length,8);
   assert.deepEqual(value.thumbnails.map(thumbnail=>thumbnail.split(',').map(Number)[0]),[0,1,2,3,4,5,6,7].map(index=>frameRed(Math.min(1.99,2*index/7),2)),JSON.stringify(options));
   assert.ok(value.thumbnails.every(thumbnail=>thumbnail.endsWith(',255')),'no thumbnail is empty');
   released(video);
  }finally{env.restore();context.mock.timers.reset();}
 }
});

test('a seek is not believed before its frame is announced, where the phone announces frames',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({frameDelay:30}),env=page(video);
 try{
  await clock.run(loadVideo('blob:phone'));
  for(const time of [1,.25,1.75]){await clock.run(seek(video,time));assert.equal(draw(video)[0],frameRed(time,2),`frame at ${time}`);}
 }finally{env.restore();}
});

test('a phone that announces no frame costs one short wait, not one per seek',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({frameCallbacks:'silent'}),env=page(video);
 try{
  // The wait is spent on the seek that ends the opening.
  const opened=await clock.run(loadVideo('blob:phone')),requested=video.frameRequest;
  assert.ok(opened.elapsed<=500,`${opened.elapsed} ms`);assert.equal(requested,1);assert.equal(video.frameRequests.size,0,'the unanswered request is cancelled');
  for(const time of [1,.5,1.5,.25]){const next=await clock.run(seek(video,time));assert.ok(next.elapsed<=30,`${next.elapsed} ms`);}
  assert.equal(video.frameRequest,requested,'not asked again');
 }finally{env.restore();}
});

test('a seek too short to move the video ends without the event that never comes',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({timeScale:1/600}),env=page(video);
 try{
  await clock.run(loadVideo('blob:phone'));await clock.run(seek(video,1));
  const sought=await clock.run(seek(video,1.0012));
  assert.ok(sought.elapsed<=100,`${sought.elapsed} ms`);assert.equal(video.currentTime,1);assert.equal(video.listenerCount,0);
 }finally{env.restore();}
});

test('a seek the phone dropped is made again, and one that never ends is given up',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo(),env=page(video);
 try{
  await clock.run(loadVideo('blob:phone'));video.options.dropSeeks=1;
  const sought=await clock.run(seek(video,1.2));
  assert.ok(sought.elapsed<=400,`${sought.elapsed} ms`);assert.equal(video.currentTime,1.2);assert.equal(draw(video)[0],frameRed(1.2,2));
  video.options.stuckSeeks=true;
  const stuck=seek(video,.3),expired=assert.rejects(stuck,/La lecture vidéo prend trop de temps\./);await clock.advance(8010);await expired;
  assert.equal(video.listenerCount,0);assert.equal(video.frameRequests.size,0);
 }finally{env.restore();}
});

test('a video that never gets a frame is given up after ten seconds and released',async context=>{
 for(const options of [{lowPower:true,seekPrepares:false},{needsPlay:true,lowPower:true}]){
  const clock=virtualTime(context),video=new PhoneVideo(options),env=page(video);
  try{
   const opening=loadVideo('blob:phone'),expired=assert.rejects(opening,/La lecture vidéo prend trop de temps\./);
   await clock.advance(9990);assert.ok(video.src,'still trying');await clock.advance(20);await expired;
   // Everything was tried on the way: the seek, playback, then the same with the video in the page.
   assert.equal(video.plays,2);assert.equal(env.body.children.length,1);released(video);
  }finally{env.restore();context.mock.timers.reset();}
 }
});

test('an opening whose first seek never ends is given up too, within the same ten seconds',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({stuckSeeks:true}),env=page(video);
 try{
  const opening=loadVideo('blob:phone'),expired=assert.rejects(opening,/La lecture vidéo prend trop de temps\./);
  await clock.advance(8000);assert.ok(video.src,'still trying');await clock.advance(2010);await expired;released(video);
 }finally{env.restore();}
});

test('a sound track without a picture and an unreadable file are reported for what they are',async context=>{
 const clock=virtualTime(context),silent=new PhoneVideo({soundOnly:true}),env=page(silent);
 try{
  const opening=loadVideo('blob:sound'),refused=assert.rejects(opening,/Cette vidéo ne peut pas être décodée par ton navigateur\./);await clock.advance(2200);await refused;released(silent);
 }finally{env.restore();}
 for(const [open,message] of [[()=>loadVideo('blob:broken'),/Cette vidéo ne peut pas être décodée par ton navigateur\./],[()=>createAnimationPreview(new Blob(['video'],{type:'video/mp4'}),new AbortController().signal),/Cette vidéo ne peut pas être lue\./]]){
  const broken=new PhoneVideo({broken:true}),page2=page(broken);
  try{const refused=assert.rejects(open(),message);await clock.advance(100);await refused;released(broken);}finally{page2.restore();}
 }
});

test('cancelling stops the opening and a seek at once, and leaves nothing behind',async context=>{
 const clock=virtualTime(context),video=new PhoneVideo({needsPage:true}),env=page(video);
 try{
  const controller=new AbortController(),opening=loadVideo('blob:phone',controller.signal),cancelled=assert.rejects(opening,{name:'AbortError'});
  // Late enough for the video to have been put in the page.
  await clock.advance(2800);assert.equal(video.isConnected,true);controller.abort();await cancelled;released(video);
  await assert.rejects(loadVideo('blob:phone',AbortSignal.abort(new Error('stopped'))),/stopped/);
  const second=new PhoneVideo();env.restore();const other=page(second);
  try{
   await clock.run(loadVideo('blob:phone'));second.options.stuckSeeks=true;
   const stop=new AbortController(),seeking=seek(second,1,stop.signal),interrupted=assert.rejects(seeking,{name:'AbortError'}),pauses=second.pauses;
   await clock.advance(500);stop.abort();await interrupted;assert.equal(second.listenerCount,0);assert.ok(second.pauses>pauses);
  }finally{other.restore();}
 }finally{env.restore();}
});
