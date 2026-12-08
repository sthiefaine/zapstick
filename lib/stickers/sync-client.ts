import type {Collection} from './types';
import {createBackup,restore,readSyncRecord,writeSyncRecord,commitSynchronizedWorkspace} from './store';
import {loadAudioLibrary,AUDIO_LIBRARY_CHANGED} from './audio-library';
import {captureChanges,collectionFingerprints,decode64,decryptSync,emptyDocument,emptyJournal,encode64,encryptSync,materializeCollection,mergeDocuments,parsePairingLink,parseRecoveryCode,randomSecret,validateDocument,type SyncCredentials,type SyncJournal,type SerializedCollection,MAX_SYNC_BYTES} from './sync-protocol';

export type PairedDevice={id:string;name:string;createdAt:number};
type PendingPair={id:string;deviceId:string;token:string;key:string;expiresAt:number;url:string;expired?:boolean};
type IncomingPair={id:string;key:string;name?:string;expiresAt?:number};
export type SyncStatus={available:boolean|null;credentials?:SyncCredentials;phase:'loading'|'local'|'syncing'|'synced'|'offline'|'error';error:string;devices:PairedDevice[];pair?:PendingPair;incoming?:IncomingPair;working:boolean;lastSynced?:number;notice?:string};
type AuthGrant={vaultId:string;deviceId:string;token:string};
type PairStatus={state:'pending'|'approved';envelope:string;vaultId:string};
const responseJson=async<T>(response:Response):Promise<T>=>{try{return await response.json() as T;}catch{throw new SyncRequestError('invalid_response',502);}};
type Workspace={getCollection:()=>Collection;beforeRead:()=>Promise<unknown>;apply:(collection:Collection)=>void;disabled:()=>boolean};
export class SyncRequestError extends Error{constructor(readonly code:string,readonly status:number){super(syncErrorMessage(code));}}
export function syncErrorMessage(code:string){return ({not_found:'Cet appareil a été déconnecté ou le code est invalide.',expired:'Ce QR code a expiré. Affiche un nouveau code.',conflict:'La collection a changé. Réessaie dans un instant.',device_limit:'Dix appareils sont déjà associés. Déconnecte un ancien appareil.',too_large:'La collection synchronisée dépasse 100 Mo.',full:'La synchronisation est temporairement complète.',busy:'La synchronisation est occupée. Réessaie dans un instant.',forbidden:'Ouvre Zapstick directement pour relier tes appareils.',unavailable:'La synchronisation est indisponible pour le moment.',network:'Impossible de joindre le serveur de synchronisation. Réessaie dans un instant.',timeout:'Le serveur de synchronisation met trop de temps à répondre. Réessaie.',invalid_response:'Le serveur de synchronisation a renvoyé une réponse invalide. Réessaie.',unsupported:'La synchronisation nécessite une adresse HTTPS et un navigateur à jour.'} as Record<string,string>)[code]??'La synchronisation a échoué. Tes éléments restent sur cet appareil.';}
/** Older mobile browsers lack AbortSignal.any. Listeners expire with the timeout. */
export function combineSyncSignals(signals:AbortSignal[]):AbortSignal{
 if(typeof AbortSignal.any==='function')return AbortSignal.any(signals);
 const controller=new AbortController();
 const abort=()=>{const source=signals.find(signal=>signal.aborted);controller.abort(source?.reason);for(const signal of signals)signal.removeEventListener('abort',abort);};
 if(signals.some(signal=>signal.aborted))abort();else for(const signal of signals)signal.addEventListener('abort',abort,{once:true});
 return controller.signal;
}
function syncTimeout(milliseconds:number):AbortSignal{
 if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(milliseconds);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(new DOMException('Timed out','TimeoutError')),milliseconds);
 if(typeof timer==='object')timer.unref?.();
 return controller.signal;
}
function deviceName(){const ua=navigator.userAgent;return /Android/i.test(ua)?'Android':/iPhone|iPad/i.test(ua)?'iPhone / iPad':/Windows/i.test(ua)?'PC Windows':/Mac/i.test(ua)?'Mac':'Mon appareil';}
const stopped=()=>new DOMException('Aborted','AbortError');
/** The collection is kept offline. Only explicit activation/approval uploads it. */
export class CollectionSyncClient{
 private state:SyncStatus={available:null,phase:'loading',error:'',devices:[],working:false};
 private listeners=new Set<()=>void>();
 private controller=new AbortController();
 private actionSignal?:AbortSignal;
 private timer?:ReturnType<typeof setInterval>;
 private syncing?:Promise<void>;
 private polling=false;
 private audioVersion=0;
 private journal?:SyncJournal;
 private workspace:Workspace;
 constructor(workspace:Workspace,private fetchImpl:typeof fetch=fetch){this.workspace=workspace;}
 configure(workspace:Workspace){this.workspace=workspace;}
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.state;
 private update(patch:Partial<SyncStatus>){this.state={...this.state,...patch};for(const listener of this.listeners)listener();}
 private check(signal=this.actionSignal??this.controller.signal){if(signal.aborted)throw stopped();}
 private async request(path:string,{method='GET',token,json,bytes,headers,signal=this.actionSignal??this.controller.signal}:{method?:string;token?:string;json?:unknown;bytes?:Uint8Array<ArrayBuffer>;headers?:Record<string,string>;signal?:AbortSignal}={}){
  this.check(signal);
  if(globalThis.isSecureContext===false||!globalThis.crypto?.subtle)throw new SyncRequestError('unsupported',0);
  const timeout=syncTimeout(65000);
  let response:Response;
  // Browser fetch requires Window as its receiver, never the sync client.
  try{response=await this.fetchImpl.call(globalThis,`/api/sync/${path}`,{method,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:combineSyncSignals([signal,timeout]),headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(json!==undefined?{'Content-Type':'application/json'}:{}),...(bytes?{'Content-Type':'application/octet-stream'}:{}),...headers},body:json!==undefined?JSON.stringify(json):bytes as BodyInit|undefined});}
  catch(error){this.check(signal);if(timeout.aborted)throw new SyncRequestError('timeout',408);if(error instanceof TypeError)throw new SyncRequestError('network',0);throw error;}
  this.check(signal);
  if(!response.ok&&response.status!==304){const error=await responseJson<{error:string}>(response).catch(()=>({error:'unavailable'}));throw new SyncRequestError(error.error,response.status);}
  return response;
 }
 private audioChanged=()=>{this.audioVersion++;this.changed();};
 private wake=()=>{if(document.visibilityState==='visible'){this.lastTick=0;void this.tick();}};
 private offline=()=>{this.update({phase:'offline',error:'Hors connexion. Tes changements seront synchronisés au retour du réseau.'});};
 async start(){
  this.controller=new AbortController();const signal=this.controller.signal;
  window.addEventListener('online',this.wake);window.addEventListener('offline',this.offline);document.addEventListener('visibilitychange',this.wake);window.addEventListener(AUDIO_LIBRARY_CHANGED,this.audioChanged);
  this.timer=setInterval(()=>void this.tick(),2000);
  try{
   const credentials=await readSyncRecord<SyncCredentials>('sync-credentials'),pair=await readSyncRecord<PendingPair>('sync-pairing');this.check(signal);
   const address=new URL(location.href),fragment=new URLSearchParams(address.hash.slice(1)),link=fragment.get('link');
   let incoming:IncomingPair|undefined;
   if(link){try{incoming=parsePairingLink(address.href,address.origin);}catch{this.update({error:'Ce QR code est invalide.'});}fragment.delete('link');address.hash=fragment.toString();history.replaceState(history.state,'',address.pathname+address.search+address.hash);}
   this.update({credentials,pair:pair?{...pair,expired:pair.expiresAt<=Date.now()}:undefined,incoming,phase:'local'});
   await this.checkAvailability();this.check(signal);
   if(!this.state.available)return;
   if(incoming){const details=await responseJson<{name:string;expiresAt:number}>(await this.request(`pairings/${incoming.id}`,{signal}));this.check(signal);this.update({incoming:{...incoming,...details}});}
   if(credentials){await this.refreshDevices();await this.sync();}
  }catch(error){if(!signal.aborted)this.report(error);}
 }
 stop(){this.controller.abort();clearInterval(this.timer);clearTimeout(this.changeTimer);window.removeEventListener('online',this.wake);window.removeEventListener('offline',this.offline);document.removeEventListener('visibilitychange',this.wake);window.removeEventListener(AUDIO_LIBRARY_CHANGED,this.audioChanged);}
 private report(error:unknown){if(error instanceof DOMException&&error.name==='AbortError')return;const offline=navigator.onLine===false;this.update({phase:offline?'offline':'error',error:offline?'Hors connexion. Tes changements seront synchronisés au retour du réseau.':error instanceof SyncRequestError?error.message:error instanceof TypeError?'La synchronisation a échoué. Tes éléments restent sur cet appareil.':error instanceof Error?error.message:'La synchronisation a échoué. Tes éléments restent sur cet appareil.'});}
 private async checkAvailability(){const value=await responseJson<{enabled:boolean}>(await this.request('status'));this.check();if(typeof value?.enabled!=='boolean')throw new SyncRequestError('invalid_response',502);this.update({available:value.enabled,...(!this.state.credentials?{phase:'local' as const}:{}),error:''});}
 async retry(){return this.action(async()=>{
  await this.checkAvailability();if(!this.state.available)return;
  if(this.state.incoming){const incoming=this.state.incoming,details=await responseJson<{name:string;expiresAt:number}>(await this.request(`pairings/${incoming.id}`));this.check();if(this.state.incoming===incoming)this.update({incoming:{...incoming,...details}});}
  if(this.state.credentials){await this.refreshDevices();await this.sync();}
  if(this.state.pair)await this.pollPair();
 });}
 async acceptPairLink(value:string){return this.action(async()=>{
  const incoming=parsePairingLink(value,location.origin);
  if(incoming.id===this.state.pair?.id)throw new Error('Scanne le QR code affiché sur l’autre appareil.');
  await this.checkAvailability();if(!this.state.available)throw new SyncRequestError('unavailable',503);
  const details=await responseJson<{name:string;expiresAt:number}>(await this.request(`pairings/${incoming.id}`));this.check();
  if(this.state.pair)await this.cancelPair();
  this.update({incoming:{...incoming,...details},error:''});
 });}
 private lastTick=0;
 private async tick(){
  if(this.controller.signal.aborted||document.visibilityState!=='visible'||!navigator.onLine)return;
  if(this.state.pair&&!this.state.pair.expired)void this.pollPair();
  if(Date.now()-this.lastTick<20000)return;this.lastTick=Date.now();
  try{if(!this.state.available||this.state.phase==='error'||this.state.phase==='offline')await this.checkAvailability();if(this.state.credentials&&this.state.available&&!this.workspace.disabled())await this.sync();}catch(error){this.report(error);}
 }
 private changeTimer?:ReturnType<typeof setTimeout>;
 changed(){clearTimeout(this.changeTimer);if(!this.state.credentials)return;this.changeTimer=setTimeout(()=>{if(!this.workspace.disabled())void this.sync().catch(()=>{});},1200);}
 async refreshDevices(){const c=this.state.credentials,signal=this.controller.signal;if(!c)return;const data=await responseJson<{devices:PairedDevice[]}>(await this.request(`vaults/${c.vaultId}/devices`,{token:c.token,signal}));this.check(signal);if(this.state.credentials===c)this.update({devices:data.devices});}
 async sync(){
  if(this.syncing)return this.syncing;
  if(!this.state.credentials||!this.state.available||this.workspace.disabled())return;
  const execute=()=>this.synchronize();
  this.syncing=(navigator.locks?navigator.locks.request('zapstick-collection-sync',execute).then(()=>undefined):execute()).catch(error=>{this.report(error);throw error;}).finally(()=>{this.syncing=undefined;});
  return this.syncing;
 }
 private async synchronize(){
  const credentials=this.state.credentials!,signal=this.controller.signal;
  const check=()=>{this.check(signal);if(this.state.credentials!==credentials)throw stopped();};
  this.update({phase:'syncing',error:''});
  // Each open tab tracks the collection it actually observed. Reading another
  // tab's newer baseline here would interpret unseen remote items as deletions.
  let journal=this.journal??await readSyncRecord<SyncJournal>('sync-journal')??emptyJournal();check();
  for(let attempt=0;attempt<5;attempt++){
   if(this.workspace.disabled())return;
   await this.workspace.beforeRead();check();
   const collection=this.workspace.getCollection(),audioVersion=this.audioVersion;
   const unchanged=()=>this.workspace.getCollection()===collection&&this.audioVersion===audioVersion&&!this.workspace.disabled();
   const local=JSON.parse(await(await createBackup(collection,await loadAudioLibrary())).text()) as SerializedCollection;check();
   journal=await captureChanges(local,journal,credentials.deviceId);this.journal=journal;check();await writeSyncRecord('sync-journal',journal);check();
   if(!unchanged())continue;
   const pending=Object.keys(journal.pending.entries).length>0;
   const response=await this.request(`vaults/${credentials.vaultId}/state`,{token:credentials.token,signal,headers:!pending&&journal.revision!==undefined?{'If-None-Match':`"${journal.revision}"`}:{}});check();
   if(response.status===304){this.update({phase:'synced',lastSynced:Date.now(),error:''});return;}
   const revision=Number(response.headers.get('X-Zapstick-Revision'));
   let remote=emptyDocument();
   if(response.status!==204){const declared=Number(response.headers.get('content-length'));if(declared>MAX_SYNC_BYTES)throw new Error('La collection synchronisée dépasse 100 Mo.');const buffer=await response.arrayBuffer();check();remote=validateDocument(await decryptSync(new Uint8Array(buffer),credentials.key,`zapstick:vault:${credentials.vaultId}`));}
   journal={...journal,clock:Math.max(journal.clock,remote.clock)};
   const merged=mergeDocuments(remote,journal.pending),serialized=materializeCollection(merged);
   const restored=await restore(new File([JSON.stringify(serialized)],'sync.json',{type:'application/json'}));check();
   if(!unchanged())continue;
   let nextRevision=revision;
   if(pending){
    const encrypted=await encryptSync(merged,credentials.key,`zapstick:vault:${credentials.vaultId}`);check();if(!unchanged())continue;
    try{const sent=await this.request(`vaults/${credentials.vaultId}/state`,{method:'PUT',token:credentials.token,bytes:encrypted,headers:{'If-Match':`"${revision}"`},signal});nextRevision=(await responseJson<{revision:number}>(sent)).revision;}
    catch(error){if(error instanceof SyncRequestError&&error.code==='conflict')continue;throw error;}
   }
   check();if(!unchanged())continue;
   const baseline=await collectionFingerprints(serialized);check();if(!unchanged())continue;
   const next:SyncJournal={clock:merged.clock,baseline,pending:emptyDocument(),revision:nextRevision};
   await this.workspace.beforeRead();check();if(!unchanged())continue;
   await commitSynchronizedWorkspace(restored,next);check();
   if(!unchanged()){
    // Keep the pre-apply baseline if a local edit arrived during IndexedDB's
    // transaction; the next pass rebases that edit rather than replacing it.
    await writeSyncRecord('sync-journal',journal);continue;
   }
   const updated={...restored};delete updated.audioLibrary;
   this.journal=next;this.workspace.apply(updated);this.audioVersion++;window.dispatchEvent(new Event(AUDIO_LIBRARY_CHANGED));
   this.update({phase:'synced',lastSynced:Date.now(),error:''});return;
  }
  throw new SyncRequestError('conflict',409);
 }
 private async action(operation:()=>Promise<void>){if(this.state.working)return;this.actionSignal=this.controller.signal;this.update({working:true,error:'',notice:undefined});try{await operation();}catch(error){this.report(error);throw error;}finally{this.actionSignal=undefined;this.update({working:false});}}
 async activate(){return this.action(async()=>{await this.activateInternal();await this.sync();await this.refreshDevices();});}
 private async activateInternal(){
  if(this.state.credentials)return;
  const key=randomSecret(),recovery=randomSecret();
  const data=await responseJson<AuthGrant>(await this.request('vaults',{method:'POST',json:{name:deviceName(),recovery}}));this.check();
  const credentials:SyncCredentials={...data,key,recovery};await writeSyncRecord('sync-credentials',credentials);this.check();await writeSyncRecord('sync-journal',undefined);this.check();this.journal=undefined;this.update({credentials,phase:'offline'});
 }
 async createPair(){return this.action(async()=>{
  if(this.state.credentials)throw new Error('Cet appareil est déjà associé.');
  await this.cancelPair();
  const data=await responseJson<Omit<PendingPair,'key'|'url'>>(await this.request('pairings',{method:'POST',json:{name:deviceName()}})),key=randomSecret();
  const url=new URL(location.pathname,location.origin);url.hash=new URLSearchParams({link:`${data.id}.${key}`}).toString();
  const pair:PendingPair={...data,key,url:url.href};this.check();await writeSyncRecord('sync-pairing',pair);this.check();this.update({pair});
 });}
 async cancelPair(){const pair=this.state.pair;this.update({pair:undefined});await writeSyncRecord('sync-pairing',undefined);if(pair)await this.request(`pairings/${pair.id}`,{method:'DELETE',token:pair.token}).catch(()=>{});}
 private async pollPair(){
  const pair=this.state.pair;if(!pair||this.polling||this.state.working)return;
  if(pair.expiresAt<=Date.now()){this.update({pair:{...pair,expired:true}});return;}
  this.polling=true;const signal=this.controller.signal;
  try{
   const data=await responseJson<PairStatus>(await this.request(`pairings/${pair.id}`,{token:pair.token,signal}));this.check(signal);if(this.state.pair!==pair)return;
   if(data.state!=='approved')return;
   const grant=await decryptSync(decode64(data.envelope),pair.key,`zapstick:pair:${pair.id}`) as {vaultId:string;key:string};
   this.check(signal);if(this.state.pair!==pair)return;
   if(grant.vaultId!==data.vaultId||!/^[A-Za-z0-9_-]{22}$/.test(grant.vaultId)||!/^[A-Za-z0-9_-]{43}$/.test(grant.key))throw new Error('Ce QR code est invalide.');
   const credentials:SyncCredentials={vaultId:grant.vaultId,key:grant.key,deviceId:pair.deviceId,token:pair.token};
   await writeSyncRecord('sync-credentials',credentials);this.check(signal);await writeSyncRecord('sync-journal',undefined);this.check(signal);await writeSyncRecord('sync-pairing',undefined);this.check(signal);
   this.journal=undefined;this.update({credentials,pair:undefined,notice:'Appareil associé. Ta collection se synchronise.'});
   await this.request(`pairings/${pair.id}/consume`,{method:'POST',token:pair.token,json:{},signal}).catch(()=>{});this.check(signal);
   await this.sync();await this.refreshDevices();
  }catch(error){if(signal.aborted||this.state.pair!==pair)return;if(error instanceof SyncRequestError&&[410,404].includes(error.status))this.update({pair:{...pair,expired:true}});else this.report(error);}
  finally{this.polling=false;}
 }
 async approve(){return this.action(async()=>{
  const incoming=this.state.incoming;if(!incoming?.name)throw new Error('Ce QR code a expiré. Affiche un nouveau code.');
  await this.activateInternal();await this.sync();
  const c=this.state.credentials!,envelope=encode64(await encryptSync({vaultId:c.vaultId,key:c.key},incoming.key,`zapstick:pair:${incoming.id}`));
  await this.request(`pairings/${incoming.id}/approve`,{method:'POST',token:c.token,json:{vaultId:c.vaultId,envelope}});this.update({incoming:undefined,notice:'Appareil associé. Ta collection se synchronise.'});await this.refreshDevices();
 });}
 dismissIncoming(){this.update({incoming:undefined,error:''});}
 async recover(code:string){return this.action(async()=>{
  if(this.state.credentials)throw new Error('Cet appareil est déjà associé.');
  const parsed=parseRecoveryCode(code),data=await responseJson<AuthGrant>(await this.request('recover',{method:'POST',json:{vaultId:parsed.vaultId,recovery:parsed.recovery,name:deviceName()}}));
  const credentials:SyncCredentials={...parsed,...data};
  // Verify the encryption key before making this device part of local state.
  try{const response=await this.request(`vaults/${credentials.vaultId}/state`,{token:credentials.token});if(response.status!==204)validateDocument(await decryptSync(new Uint8Array(await response.arrayBuffer()),credentials.key,`zapstick:vault:${credentials.vaultId}`));}
  catch(error){await this.request(`vaults/${credentials.vaultId}/devices/${credentials.deviceId}`,{method:'DELETE',token:credentials.token}).catch(()=>{});throw error;}
  this.check();await writeSyncRecord('sync-credentials',credentials);this.check();await writeSyncRecord('sync-journal',undefined);this.check();this.journal=undefined;this.update({credentials});await this.sync();await this.refreshDevices();
 });}
 async disconnect(deviceId=this.state.credentials?.deviceId){
  const c=this.state.credentials;
  if(!c||!deviceId||deviceId===c.deviceId){const pair=this.state.pair;this.controller.abort();await this.syncing?.catch(()=>{});this.controller=new AbortController();this.journal=undefined;this.update({credentials:undefined,pair:undefined,incoming:undefined,devices:[],phase:'local',error:'',notice:undefined});await writeSyncRecord('sync-credentials',undefined);await writeSyncRecord('sync-journal',undefined);await writeSyncRecord('sync-pairing',undefined);const signal=combineSyncSignals([this.controller.signal,syncTimeout(3000)]);if(c&&navigator.onLine)await this.request(`vaults/${c.vaultId}/devices/${c.deviceId}`,{method:'DELETE',token:c.token,signal}).catch(()=>{});if(pair&&navigator.onLine)await this.request(`pairings/${pair.id}`,{method:'DELETE',token:pair.token,signal}).catch(()=>{});}
  else{await this.request(`vaults/${c.vaultId}/devices/${deviceId}`,{method:'DELETE',token:c.token});await this.refreshDevices();}
 }
 async deleteRemote(){const c=this.state.credentials;if(!c)return;await this.request(`vaults/${c.vaultId}`,{method:'DELETE',token:c.token});await this.disconnect();}
}
