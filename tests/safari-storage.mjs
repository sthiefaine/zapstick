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
let writes=0,privateWindow=false,blobsWritten=0;const readAt=new WeakMap();
function holdsBlob(value){return value instanceof Blob||(Array.isArray(value)?value.some(holdsBlob):!!value&&typeof value==='object'&&!(value instanceof ArrayBuffer)&&Object.values(value).some(holdsBlob));}
function mark(value){
 if(value instanceof Blob)readAt.set(value,writes);
 else if(Array.isArray(value))value.forEach(mark);
 else if(value&&typeof value==='object')Object.values(value).forEach(mark);
}
const probe=await new Promise((resolve,reject)=>{const request=factory.open('safari-probe',1);request.onupgradeneeded=()=>request.result.createObjectStore('probe');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
const records=Object.getPrototypeOf(probe.transaction('probe').objectStore('probe')),{get,put}=records;probe.close();
records.get=function(...args){const request=get.apply(this,args);request.addEventListener('success',()=>mark(request.result));return request;};
records.put=function(...args){
 if(holdsBlob(args[0])){blobsWritten++;if(privateWindow)throw new DOMException('Error preparing Blob/File data to be stored in object store','UnknownError');}
 const request=put.apply(this,args);writes++;return request;
};
Blob.prototype.arrayBuffer=function(){return readAt.has(this)&&readAt.get(this)!==writes?Promise.reject(new DOMException('The object can not be found here.','NotFoundError')):originalRead.call(this);};
after(async()=>{
 await store.clearLocalData();records.get=get;records.put=put;Blob.prototype.arrayBuffer=originalRead;
 if(originalVendor)Object.defineProperty(globalThis.navigator,'vendor',originalVendor);else delete globalThis.navigator.vendor;
 if(originalDatabase)Object.defineProperty(globalThis,'indexedDB',originalDatabase);else delete globalThis.indexedDB;
});
beforeEach(async()=>{vendor='Google Inc.';privateWindow=false;await store.clearLocalData();blobsWritten=0;});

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

test('on Safari the media are stored as bytes and read into Blobs of the page, which survive every save', async()=>{
 vendor='Apple Computer, Inc.';
 await store.saveCollection(collection());
 let current=await store.loadCollection();
 for(let save=0;save<4;save++)await store.saveCollection(current=favourite(current));
 assert.equal(blobsWritten,0,'no Blob ever reaches the database');
 assert.ok(current.stickers[0].blob instanceof Blob);
 assert.equal(current.stickers[0].blob.type,'image/webp');
 assert.equal(Buffer.from(await current.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
 assert.equal((await current.stickers[0].sound.blob.arrayBuffer()).byteLength,wav().length);
 assert.equal(current.stickers[0].sound.blob.type,'audio/wav');
 // What was saved last is what the next visit reads.
 const again=await store.loadCollection();
 assert.equal(again.stickers[0].favorite,current.stickers[0].favorite);
 assert.equal(Buffer.from(await again.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
});

test('a private Safari window, which refuses any Blob, saves and reads the collection and the sound library', async()=>{
 privateWindow=true;
 // With Blobs, as other engines store them, nothing can be saved in that window.
 await assert.rejects(store.saveCollection(collection()));
 blobsWritten=0;vendor='Apple Computer, Inc.';
 await store.saveCollection(collection());
 const loaded=await store.loadCollection();
 assert.equal(Buffer.from(await loaded.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
 const track={id:'t1',name:'Clap',blob:new Blob([wav()],{type:'audio/wav'}),duration:.25,createdAt:1,hash:'a'.repeat(64)};
 const added=await store.updateAudioLibraryRecords(current=>[...current,track]);
 assert.equal(added.length,1);
 await store.updateAudioLibraryRecords(current=>{assert.ok(current[0].blob instanceof Blob,'the update sees Blobs, not stored bytes');return [...current,{...track,id:'t2',name:'Boum'}];});
 const library=await store.readAudioLibraryRecords();
 assert.deepEqual(library.map(entry=>entry.name),['Clap','Boum']);
 assert.equal((await library[1].blob.arrayBuffer()).byteLength,wav().length);
 await store.commitSynchronizedWorkspace({...collection(),audioLibrary:[track]},{baseline:'journal',media:new Blob(['j'])});
 assert.equal((await store.readAudioLibraryRecords()).length,1);
 assert.equal(await (await store.readSyncRecord('sync-journal')).media.text(),'j');
 await store.writeSyncRecord('sync-pairing',{token:'x'});
 assert.deepEqual(await store.readSyncRecord('sync-pairing'),{token:'x'});
 assert.equal(blobsWritten,0);
});

test('a collection saved with Blobs by an earlier version is copied out on Safari, then stored as bytes', async()=>{
 await store.saveCollection(collection());
 assert.equal(blobsWritten,1);
 vendor='Apple Computer, Inc.';
 let current=await store.loadCollection();
 await store.saveCollection(current=favourite(current));
 await store.saveCollection(current=favourite(current));
 assert.equal(blobsWritten,1,'nothing but the old record held a Blob');
 assert.equal(Buffer.from(await current.stickers[0].blob.arrayBuffer()).toString(),'visual-bytes');
 assert.equal((await current.stickers[0].sound.blob.arrayBuffer()).byteLength,wav().length);
});

test('bytes and Blobs convert both ways, File names included; an unreadable Blob is left in place on reading and fails a save', async()=>{
 const file=new File(['abc'],'photo.png',{type:'image/png',lastModified:42}),gone=new Blob(['x'],{type:'audio/wav'});
 const source={version:1,list:[{id:'a',blob:new Blob(['one'],{type:'image/webp'}),nested:{file,count:3,none:null}}],when:new Date(5)};
 const packed=await store.packBlobs(source);
 assert.equal(holdsBlob(packed),false);
 assert.deepEqual([packed.list[0].blob.zapstickBlob,packed.list[0].blob.type,Buffer.from(packed.list[0].blob.bytes).toString()],[1,'image/webp','one']);
 const back=await store.unpackBlobs(packed);
 assert.equal(Buffer.from(await back.list[0].blob.arrayBuffer()).toString(),'one');
 assert.ok(back.list[0].nested.file instanceof File);
 assert.deepEqual([back.list[0].nested.file.name,back.list[0].nested.file.type,back.list[0].nested.file.lastModified,await back.list[0].nested.file.text()],['photo.png','image/png',42,'abc']);
 assert.deepEqual([back.version,back.list[0].id,back.list[0].nested.count,back.list[0].nested.none],[1,'a',3,null]);
 assert.equal(back.when,source.when);
 // A Blob left by an earlier version: kept as it is unless a copy is asked for, and kept when it cannot be read.
 const legacy={blob:source.list[0].blob,gone};
 assert.equal((await store.unpackBlobs(legacy)).blob,legacy.blob);
 readAt.set(gone,-1);
 const owned=await store.unpackBlobs(legacy,true);
 assert.notEqual(owned.blob,legacy.blob);
 assert.equal(await owned.blob.text(),'one');
 assert.equal(owned.gone,gone);
 await assert.rejects(store.packBlobs({gone}),{name:'NotFoundError'});
});

test('only errors written by the app reach the screen', ()=>{
 class ExportError extends Error{}
 assert.equal(ownMessage(new Error('Ce pack est plein. Choisis un autre pack.'),'x'),'Ce pack est plein. Choisis un autre pack.');
 assert.equal(ownMessage(new ExportError('Sauvegarde interrompue.'),'x'),'Sauvegarde interrompue.');
 for(const raw of [new DOMException('The object can not be found here.','NotFoundError'),new TypeError('Load failed'),new RangeError('Maximum call stack size exceeded'),new Error(''),'text',null,undefined,{message:'object'}])assert.equal(ownMessage(raw,'Une erreur est survenue.'),'Une erreur est survenue.');
});
