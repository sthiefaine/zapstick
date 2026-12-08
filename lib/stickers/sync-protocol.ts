/** Browser-only keys. The server stores authenticated ciphertext, never these keys. */
export type SyncCredentials = {vaultId:string;deviceId:string;token:string;key:string;recovery?:string};
type Stamp = [number,string];
type Register = {stamp:Stamp;value:unknown};
type Entry = {alive?:Stamp;removed?:Stamp;fields:Record<string,Register>};
export type SyncDocument = {version:1;clock:number;entries:Record<string,Entry>};
export type Fingerprints = Record<string,Record<string,string>>;
export type SyncJournal = {clock:number;baseline:Fingerprints;pending:SyncDocument;revision?:number};
export type SerializedCollection = {version:1;stickers:Record<string,unknown>[];packs:Record<string,unknown>[];folders?:Record<string,unknown>[];audioLibrary?:Record<string,unknown>[];starterMemesVersion?:1};
const groups = ['stickers','packs','folders','audioLibrary'] as const;
const forbidden = new Set(['__proto__','constructor','prototype']);
export const MAX_SYNC_BYTES = 110 * 1024 * 1024;
export const emptyDocument = ():SyncDocument => ({version:1,clock:0,entries:{}});
export const emptyJournal = ():SyncJournal => ({clock:0,baseline:{},pending:emptyDocument()});
export function encode64(bytes:Uint8Array):string {
 let result='';for(let i=0;i<bytes.length;i+=16384)result+=String.fromCharCode(...bytes.subarray(i,i+16384));
 return btoa(result).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
export function decode64(value:string):Uint8Array<ArrayBuffer> {
 if(!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('Code invalide.');
 const decoded=atob(value.replace(/-/g,'+').replace(/_/g,'/'));
 return Uint8Array.from(decoded,c=>c.charCodeAt(0));
}
export function randomSecret(){return encode64(crypto.getRandomValues(new Uint8Array(32)));}
/** A scanned code only identifies a pairing on this site; it never navigates. */
export function parsePairingLink(value:string,origin:string){
 let address:URL;
 try{if(value.length>2048)throw new Error();address=new URL(value.trim());}catch{throw new Error('Ce QR code est invalide.');}
 if(address.origin!==origin||!['https:','http:'].includes(address.protocol)||address.username||address.password)throw new Error('Scanne un QR code Zapstick affiché sur ce site.');
 const match=/^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(new URLSearchParams(address.hash.slice(1)).get('link')??'');
 if(!match)throw new Error('Ce QR code est invalide.');
 return {id:match[1],key:match[2]};
}
export function recoveryCode(credentials:SyncCredentials){
 if(!credentials.recovery)throw new Error('Le code de récupération est disponible sur l’appareil d’origine.');
 return `ZS1.${credentials.vaultId}.${credentials.key}.${credentials.recovery}`;
}
export function parseRecoveryCode(code:string){
 const match=/^ZS1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(code.trim());
 if(!match)throw new Error('Code de récupération invalide.');
 return {vaultId:match[1],key:match[2],recovery:match[3]};
}
export async function encryptSync(value:unknown,key:string,context:string):Promise<Uint8Array<ArrayBuffer>> {
 const plain=new TextEncoder().encode(JSON.stringify(value));
 if(plain.length+28>MAX_SYNC_BYTES)throw new Error('La collection synchronisée dépasse 100 Mo.');
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const imported=await crypto.subtle.importKey('raw',decode64(key),{name:'AES-GCM'},false,['encrypt']);
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(context)},imported,plain));
 const output=new Uint8Array(iv.length+cipher.length);output.set(iv);output.set(cipher,iv.length);return output;
}
export async function decryptSync(bytes:Uint8Array,key:string,context:string):Promise<unknown> {
 if(bytes.length<28||bytes.length>MAX_SYNC_BYTES)throw new Error('Données de synchronisation invalides.');
 const imported=await crypto.subtle.importKey('raw',decode64(key),{name:'AES-GCM'},false,['decrypt']);
 try{
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:new TextEncoder().encode(context)},imported,bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(plain));
 }catch{throw new Error('Impossible de déchiffrer la collection. Vérifie ton code de récupération.');}
}
function compare(a?:Stamp,b?:Stamp){return !a?(b?-1:0):!b?1:a[0]-b[0]||(a[1]===b[1]?0:a[1]>b[1]?1:-1);}
function maximum(a?:Stamp,b?:Stamp){return compare(a,b)>=0?a:b;}
function winning(a?:Register,b?:Register){if(!a)return b!;if(!b)return a;const order=compare(a.stamp,b.stamp);return order>0?a:order<0?b:JSON.stringify(a.value)>=JSON.stringify(b.value)?a:b;}
export function validateDocument(input:unknown):SyncDocument {
 const doc=input as SyncDocument;
 const stamp=(s:Stamp|undefined)=>s===undefined||Array.isArray(s)&&s.length===2&&Number.isSafeInteger(s[0])&&s[0]>0&&s[0]<=doc.clock&&typeof s[1]==='string'&&/^[A-Za-z0-9_-]{22}$/.test(s[1]);
 if(!doc||doc.version!==1||!Number.isSafeInteger(doc.clock)||doc.clock<0||doc.clock>Number.MAX_SAFE_INTEGER-10000||!doc.entries||typeof doc.entries!=='object'||Array.isArray(doc.entries)||Object.keys(doc.entries).length>12000)throw new Error('Données de synchronisation invalides.');
 for(const [id,entry] of Object.entries(doc.entries)){
  if(!/^(stickers|packs|folders|audioLibrary|meta):.{1,120}$/u.test(id)||!entry||!stamp(entry.alive)||!stamp(entry.removed)||!entry.fields||Array.isArray(entry.fields)||Object.keys(entry.fields).length>24)throw new Error('Données de synchronisation invalides.');
  for(const [name,field] of Object.entries(entry.fields))if(forbidden.has(name)||!field||!field.stamp||!stamp(field.stamp)||name.length>60||field.value===undefined)throw new Error('Données de synchronisation invalides.');
 }
 return doc;
}
/** Per-field registers preserve concurrent changes to different properties.
 * A deletion remains a tombstone: an old offline edit cannot resurrect it. */
export function mergeDocuments(a:SyncDocument,b:SyncDocument):SyncDocument {
 const result:SyncDocument={version:1,clock:Math.max(a.clock,b.clock),entries:{}};
 for(const id of new Set([...Object.keys(a.entries),...Object.keys(b.entries)])){
  const x=a.entries[id],y=b.entries[id],fields:Record<string,Register>={};
  for(const name of new Set([...Object.keys(x?.fields??{}),...Object.keys(y?.fields??{})]))fields[name]=winning(x?.fields[name],y?.fields[name]);
  const alive=maximum(x?.alive,y?.alive),removed=maximum(x?.removed,y?.removed);
  // Keep the deletion marker, not the deleted media. Explicit recreation
  // supplies all its fields again with a newer birth stamp.
  result.entries[id]={alive,removed,fields:removed&&compare(alive,removed)<=0?{}:fields};
 }
 return result;
}
function records(value:SerializedCollection):Record<string,Record<string,unknown>> {
 const result:Record<string,Record<string,unknown>>={};
 for(const group of groups){
  const list=value[group]??[];
  for(const item of list){
   if(typeof item.id!=='string'||!item.id||item.id.length>120)throw new Error('Élément de collection invalide.');
   const fields:Record<string,unknown>={};
   for(const [field,data] of Object.entries(item))if(field!=='id'&&!forbidden.has(field)&&data!==undefined)fields[field]=data;
   result[`${group}:${item.id}`]=fields;
  }
 }
 result['meta:order']=Object.fromEntries(groups.map(group=>[group,(value[group]??[]).map(item=>item.id)]));
 return result;
}
async function fingerprint(value:unknown){const json=JSON.stringify(value);return json.length<512?json:`sha256:${encode64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json))))}`;}
export async function collectionFingerprints(value:SerializedCollection):Promise<Fingerprints> {
 const result:Fingerprints={};
 for(const [id,fields] of Object.entries(records(value))){result[id]={};for(const [field,data] of Object.entries(fields))result[id][field]=await fingerprint(data);}
 return result;
}
export async function captureChanges(value:SerializedCollection,journal:SyncJournal,deviceId:string):Promise<SyncJournal> {
 const current=records(value),baseline=await collectionFingerprints(value),delta=emptyDocument();
 const clock=Math.max(journal.clock,journal.pending.clock)+1,stamp:Stamp=[clock,deviceId];
 for(const id of new Set([...Object.keys(current),...Object.keys(journal.baseline)])){
  if(!current[id]){delta.entries[id]={removed:stamp,fields:{}};continue;}
  const before=journal.baseline[id],fields:Record<string,Register>={};
  for(const name of new Set([...Object.keys(current[id]),...Object.keys(before??{})])){
   if(!before||baseline[id][name]!==before[name])fields[name]={stamp,value:current[id][name]??null};
  }
  if(!before||Object.keys(fields).length)delta.entries[id]={...(!before?{alive:stamp}:{}),fields};
 }
 if(!Object.keys(delta.entries).length)return journal;
 delta.clock=clock;
 return {...journal,clock,baseline,pending:mergeDocuments(journal.pending,delta)};
}
export function materializeCollection(doc:SyncDocument):SerializedCollection {
 const values:Record<string,Record<string,unknown>[]>={stickers:[],packs:[],folders:[],audioLibrary:[]};
 const fields=(entry:Entry)=>Object.fromEntries(Object.entries(entry.fields).filter(([,v])=>v.value!==null&&compare(v.stamp,entry.alive)>=0).map(([k,v])=>[k,v.value]));
 for(const [id,entry] of Object.entries(doc.entries)){
  if(!entry.alive||compare(entry.alive,entry.removed)<=0)continue;
  const at=id.indexOf(':'),group=id.slice(0,at);if(group==='meta')continue;
  values[group].push({...fields(entry),id:id.slice(at+1)});
 }
 const order=doc.entries['meta:order']?fields(doc.entries['meta:order']):{};
 for(const group of groups){const ids=Array.isArray(order[group])?order[group] as string[]:[],positions=new Map(ids.map((id,index)=>[id,index]));values[group].sort((a,b)=>(positions.get(String(a.id))??1e9)-(positions.get(String(b.id))??1e9)||String(a.id).localeCompare(String(b.id),'en'));}
 const packs=new Map(values.packs.map(p=>[p.id,p])),folders=new Set(values.folders.map(f=>f.id)),counts=new Map<unknown,number>();
 for(const sticker of values.stickers){
  const pack=packs.get(sticker.packId),count=counts.get(sticker.packId)??0;
  if(!pack||pack.kind!==sticker.kind||count>=30)sticker.packId='';else counts.set(sticker.packId,count+1);
  if(sticker.folderId&&!folders.has(sticker.folderId))sticker.folderId='';
 }
 return {version:1,starterMemesVersion:1,stickers:values.stickers,packs:values.packs,folders:values.folders,audioLibrary:values.audioLibrary};
}
