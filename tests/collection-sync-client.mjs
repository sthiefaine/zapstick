import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import ts from 'typescript';
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const load=(source,modules={},browserGlobals={})=>{const compiledModule={exports:{}};new Function('require','module','exports',...Object.keys(browserGlobals),compile(source))(name=>{if(!(name in modules))throw new Error('Unmocked import: '+name);return modules[name];},compiledModule,compiledModule.exports,...Object.values(browserGlobals));return compiledModule.exports;};
const protocol=load(await readFile(new URL('../lib/stickers/sync-protocol.ts',import.meta.url),'utf8'));
const clientSource=await readFile(new URL('../lib/stickers/sync-client.ts',import.meta.url),'utf8');
const serverSource=ts.transpileModule(await readFile(new URL('../lib/server/collection-sync.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {createCollectionSyncHandler}=await import('data:text/javascript;base64,'+Buffer.from(serverSource).toString('base64'));
const media=(id,extra={})=>({id,name:id,packId:'',kind:'static',mime:'image/png',data:'data:image/png;base64,YQ==',favorite:false,createdAt:1,isSticker:true,...extra});
const collection=stickers=>({version:1,starterMemesVersion:1,stickers,packs:[],folders:[]});
async function until(condition){const deadline=Date.now()+5000;while(!condition()){if(Date.now()>deadline)assert.fail('Timed out waiting for cross-device sync');await new Promise(r=>setTimeout(r,10));}}
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'zapstick-sync-client-')),clients=[],saved=new Map(['window','document','navigator','location','history'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 const window=new EventTarget(),document=new EventTarget();document.visibilityState='hidden';
 for(const [key,value] of Object.entries({window,document,navigator:{userAgent:'Test PC',onLine:true},location:{href:'https://zapstick.test/fr',pathname:'/fr',origin:'https://zapstick.test'},history:{state:null,replaceState(){}}}))Object.defineProperty(globalThis,key,{configurable:true,value});
 const env={SITE_URL:'https://zapstick.test',ZAPSTICK_SYNC_ENABLED:'true',ZAPSTICK_SYNC_DIR:root},server=createCollectionSyncHandler({env:()=>env});
 const requests=[];let beforePut,afterWrite,networkError,statusResponse;
 const transport=async(path,options)=>{requests.push({path,options});if(networkError)throw networkError;if(path==='/api/sync/status'&&statusResponse)return statusResponse();if(options.method==='PUT'&&beforePut){const fn=beforePut;beforePut=undefined;await fn();}return server(new Request('https://zapstick.test'+path,{...options,headers:{...options.headers,Origin:env.SITE_URL}}));};
 const device=(initial,sharedRecords,browserGlobals={},useDefaultFetch=false)=>{
  let local=structuredClone(initial),commits=0,disabled=false;const records=sharedRecords??new Map();
  const store={readSyncRecord:async key=>structuredClone(records.get(key)),writeSyncRecord:async(key,value)=>{if(value===undefined)records.delete(key);else records.set(key,structuredClone(value));if(afterWrite){const fn=afterWrite;afterWrite=undefined;await fn(key,value);}},createBackup:async value=>new Blob([JSON.stringify({...value,audioLibrary:[]})],{type:'application/json'}),restore:async file=>JSON.parse(await file.text()),commitSynchronizedWorkspace:async(value,journal)=>{commits++;records.set('disk',structuredClone(value));records.set('sync-journal',structuredClone(journal));}};
  const {CollectionSyncClient}=load(clientSource,{'./store':store,'./audio-library':{loadAudioLibrary:async()=>[],AUDIO_LIBRARY_CHANGED:'audio-changed'},'./sync-protocol':protocol},browserGlobals);
  const client=new CollectionSyncClient({getCollection:()=>local,beforeRead:async()=>{},apply:value=>{local=value;},disabled:()=>disabled},useDefaultFetch?undefined:transport);clients.push(client);
  return {client,records,get:()=>local,set:value=>{local=value;},commits:()=>commits,disable:value=>{disabled=value;}};
 };
 t.after(async()=>{for(const c of clients)c.stop();for(const [key,value] of saved){if(value)Object.defineProperty(globalThis,key,value);else delete globalThis[key];}await rm(root,{recursive:true,force:true});});
 return {device,requests,document,transport,beforePut:fn=>{beforePut=fn;},afterWrite:fn=>{afterWrite=fn;},networkError:value=>{networkError=value;},statusResponse:value=>{statusResponse=value;}};
}
test('real pairing, client-side encryption, two-way merge, offline edit, recovery and revoke',async t=>{
 const f=await setup(t),phone=f.device(collection([media('phone')])),pc=f.device(collection([media('pc')]));
 await pc.client.start();assert.equal(f.requests.filter(r=>r.options.method==='PUT').length,0,'opening settings never uploads the collection');
 await pc.client.createPair();const pair=pc.client.getSnapshot().pair;assert.ok(pair.url.includes('#link='));assert.ok(!pair.url.includes(pair.token));
 Object.defineProperty(globalThis,'location',{configurable:true,value:{href:pair.url,pathname:'/fr',origin:'https://zapstick.test'}});
 await phone.client.start();assert.ok(phone.client.getSnapshot().incoming);assert.equal(f.requests.filter(r=>r.options.method==='PUT').length,0,'scanning alone never uploads');
 await phone.client.approve();f.document.visibilityState='visible';f.document.dispatchEvent(new Event('visibilitychange'));
 await until(()=>pc.client.getSnapshot().credentials&&pc.get().stickers.length===2);f.document.visibilityState='hidden';
 assert.deepEqual(new Set(pc.get().stickers.map(s=>s.id)),new Set(['phone','pc']));assert.equal(pc.client.getSnapshot().credentials.recovery,undefined,'paired PC never receives the recovery secret');
 await phone.client.sync();assert.equal(phone.get().stickers.length,2);
 phone.set({...phone.get(),stickers:phone.get().stickers.map(s=>s.id==='phone'?{...s,name:'Renamed offline'}:s)});
 pc.set({...pc.get(),stickers:pc.get().stickers.map(s=>s.id==='phone'?{...s,favorite:true}:s)});
 await Promise.all([phone.client.sync(),pc.client.sync()]);await phone.client.sync();await pc.client.sync();
 const result=pc.get().stickers.find(s=>s.id==='phone');assert.equal(result.name,'Renamed offline');assert.equal(result.favorite,true);
 const uploads=f.requests.filter(r=>r.options.method==='PUT');assert.ok(uploads.length>=3);for(const r of uploads){assert.ok(!Buffer.from(r.options.body).includes(Buffer.from('Renamed offline')));assert.ok(!r.path.includes(phone.client.getSnapshot().credentials.key));}
 const recovery=protocol.recoveryCode(phone.client.getSnapshot().credentials),third=f.device(collection([media('third')]));
 Object.defineProperty(globalThis,'location',{configurable:true,value:{href:'https://zapstick.test/fr',pathname:'/fr',origin:'https://zapstick.test'}});
 await third.client.start();await third.client.recover(recovery);assert.equal(third.get().stickers.length,3);await phone.client.sync();assert.equal(phone.get().stickers.length,3);
 const pcId=pc.client.getSnapshot().credentials.deviceId;await phone.client.disconnect(pcId);await assert.rejects(pc.client.sync(),/déconnecté/);assert.equal(pc.get().stickers.length,2,'revocation does not erase the local collection');
});
test('an edit arriving during upload is rebased and is never replaced by the remote result',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));await phone.client.start();await phone.client.activate();
 phone.set({...phone.get(),stickers:[...phone.get().stickers,media('two')]});
 f.beforePut(()=>{phone.set({...phone.get(),stickers:phone.get().stickers.map(s=>s.id==='one'?{...s,name:'Typed while uploading'}:s)});});
 await phone.client.sync();assert.equal(phone.get().stickers.length,2);assert.equal(phone.get().stickers[0].name,'Typed while uploading');
 const before=f.requests.filter(r=>r.options.method==='PUT').length;await phone.client.sync();assert.equal(f.requests.filter(r=>r.options.method==='PUT').length,before,'unchanged revision does not upload again');
});
test('disconnecting the current browser erases only its credentials and merge journal',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));await phone.client.start();await phone.client.activate();assert.ok(phone.records.has('sync-credentials'));await phone.client.disconnect();assert.equal(phone.records.has('sync-credentials'),false);assert.equal(phone.records.has('sync-journal'),false);assert.equal(phone.get().stickers.length,1);const before=f.requests.length;await phone.client.sync();assert.equal(f.requests.length,before);
});

test('an older open tab cannot turn unseen remote additions into deletions',async t=>{
 const f=await setup(t),first=f.device(collection([media('one')]));await first.client.start();await first.client.activate();
 const second=f.device(structuredClone(first.get()),first.records);await second.client.start();
 first.set({...first.get(),stickers:[...first.get().stickers,media('two')]});await first.client.sync();
 assert.equal(second.get().stickers.length,1);await second.client.sync();assert.equal(second.get().stickers.length,2);await first.client.sync();assert.equal(first.get().stickers.length,2);
});

test('erasing an unlinked device also cancels its pending QR',async t=>{
 const f=await setup(t),pc=f.device(collection([media('one')]));await pc.client.start();await pc.client.createPair();assert.ok(pc.client.getSnapshot().pair);await pc.client.disconnect();assert.equal(pc.client.getSnapshot().pair,undefined);assert.equal(pc.records.has('sync-pairing'),false);assert.equal(pc.get().stickers.length,1);
});
test('erasure during activation cannot reinsert credentials after the reset',async t=>{
 const f=await setup(t),pc=f.device(collection([media('one')]));await pc.client.start();let entered,release;const writing=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});f.afterWrite(async(key)=>{assert.equal(key,'sync-credentials');entered();await hold;});
 const activation=pc.client.activate();await writing;await pc.client.disconnect();release();await assert.rejects(activation,/Aborted/);assert.equal(pc.client.getSnapshot().credentials,undefined);assert.equal(pc.records.has('sync-credentials'),false);assert.equal(pc.records.has('sync-journal'),false);
});

test('offline disconnect clears local credentials without waiting for a network request',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));await phone.client.start();await phone.client.activate();navigator.onLine=false;const count=f.requests.length;await phone.client.disconnect();assert.equal(f.requests.length,count);assert.equal(phone.records.has('sync-credentials'),false);assert.equal(phone.get().stickers.length,1);
});

test('a failed server connection while online is not reported as offline and retry clears the error',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));f.networkError(new TypeError('Failed to fetch'));
 await phone.client.start();assert.equal(phone.client.getSnapshot().phase,'error');assert.match(phone.client.getSnapshot().error,/joindre le serveur/);assert.doesNotMatch(phone.client.getSnapshot().error,/Hors connexion/);
 f.networkError(undefined);await phone.client.retry();assert.equal(phone.client.getSnapshot().available,true);assert.equal(phone.client.getSnapshot().phase,'local');assert.equal(phone.client.getSnapshot().error,'');
});
test('default browser fetch keeps its Window receiver when checking status and creating a QR',async t=>{
 const f=await setup(t);let invalidReceiver=0;
 function browserFetch(path,options){if(this!==globalThis){invalidReceiver++;throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");}return f.transport(path,options);}
 const phone=f.device(collection([media('one')]),undefined,{fetch:browserFetch},true);
 await phone.client.start();assert.equal(phone.client.getSnapshot().available,true,'a browser fetch must reach the status endpoint');assert.equal(phone.client.getSnapshot().error,'');
 await phone.client.createPair();assert.ok(phone.client.getSnapshot().pair);assert.equal(invalidReceiver,0);await phone.client.cancelPair();assert.equal(phone.get().stickers.length,1);
});
test('offline events show the network state and reconnect retries immediately without erasing local media',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));await phone.client.start();await phone.client.activate();
 navigator.onLine=false;window.dispatchEvent(new Event('offline'));assert.equal(phone.client.getSnapshot().phase,'offline');assert.match(phone.client.getSnapshot().error,/Hors connexion/);
 navigator.onLine=true;f.document.visibilityState='visible';window.dispatchEvent(new Event('online'));await until(()=>phone.client.getSnapshot().phase==='synced');assert.equal(phone.client.getSnapshot().error,'');assert.equal(phone.get().stickers.length,1);
});
test('an unrelated TypeError during local sync is never mislabeled as a lost connection',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]));await phone.client.start();await phone.client.activate();
 phone.client.configure({getCollection:()=>{throw new TypeError('local failure');},beforeRead:async()=>{},apply:()=>{},disabled:()=>false});
 await assert.rejects(phone.client.sync(),/local failure/);assert.equal(phone.client.getSnapshot().phase,'error');assert.doesNotMatch(phone.client.getSnapshot().error,/Hors connexion|joindre le serveur/);assert.equal(phone.get().stickers.length,1);
});
test('an HTML response or malformed status reports a server response error',async t=>{
 const f=await setup(t),phone=f.device(collection());f.statusResponse(()=>new Response('<html>proxy error</html>'));
 await phone.client.start();assert.match(phone.client.getSnapshot().error,/réponse invalide/);
 f.statusResponse(()=>Response.json({}));await assert.rejects(phone.client.retry(),/réponse invalide/);
 f.statusResponse(undefined);await phone.client.retry();assert.equal(phone.client.getSnapshot().error,'');
});
test('pairing through the scanner waits for explicit approval and never visits another origin',async t=>{
 const f=await setup(t),phone=f.device(collection([media('phone')])),pc=f.device(collection([media('pc')]));await phone.client.start();await pc.client.start();await pc.client.createPair();
 const pair=pc.client.getSnapshot().pair;await phone.client.acceptPairLink(pair.url);assert.ok(phone.client.getSnapshot().incoming.name);assert.equal(phone.client.getSnapshot().credentials,undefined);assert.equal(f.requests.filter(r=>r.options.method==='PUT').length,0);
 const before=f.requests.length;await assert.rejects(phone.client.acceptPairLink(pair.url.replace('https://zapstick.test','https://evil.test')),/Zapstick/);assert.equal(f.requests.length,before);
 await phone.client.approve();f.document.visibilityState='visible';f.document.dispatchEvent(new Event('visibilitychange'));await until(()=>pc.get().stickers.length===2);await phone.client.sync();assert.equal(phone.get().stickers.length,2);
});
test('sync works on browsers without AbortSignal.any or AbortSignal.timeout',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]),undefined,{AbortSignal:{}});await phone.client.start();await phone.client.activate();assert.equal(phone.client.getSnapshot().phase,'synced');await phone.client.disconnect();assert.equal(phone.client.getSnapshot().phase,'local');
});
test('an insecure browser explains the HTTPS requirement before creating a server collection',async t=>{
 const f=await setup(t),phone=f.device(collection([media('one')]),undefined,{globalThis:{isSecureContext:false,crypto:globalThis.crypto}});await phone.client.start();assert.equal(phone.client.getSnapshot().phase,'error');assert.match(phone.client.getSnapshot().error,/HTTPS/);assert.doesNotMatch(phone.client.getSnapshot().error,/Hors connexion/);assert.equal(f.requests.length,0);assert.equal(phone.get().stickers.length,1);
});
