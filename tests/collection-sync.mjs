import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import ts from 'typescript';
const compile=async path=>import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(await readFile(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
const p=await compile('../lib/stickers/sync-protocol.ts');
const {createCollectionSyncHandler}=await compile('../lib/server/collection-sync.ts');
const A='a'.repeat(22),B='b'.repeat(22);
const sticker=(id,extra={})=>({id,name:id,packId:'',kind:'static',mime:'image/png',data:'data:image/png;base64,YQ==',favorite:false,createdAt:1,isSticker:true,...extra});
const collection=(stickers=[],extra={})=>({version:1,stickers,packs:[],folders:[],audioLibrary:[],...extra});
const initial=async(value,device=A)=>(await p.captureChanges(value,p.emptyJournal(),device)).pending;
const journal=async doc=>({clock:doc.clock,baseline:await p.collectionFingerprints(p.materializeCollection(doc)),pending:p.emptyDocument()});

test('scanned pairing links accept only this site and a complete private pairing fragment',()=>{
 const link=`https://zapstick.test/fr#link=${A}.${p.randomSecret()}`;
 assert.equal(p.parsePairingLink(link,'https://zapstick.test').id,A);
 for(const value of [link.replace('zapstick.test','evil.test'),link.replace('/fr','@evil.test/fr'),link.replace('https:','javascript:'),'/fr#link=a.b',link.replace('#link=','#edit='),'https://zapstick.test/fr#link=a.b','x'.repeat(2049)])assert.throws(()=>p.parsePairingLink(value,'https://zapstick.test'));
});

test('AES-GCM uses unique nonces, authenticates the vault and rejects tampering or another key',async()=>{
 const key=p.randomSecret(),payload={private:'a personal sticker'},bytes=await p.encryptSync(payload,key,'vault:first');
 assert.deepEqual(await p.decryptSync(bytes,key,'vault:first'),payload);
 assert.notDeepEqual(bytes,await p.encryptSync(payload,key,'vault:first'));
 assert.ok(!Buffer.from(bytes).includes(Buffer.from(payload.private)));
 await assert.rejects(p.decryptSync(bytes,p.randomSecret(),'vault:first'),/déchiffrer/);
 await assert.rejects(p.decryptSync(bytes,key,'vault:second'),/déchiffrer/);
 const damaged=bytes.slice();damaged[damaged.length-1]^=1;await assert.rejects(p.decryptSync(damaged,key,'vault:first'),/déchiffrer/);
});
test('recovery codes round-trip and reject malformed codes',()=>{
 const credentials={vaultId:A,key:p.randomSecret(),recovery:p.randomSecret()};
 assert.deepEqual(p.parseRecoveryCode(' '+p.recoveryCode(credentials)+' '),credentials);
 for(const code of ['',p.recoveryCode(credentials).replace('ZS1','ZS2'),'ZS1.a.b.c'])assert.throws(()=>p.parseRecoveryCode(code),/invalide/);
 assert.throws(()=>p.recoveryCode({vaultId:A,key:p.randomSecret()}),/origine/);
});
test('first pairing merges both collections without duplicating common IDs',async()=>{
 const a=await initial(collection([sticker('phone'),sticker('common')]),A),b=await initial(collection([sticker('pc'),sticker('common')]),B);
 const merged=p.mergeDocuments(a,b);
 assert.deepEqual(new Set(p.materializeCollection(merged).stickers.map(s=>s.id)),new Set(['phone','pc','common']));
 assert.deepEqual(p.mergeDocuments(a,b),p.mergeDocuments(b,a));
 assert.deepEqual(p.mergeDocuments(merged,merged),merged);
});
test('concurrent rename, favorite and different additions survive offline merging',async()=>{
 const base=await initial(collection([sticker('shared')])),before=p.materializeCollection(base),baseline=await journal(base);
 const phone=await p.captureChanges({...before,stickers:[sticker('shared',{name:'My cat'}),sticker('new-phone')]},baseline,A);
 const pc=await p.captureChanges({...before,stickers:[sticker('shared',{favorite:true}),sticker('new-pc')]},baseline,B);
 const result=p.materializeCollection(p.mergeDocuments(p.mergeDocuments(base,phone.pending),pc.pending));
 assert.equal(result.stickers.length,3);const item=result.stickers.find(s=>s.id==='shared');assert.equal(item.name,'My cat');assert.equal(item.favorite,true);
});
test('a remote deletion wins over an old offline edit, but explicit undo can recreate the item',async()=>{
 const base=await initial(collection([sticker('shared')])),baseline=await journal(base);
 const removed=await p.captureChanges(collection(),baseline,A);
 const edited=await p.captureChanges(collection([sticker('shared',{name:'Offline rename'})]),baseline,B);
 const merged=p.mergeDocuments(base,p.mergeDocuments(removed.pending,edited.pending));
 assert.equal(p.materializeCollection(merged).stickers.length,0);
 const undo=await p.captureChanges(collection([sticker('shared')]),await journal(merged),A);
 assert.equal(p.materializeCollection(p.mergeDocuments(merged,undo.pending)).stickers.length,1);
});
test('removing a sound layer clears the optional field instead of retaining the older value',async()=>{
 const base=await initial(collection([sticker('sound',{sound:{data:'mix'},soundLayers:[{data:'layer'}]})]));
 const next=await p.captureChanges(collection([sticker('sound')]),await journal(base),A);
 const result=p.materializeCollection(p.mergeDocuments(base,next.pending)).stickers[0];assert.equal(result.sound,undefined);assert.equal(result.soundLayers,undefined);
});
test('folders and packs can disappear without deleting their stickers; ordering is deterministic',async()=>{
 const value=collection([sticker('one',{packId:'pack',folderId:'folder'}),sticker('two')],{packs:[{id:'pack',name:'Pack',color:'#ffffff',kind:'static'}],folders:[{id:'folder',name:'Folder',color:'#ffffff'}]});
 const base=await initial(value),next=await p.captureChanges({...value,packs:[],folders:[],stickers:[value.stickers[1],value.stickers[0]]},await journal(base),B);
 const result=p.materializeCollection(p.mergeDocuments(base,next.pending));assert.deepEqual(result.stickers.map(s=>s.id),['two','one']);assert.equal(result.stickers[1].packId,'');assert.equal(result.stickers[1].folderId,'');
});
test('unchanged media produces no pending upload and large fields are fingerprinted',async()=>{
 const value=collection([sticker('one',{data:'x'.repeat(2000)})]),base=await initial(value),before=await journal(base);
 assert.match(before.baseline['stickers:one'].data,/^sha256:/);
 const after=await p.captureChanges(p.materializeCollection(base),before,A);assert.equal(after,before);assert.equal(Object.keys(after.pending.entries).length,0);
});
test('hostile merge documents and future stamps are rejected before materialization',()=>{
 for(const value of [null,{}, {version:1,clock:1,entries:{'unknown:x':{fields:{}}}},{version:1,clock:1,entries:{'stickers:x':{alive:[2,A],fields:{}}}},JSON.parse('{"version":1,"clock":1,"entries":{"stickers:x":{"fields":{"__proto__":{"stamp":[1,"'+A+'"],"value":{}}}}}}')])assert.throws(()=>p.validateDocument(value),/invalides/);
 assert.deepEqual(p.validateDocument(p.emptyDocument()),p.emptyDocument());
});

async function fixture(t,options={}){
 const root=await mkdtemp(join(tmpdir(),'zapstick-sync-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let clock=1000;const env={SITE_URL:'https://zapstick.test',ZAPSTICK_SYNC_ENABLED:'true',ZAPSTICK_SYNC_DIR:root};
 let handle=createCollectionSyncHandler({env:()=>env,now:()=>clock,...options});
 const request=(path,{method='GET',token,json,bytes,headers={}}={})=>handle(new Request('https://zapstick.test/api/sync/'+path,{method,headers:{Origin:env.SITE_URL,...(token?{Authorization:'Bearer '+token}:{}),...(json!==undefined?{'Content-Type':'application/json'}:{}),...(bytes?{'Content-Type':'application/octet-stream'}:{}),...headers},body:json!==undefined?JSON.stringify(json):bytes}));
 const create=async()=>{const recovery=p.randomSecret(),key=p.randomSecret(),response=await request('vaults',{method:'POST',json:{name:'My phone',recovery}});assert.equal(response.status,201);return {...await response.json(),key,recovery};};
 return {root,env,request,create,advance:ms=>{clock+=ms;},restart:()=>{handle=createCollectionSyncHandler({env:()=>env,now:()=>clock,...options});}};
}
test('sync is opt-in and commands require the configured same origin',async t=>{
 const f=await fixture(t);f.env.ZAPSTICK_SYNC_ENABLED='false';assert.deepEqual((await(await f.request('status')).json()).enabled,false);assert.equal((await f.request('vaults',{method:'POST',json:{}})).status,503);
 f.env.ZAPSTICK_SYNC_ENABLED='true';
 assert.equal((await f.request('vaults',{method:'POST',json:{},headers:{Origin:'https://evil.test'}})).status,403);
 assert.equal((await f.request('status',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 assert.equal((await f.request('status?secret=value')).status,404);assert.equal((await f.request('status',{method:'POST',json:{}})).status,405);
});
test('a QR needs explicit authenticated approval and never exposes a token to the scanning phone',async t=>{
 const f=await fixture(t),owner=await f.create(),candidate=await(await f.request('pairings',{method:'POST',json:{name:'My PC'}})).json();
 const details=await(await f.request('pairings/'+candidate.id)).json();assert.deepEqual(Object.keys(details).sort(),['expiresAt','name']);
 assert.equal((await f.request(`vaults/${owner.vaultId}/state`,{token:candidate.token})).status,404);
 assert.equal((await f.request(`pairings/${candidate.id}/approve`,{method:'POST',json:{vaultId:owner.vaultId,envelope:'x'.repeat(80)}})).status,404);
 const pairKey=p.randomSecret(),envelope=p.encode64(await p.encryptSync({vaultId:owner.vaultId,key:owner.key},pairKey,'zapstick:pair:'+candidate.id));
 const approved=await f.request(`pairings/${candidate.id}/approve`,{method:'POST',token:owner.token,json:{vaultId:owner.vaultId,envelope}});assert.equal(approved.status,200);
 assert.equal((await f.request(`pairings/${candidate.id}/approve`,{method:'POST',token:owner.token,json:{vaultId:owner.vaultId,envelope}})).status,410);
 assert.equal((await f.request(`pairings/${candidate.id}`,{token:p.randomSecret()})).status,404);
 const grant=await(await f.request(`pairings/${candidate.id}`,{token:candidate.token})).json();assert.equal(grant.state,'approved');const decrypted=await p.decryptSync(p.decode64(grant.envelope),pairKey,'zapstick:pair:'+candidate.id);assert.equal(decrypted.key,owner.key);assert.equal(decrypted.recovery,undefined);
 assert.equal((await f.request(`vaults/${owner.vaultId}/state`,{token:candidate.token})).status,204);
 assert.equal((await f.request(`pairings/${candidate.id}/consume`,{method:'POST',token:candidate.token,json:{}})).status,200);
 assert.equal((await f.request('pairings/'+candidate.id)).status,404);
 const names=await readdir(f.root),all=await Promise.all(names.map(n=>readFile(join(f.root,n),'utf8')));const saved=all.join('\n');for(const secret of [owner.token,owner.recovery,owner.key,candidate.token,pairKey])assert.ok(!saved.includes(secret));
 assert.equal((await stat(join(f.root,names[0]))).mode&0o777,0o600);
});
test('pair cancellation and expiration cannot later grant access; expired slots can be reused',async t=>{
 const f=await fixture(t,{maxPairs:1}),owner=await f.create(),first=await(await f.request('pairings',{method:'POST',json:{name:'PC'}})).json();
 assert.equal((await f.request('pairings',{method:'POST',json:{name:'PC'}})).status,429);
 f.advance(300001);assert.equal((await f.request('pairings/'+first.id,{token:first.token})).status,410);
 assert.equal((await f.request(`pairings/${first.id}/approve`,{method:'POST',token:owner.token,json:{vaultId:owner.vaultId,envelope:'x'.repeat(80)}})).status,410);
 const second=await(await f.request('pairings',{method:'POST',json:{name:'PC'}})).json();assert.ok(second.id);
 assert.equal((await f.request('pairings/'+second.id,{method:'DELETE',token:second.token})).status,200);assert.equal((await f.request('pairings/'+second.id)).status,404);
});
test('conditional encrypted snapshots reject concurrent overwrites and survive a process restart',async t=>{
 const f=await fixture(t),owner=await f.create(),path=`vaults/${owner.vaultId}/state`,bytes=await p.encryptSync(await initial(collection([sticker('private')])),owner.key,`zapstick:vault:${owner.vaultId}`);
 assert.equal((await f.request(path,{method:'PUT',token:owner.token,bytes})).status,428);
 const results=await Promise.all([f.request(path,{method:'PUT',token:owner.token,bytes,headers:{'If-Match':'"0"'}}),f.request(path,{method:'PUT',token:owner.token,bytes,headers:{'If-Match':'"0"'}})]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 f.restart();const reply=await f.request(path,{token:owner.token});assert.equal(reply.status,200);assert.equal(reply.headers.get('X-Zapstick-Revision'),'1');assert.deepEqual(new Uint8Array(await reply.arrayBuffer()),bytes);
 assert.equal((await f.request(path,{token:owner.token,headers:{'If-None-Match':'"1"'}})).status,304);assert.equal((await f.request(path,{token:p.randomSecret()})).status,404);
 const onDisk=await readFile(join(f.root,`state-${owner.vaultId}.bin`));assert.ok(!onDisk.includes(Buffer.from('private')));
});
test('recovery is independent of device tokens; revocation blocks reads and writes',async t=>{
 const f=await fixture(t),owner=await f.create();
 assert.equal((await f.request('recover',{method:'POST',json:{vaultId:owner.vaultId,recovery:owner.token,name:'PC'}})).status,404);
 const recovered=await(await f.request('recover',{method:'POST',json:{vaultId:owner.vaultId,recovery:owner.recovery,name:'Recovered PC'}})).json();assert.ok(recovered.token);assert.notEqual(recovered.token,owner.token);
 assert.equal((await f.request(`vaults/${owner.vaultId}/devices/${recovered.deviceId}`,{method:'DELETE',token:owner.token})).status,200);
 assert.equal((await f.request(`vaults/${owner.vaultId}/devices`,{token:recovered.token})).status,404);
 const bytes=new Uint8Array(30);assert.equal((await f.request(`vaults/${owner.vaultId}/state`,{method:'PUT',token:recovered.token,bytes,headers:{'If-Match':'"0"'}})).status,404);
 assert.equal((await f.request(`vaults/${owner.vaultId}`,{method:'DELETE',token:owner.token})).status,200);assert.equal((await f.request('recover',{method:'POST',json:{vaultId:owner.vaultId,recovery:owner.recovery,name:'PC'}})).status,404);
});
test('opaque uploads and anonymous storage have explicit hard bounds',async t=>{
 const f=await fixture(t,{maxVaults:1,maxBytes:40}),owner=await f.create(),path=`vaults/${owner.vaultId}/state`;
 assert.equal((await f.request('vaults',{method:'POST',json:{name:'PC',recovery:p.randomSecret()}})).status,429);
 assert.equal((await f.request(path,{method:'PUT',token:owner.token,bytes:new Uint8Array(41),headers:{'If-Match':'"0"'}})).status,413);
 assert.equal((await f.request(path,{method:'PUT',token:owner.token,bytes:new Uint8Array(30),headers:{'If-Match':'"0"','Content-Length':'41'}})).status,413);
 assert.equal((await f.request(path,{method:'PUT',token:owner.token,bytes:new Uint8Array(2),headers:{'If-Match':'"0"'}})).status,400);
 assert.equal((await f.request('pairings',{method:'POST',json:{name:'x'.repeat(5000)}})).status,413);
});
test('the locally vendored QR encoder supports realistic pairing URLs with Q correction',()=>{
 const require=createRequire(import.meta.url),QRCode=require('../vendor/qrcode');
 const url='https://zapstick.clairdev.com/fr#link='+A+'.'+p.randomSecret(),qr=new QRCode(0,3);qr.addData(url);qr.make();const n=qr.getModuleCount();assert.equal((n-17)%4,0);assert.ok(n>=21&&n<=73);
 for(const [x,y] of [[0,0],[n-7,0],[0,n-7]])for(let offset=0;offset<7;offset++){assert.equal(qr.isDark(y,x+offset),true);assert.equal(qr.isDark(y+6,x+offset),true);}
});

test('deletion tombstones discard the deleted media rather than filling the sync quota forever',async()=>{
 const base=await initial(collection([sticker('private',{data:'private-media'.repeat(10000)})]));const removed=await p.captureChanges(collection(),await journal(base),A);const merged=p.mergeDocuments(base,removed.pending);assert.equal(p.materializeCollection(merged).stickers.length,0);assert.ok(JSON.stringify(merged).length<3000);assert.equal(JSON.stringify(merged).includes('private-media'),false);
});
test('a recovery code still works when all ten device slots are occupied',async t=>{
 const f=await fixture(t),owner=await f.create();for(let i=0;i<10;i++){const response=await f.request('recover',{method:'POST',json:{vaultId:owner.vaultId,recovery:owner.recovery,name:'Recovered '+i}});assert.equal(response.status,200);}
 assert.equal((await f.request(`vaults/${owner.vaultId}/devices`,{token:owner.token})).status,404,'the oldest access was replaced');
});
