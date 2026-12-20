import test, {after, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {IDBFactory} from 'fake-indexeddb';
import ts from 'typescript';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cache=new Map(),nodeRequire=createRequire(import.meta.url);
function loadTS(file){
 const absolute=path.resolve(root,file);
 if(cache.has(absolute))return cache.get(absolute).exports;
 const loaded={exports:{}};cache.set(absolute,loaded);
 const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const require=specifier=>specifier.startsWith('.')?loadTS(path.resolve(path.dirname(absolute),specifier+(path.extname(specifier)?'':'.ts'))):nodeRequire(specifier);
 new Function('require','module','exports',code)(require,loaded,loaded.exports);return loaded.exports;
}
const store=loadTS('lib/stickers/store.ts'),{ownMessage}=loadTS('lib/stickers/errors.ts');
const factory=new IDBFactory();
const originalDatabase=Object.getOwnPropertyDescriptor(globalThis,'indexedDB'),originalVendor=Object.getOwnPropertyDescriptor(globalThis.navigator,'vendor'),originalRead=Blob.prototype.arrayBuffer;
Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:factory});
let vendor='Google Inc.';
Object.defineProperty(globalThis.navigator,'vendor',{configurable:true,get:()=>vendor});

// What Safari does: a Blob read from IndexedDB lives in the files of its record,
// and those files are deleted when the record is written again.
let writes=0;const readAt=new WeakMap();
function mark(value){
 if(value instanceof Blob)readAt.set(value,writes);
 else if(Array.isArray(value))value.forEach(mark);
 else if(value&&typeof value==='object')Object.values(value).forEach(mark);
}
const probe=await new Promise((resolve,reject)=>{const request=factory.open('safari-probe',1);request.onupgradeneeded=()=>request.result.createObjectStore('probe');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
const records=Object.getPrototypeOf(probe.transaction('probe').objectStore('probe')),{get,put}=records;probe.close();
records.get=function(...args){const request=get.apply(this,args);request.addEventListener('success',()=>mark(request.result));return request;};
records.put=function(...args){const request=put.apply(this,args);writes++;return request;};
Blob.prototype.arrayBuffer=function(){return readAt.has(this)&&readAt.get(this)!==writes?Promise.reject(new DOMException('The object can not be found here.','NotFoundError')):originalRead.call(this);};
after(async()=>{
 await store.clearLocalData();records.get=get;records.put=put;Blob.prototype.arrayBuffer=originalRead;
 if(originalVendor)Object.defineProperty(globalThis.navigator,'vendor',originalVendor);else delete globalThis.navigator.vendor;
 if(originalDatabase)Object.defineProperty(globalThis,'indexedDB',originalDatabase);else delete globalThis.indexedDB;
});
beforeEach(async()=>{vendor='Google Inc.';await store.clearLocalData();});

function wav({duration=.25,rate=48000,channels=2}={}){
 const frames=Math.round(duration*rate),bytes=new Uint8Array(44+frames*channels*2),view=new DataView(bytes.buffer);
 const text=(offset,value)=>{for(let i=0;i<value.length;i++)bytes[offset+i]=value.charCodeAt(i);};
 text(0,'RIFF');view.setUint32(4,bytes.length-8,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);view.setUint32(24,rate,true);view.setUint32(28,rate*channels*2,true);view.setUint16(32,channels*2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,frames*channels*2,true);
 return bytes;
}
const collection=()=>({version:1,packs:[],starterMemesVersion:1,stickers:[{id:'with-sound',name:'Bain',packId:'',kind:'animated',mime:'image/webp',blob:new Blob(['visual-bytes'],{type:'image/webp'}),favorite:false,createdAt:1,isSticker:true,sound:{blob:new Blob([wav()],{type:'audio/wav'}),duration:.25,name:'Son'}}]});
const favourite=value=>({...value,stickers:value.stickers.map(sticker=>({...sticker,favorite:!sticker.favorite}))});

test('without the copy, a collection read on Safari cannot be saved twice', async()=>{
 await store.saveCollection(collection());
 let current=await store.loadCollection();
 await store.saveCollection(current=favourite(current));
 // The record was replaced: the Blobs read from it are gone, and the next save cannot check the sound.
 const failure=await store.saveCollection(favourite(current)).then(()=>null,error=>error);
 assert.equal(failure?.name,'NotFoundError');
 assert.equal(failure.message,'The object can not be found here.');
 // That text is the browser's, in English, and means nothing to the person: it is never shown.
 assert.equal(ownMessage(failure,'Une erreur est survenue.'),'Une erreur est survenue.');
});

test('on Safari the collection is read into Blobs of its own, which survive every save', async()=>{
 vendor='Apple Computer, Inc.';
 await store.saveCollection(collection());
 let current=await store.loadCollection();
 for(let save=0;save<4;save++)await store.saveCollection(current=favourite(current));
 assert.equal(Buffer.from(await current.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
 assert.equal((await current.stickers[0].sound.blob.arrayBuffer()).byteLength,wav().length);
 assert.equal(current.stickers[0].sound.blob.type,'audio/wav');
 // What was saved last is what the next visit reads.
 const again=await store.loadCollection();
 assert.equal(again.stickers[0].favorite,current.stickers[0].favorite);
 assert.equal(Buffer.from(await again.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
});

test('copying keeps everything else, File names included, and leaves an unreadable Blob in place', async()=>{
 const file=new File(['abc'],'photo.png',{type:'image/png',lastModified:42}),gone=new Blob(['x'],{type:'audio/wav'});
 readAt.set(gone,-1);
 const source={version:1,list:[{id:'a',blob:new Blob(['one'],{type:'image/webp'}),nested:{file,count:3,none:null}}],gone,when:new Date(5)};
 const copy=await store.ownBlobs(source);
 assert.notEqual(copy.list[0].blob,source.list[0].blob);
 assert.equal(copy.list[0].blob.type,'image/webp');
 assert.equal(Buffer.from(await copy.list[0].blob.arrayBuffer()).toString(),'one');
 assert.ok(copy.list[0].nested.file instanceof File);
 assert.deepEqual([copy.list[0].nested.file.name,copy.list[0].nested.file.type,copy.list[0].nested.file.lastModified],['photo.png','image/png',42]);
 assert.deepEqual([copy.version,copy.list[0].id,copy.list[0].nested.count,copy.list[0].nested.none],[1,'a',3,null]);
 assert.equal(copy.gone,gone);
 assert.equal(copy.when,source.when);
});

test('only errors written by the app reach the screen', ()=>{
 class ExportError extends Error{}
 assert.equal(ownMessage(new Error('Ce pack est plein. Choisis un autre pack.'),'x'),'Ce pack est plein. Choisis un autre pack.');
 assert.equal(ownMessage(new ExportError('Sauvegarde interrompue.'),'x'),'Sauvegarde interrompue.');
 for(const raw of [new DOMException('The object can not be found here.','NotFoundError'),new TypeError('Load failed'),new RangeError('Maximum call stack size exceeded'),new Error(''),'text',null,undefined,{message:'object'}])assert.equal(ownMessage(raw,'Une erreur est survenue.'),'Une erreur est survenue.');
});
