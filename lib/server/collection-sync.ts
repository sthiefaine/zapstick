import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,readdir,open} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';

const ID=/^[A-Za-z0-9_-]{22}$/,SECRET=/^[A-Za-z0-9_-]{43}$/;
const MAX_BYTES=110*1024*1024,PAIR_MS=5*60*1000;
const HEADERS={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'};
type Device={id:string;name:string;hash:string;createdAt:number};
type Vault={id:string;recoveryHash:string;devices:Device[];createdAt:number};
type Pair={id:string;deviceId:string;name:string;hash:string;expiresAt:number;vaultId?:string;envelope?:string};
type Environment=Record<string,string|undefined>;
class SyncError extends Error{constructor(readonly status:number,readonly code:string){super(code);}}
const fail=(status:number,code:string):never=>{throw new SyncError(status,code);};
const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
const matches=(token:string,expected:string)=>{const a=Buffer.from(hash(token),'hex'),b=Buffer.from(expected,'hex');return a.length===b.length&&timingSafeEqual(a,b);};
const id=()=>randomBytes(16).toString('base64url'),secret=()=>randomBytes(32).toString('base64url');
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{...HEADERS,...(status===429?{'Retry-After':'5'}:{})}});
const name=(value:unknown)=>typeof value==='string'&&value.trim()&&value.length<=60&&!/[\x00-\x1f\x7f]/.test(value)?value.trim():fail(400,'invalid');
async function readJson<T>(path:string):Promise<T>{try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')fail(404,'not_found');throw error;}}
async function atomic(path:string,bytes:string|Uint8Array){const temporary=`${path}.${id()}.tmp`;try{await writeFile(temporary,bytes,{mode:0o600,flag:'wx'});await rename(temporary,path);}finally{await unlink(temporary).catch(()=>{});}}
async function body(request:Request,maximum:number):Promise<Buffer>{
 const declared=request.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maximum))fail(413,'too_large');
 const reader=request.body?.getReader();if(!reader)return Buffer.alloc(0);
 const chunks:Buffer[]=[];let size=0;const timeout=AbortSignal.timeout(60000);
 const abort=()=>{void reader.cancel().catch(()=>{});};request.signal.addEventListener('abort',abort,{once:true});timeout.addEventListener('abort',abort,{once:true});
 try{while(true){if(request.signal.aborted||timeout.aborted)fail(408,'timeout');const part=await reader.read();if(request.signal.aborted||timeout.aborted)fail(408,'timeout');if(part.done)break;size+=part.value.length;if(size>maximum){await reader.cancel();fail(413,'too_large');}chunks.push(Buffer.from(part.value));}return Buffer.concat(chunks,size);}
 finally{request.signal.removeEventListener('abort',abort);timeout.removeEventListener('abort',abort);reader.releaseLock();}
}
/** Single-process private sync store. Atomic files survive restarts on a persistent volume.
 * Only bearer hashes, device names and opaque AES-GCM ciphertext are retained. */
export function createCollectionSyncHandler({env=()=>process.env,now=Date.now,maxVaults=50,maxPairs=100,maxBytes=MAX_BYTES}:{env?:()=>Environment;now?:()=>number;maxVaults?:number;maxPairs?:number;maxBytes?:number}={}){
 let queue=Promise.resolve(),active=0,uploads=0;
 const locked=<T>(fn:()=>Promise<T>):Promise<T>=>{const task=queue.then(fn);queue=task.then(()=>{},()=>{});return task;};
 return async(request:Request):Promise<Response>=>{
  const environment=env(),root=environment.ZAPSTICK_SYNC_DIR,enabled=environment.ZAPSTICK_SYNC_ENABLED==='true'&&!!root&&isAbsolute(root);
  const url=new URL(request.url),path=url.pathname,method=request.method;
  const status=path==='/api/sync/status',vaultCreate=path==='/api/sync/vaults',recover=path==='/api/sync/recover',pairCreate=path==='/api/sync/pairings';
  const pairRoute=/^\/api\/sync\/pairings\/([A-Za-z0-9_-]{22})(?:\/(approve|consume))?$/.exec(path);
  const vaultRoute=/^\/api\/sync\/vaults\/([A-Za-z0-9_-]{22})(?:\/(state|devices)(?:\/([A-Za-z0-9_-]{22}))?)?$/.exec(path);
  if(url.search||!(status||vaultCreate||recover||pairCreate||pairRoute||vaultRoute))return json({error:'not_found'},404);
  const allowed=status?['GET']:vaultCreate||recover||pairCreate?['POST']:pairRoute?pairRoute[2]?['POST']:['GET','DELETE']:vaultRoute?.[2]==='state'&&!vaultRoute[3]?['GET','PUT']:vaultRoute?.[2]==='devices'?vaultRoute[3]?['DELETE']:['GET']:!vaultRoute?.[2]?['DELETE']:[];
  if(!allowed.includes(method))return new Response(null,{status:405,headers:{...HEADERS,Allow:allowed.join(', ')}});
  try{
   const site=new URL(environment.SITE_URL||environment.NEXT_PUBLIC_SITE_URL||request.url).origin,origin=request.headers.get('origin'),fetchSite=request.headers.get('sec-fetch-site');
   if(origin&&origin!==site||fetchSite&&!['same-origin','none'].includes(fetchSite)||method!=='GET'&&origin!==site)fail(403,'forbidden');
   if(status)return json({enabled,maxBytes:100*1024*1024,pairSeconds:PAIR_MS/1000});
   if(!enabled)return json({error:'unavailable'},503);
   const upload=method==='PUT';if(active>=12||upload&&uploads>=2)fail(429,'busy');
   active++;if(upload)uploads++;
   try{
    await mkdir(root!,{recursive:true,mode:0o700});
    const token=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const vaultPath=(vaultId:string)=>join(root!,`vault-${vaultId}.json`),pairPath=(pairId:string)=>join(root!,`pair-${pairId}.json`),statePath=(vaultId:string)=>join(root!,`state-${vaultId}.bin`);
    const authorize=async(vaultId:string)=>{const vault=await readJson<Vault>(vaultPath(vaultId));if(!token||!vault.devices.some(d=>matches(token,d.hash)))fail(404,'not_found');return vault;};
    const authenticatePair=async(pairId:string)=>{const pair=await readJson<Pair>(pairPath(pairId));if(pair.expiresAt<=now())fail(410,'expired');return pair;};
    if(vaultRoute){
     const [,,kind,deviceId]=vaultRoute,vaultId=vaultRoute[1];await authorize(vaultId);
     if(kind==='state'){
      if(method==='GET'){
       let bytes:Buffer;try{bytes=await readFile(statePath(vaultId));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return new Response(null,{status:204,headers:{...HEADERS,'X-Zapstick-Revision':'0'}});throw error;}
       const revision=bytes.readUInt32BE(0),etag=`"${revision}"`;
       if(request.headers.get('if-none-match')===etag)return new Response(null,{status:304,headers:{...HEADERS,ETag:etag,'X-Zapstick-Revision':String(revision)}});
       return new Response(new Uint8Array(bytes.subarray(4)),{headers:{...HEADERS,'Content-Type':'application/octet-stream',ETag:etag,'X-Zapstick-Revision':String(revision)}});
      }
      if(request.headers.get('content-type')!=='application/octet-stream')fail(415,'invalid');
      const expected=request.headers.get('if-match');if(!expected||!/^"\d{1,10}"$/.test(expected))fail(428,'conflict');
      const bytes=await body(request,maxBytes);if(bytes.length<28)fail(400,'invalid');
      return await locked(async()=>{
       await authorize(vaultId);let revision=0;
       try{const file=await open(statePath(vaultId),'r');try{const head=Buffer.alloc(4);await file.read(head,0,4,0);revision=head.readUInt32BE(0);}finally{await file.close();}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
       if(expected!==`"${revision}"`)fail(409,'conflict');if(revision>=0xfffffffe)fail(409,'conflict');
       const head=Buffer.alloc(4);head.writeUInt32BE(revision+1);await atomic(statePath(vaultId),Buffer.concat([head,bytes]));return json({revision:revision+1});
      });
     }
     if(kind==='devices'&&method==='GET'){const vault=await authorize(vaultId);return json({devices:vault.devices.map(({id,name,createdAt})=>({id,name,createdAt}))});}
     return await locked(async()=>{
      const vault=await authorize(vaultId);
      if(deviceId){vault.devices=vault.devices.filter(d=>d.id!==deviceId);await atomic(vaultPath(vaultId),JSON.stringify(vault));return json({ok:true});}
      await unlink(vaultPath(vaultId));await unlink(statePath(vaultId)).catch(()=>{});return json({ok:true});
     });
    }
    if(pairRoute&&method==='GET'){
     const pair=await authenticatePair(pairRoute[1]);
     if(token){if(!matches(token,pair.hash))fail(404,'not_found');return json({state:pair.vaultId?'approved':'pending',expiresAt:pair.expiresAt,deviceId:pair.deviceId,...(pair.envelope?{envelope:pair.envelope,vaultId:pair.vaultId}:{})});}
     if(pair.vaultId)fail(410,'expired');return json({name:pair.name,expiresAt:pair.expiresAt});
    }
    let data:Record<string,unknown>={};
    if(method==='POST'){
     if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')??''))fail(415,'invalid');
     try{data=JSON.parse((await body(request,4096)).toString());}catch(error){if(error instanceof SyncError)throw error;fail(400,'invalid');}
     if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'invalid');
    }
    return await locked(async()=>{
     if(pairCreate||vaultCreate){
      const entries=await readdir(root!);
      if(pairCreate){let count=0;for(const entry of entries.filter(n=>/^pair-[A-Za-z0-9_-]{22}\.json$/.test(n))){const saved=await readJson<Pair>(join(root!,entry));if(saved.expiresAt<=now())await unlink(join(root!,entry));else count++;}if(count>=maxPairs)fail(429,'busy');}
      if(vaultCreate&&entries.filter(n=>/^vault-[A-Za-z0-9_-]{22}\.json$/.test(n)).length>=maxVaults)fail(429,'full');
      const deviceName=name(data.name),deviceId=id(),deviceToken=secret();
      if(pairCreate){const pair:Pair={id:id(),deviceId,name:deviceName,hash:hash(deviceToken),expiresAt:now()+PAIR_MS};await atomic(pairPath(pair.id),JSON.stringify(pair));return json({id:pair.id,deviceId,token:deviceToken,expiresAt:pair.expiresAt},201);}
      if(typeof data.recovery!=='string'||!SECRET.test(data.recovery))fail(400,'invalid');
      const vault:Vault={id:id(),recoveryHash:hash(data.recovery as string),createdAt:now(),devices:[{id:deviceId,name:deviceName,hash:hash(deviceToken),createdAt:now()}]};
      await atomic(vaultPath(vault.id),JSON.stringify(vault));return json({vaultId:vault.id,deviceId,token:deviceToken},201);
     }
     if(recover){
      if(typeof data.vaultId!=='string'||!ID.test(data.vaultId)||typeof data.recovery!=='string'||!SECRET.test(data.recovery))fail(404,'not_found');
      const vault=await readJson<Vault>(vaultPath(data.vaultId as string));if(!matches(data.recovery as string,vault.recoveryHash))fail(404,'not_found');
      // Recovery must also work when all ten old devices have been lost.
      // Its independent secret can replace the oldest access at capacity.
      if(vault.devices.length>=10)vault.devices.shift();
      const deviceToken=secret(),device:Device={id:id(),name:name(data.name),hash:hash(deviceToken),createdAt:now()};vault.devices.push(device);await atomic(vaultPath(vault.id),JSON.stringify(vault));return json({vaultId:vault.id,deviceId:device.id,token:deviceToken});
     }
     if(pairRoute){
      const pair=await authenticatePair(pairRoute[1]),action=pairRoute[2];
      if(action==='approve'){
       if(pair.vaultId)fail(410,'expired');
       if(typeof data.vaultId!=='string'||!ID.test(data.vaultId)||typeof data.envelope!=='string'||!/^[A-Za-z0-9_-]{60,1024}$/.test(data.envelope))fail(400,'invalid');
       const vault=await authorize(data.vaultId as string);if(vault.devices.length>=10)fail(409,'device_limit');
       // The candidate token is already fixed by the PC. Approval never gives
       // its token to the phone, and the collection key stays inside the envelope.
       vault.devices.push({id:pair.deviceId,name:pair.name,hash:pair.hash,createdAt:now()});
       await atomic(vaultPath(vault.id),JSON.stringify(vault));pair.vaultId=vault.id;pair.envelope=data.envelope as string;await atomic(pairPath(pair.id),JSON.stringify(pair));return json({ok:true});
      }
      if(!token||!matches(token,pair.hash))fail(404,'not_found');
      if(action==='consume'&&!pair.vaultId)fail(409,'conflict');
      if(method==='DELETE'&&pair.vaultId){const vault=await readJson<Vault>(vaultPath(pair.vaultId));vault.devices=vault.devices.filter(d=>d.id!==pair.deviceId);await atomic(vaultPath(vault.id),JSON.stringify(vault));}
      await unlink(pairPath(pair.id));return json({ok:true});
     }
     return json({error:'not_found'},404);
    });
   }finally{active--;if(upload)uploads--;}
  }catch(error){if(error instanceof SyncError)return json({error:error.code},error.status);return json({error:'unavailable'},503);}
 };
}
export const handleCollectionSync=createCollectionSyncHandler();
