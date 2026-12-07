import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {PassThrough,Readable,Writable} from 'node:stream';
import {createRuntimeGuard} from '../scripts/runtime-guard-server.mjs';

// Exercise the real admission callback and streaming byte limiter without a
// listening socket. Only the private upstream transport is replaced.
async function fixture(t,limits={}){
 const original=http.request,forwarded=[];
 http.request=(options,onResponse)=>{
  const chunks=[],outgoing=new Writable({autoDestroy:false,write(chunk,_encoding,callback){chunks.push(Buffer.from(chunk));callback();}});outgoing.setTimeout=()=>outgoing;
  outgoing.on('finish',()=>queueMicrotask(()=>{if(outgoing.destroyed)return;forwarded.push({...options,body:Buffer.concat(chunks).toString()});const incoming=Readable.from(['ok']);incoming.statusCode=200;incoming.headers={'content-type':'application/octet-stream'};onResponse(incoming);}));return outgoing;
 };
 const guard=createRuntimeGuard({upstreamPort:12345,clock:()=>0,limits:{requestRate:1000,requestBurst:1000,peerRate:1000,peerBurst:1000,ssrRate:1000,ssrBurst:1000,...limits}});
 t.after(async()=>{http.request=original;await guard.close(1);});
 const request=(url,{method='GET',headers={},body=''}={})=>new Promise((resolve,reject)=>{
  const request=new PassThrough();request.url=url;request.method=method;request.headers={host:'zapstick.test',...headers};request.rawHeaders=Object.entries(request.headers).flat();request.socket={remoteAddress:'127.0.0.1',setTimeout(){},destroy(){}};request.complete=true;
  const chunks=[],response=new Writable({write(chunk,_encoding,callback){chunks.push(Buffer.from(chunk));callback();}});
  response.headersSent=false;response.writeHead=(status,headers)=>{response.statusCode=status;response.headers=headers;response.headersSent=true;return response;};response.on('error',reject);response.on('finish',()=>resolve({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks).toString()}));
  guard.server.emit('request',request,response);request.end(body);
 });
 return {request,guard,forwarded};
}
const id='a'.repeat(22),state=`/api/sync/vaults/${id}/state`;
test('only canonical sync paths are forwarded and opaque bodies retain conditional headers',async t=>{
 const f=await fixture(t);assert.equal((await f.request('/api/sync/status')).status,200);
 assert.equal((await f.request('/api/sync/pairings',{method:'POST',headers:{'content-type':'application/json'},body:'{"name":"PC"}'})).status,200);
 assert.equal((await f.request(state,{method:'PUT',headers:{'content-type':'application/octet-stream','if-match':'"0"'},body:'opaque-ciphertext'})).status,200);
 assert.equal(f.forwarded.at(-1).body,'opaque-ciphertext');assert.equal(f.forwarded.at(-1).headers['if-match'],'"0"');
 for(const path of ['/api/sync/status?x=1','/api/sync/pairings/','/api/%73ync/status',state+'/extra','/api/sync/vaults/'+id+'/state/'+id])assert.equal((await f.request(path)).status,404,path);
 assert.equal(f.guard.snapshot().syncInflight,0);assert.equal(f.guard.snapshot().syncUploads,0);
});
test('sync limits apply to announced and streamed bytes and do not open unrelated body routes',async t=>{
 const f=await fixture(t,{maxSyncBytes:8});
 assert.equal((await f.request(state,{method:'PUT',headers:{'content-type':'application/octet-stream','content-length':'9'},body:'123456789'})).status,413);
 assert.equal((await f.request(state,{method:'PUT',headers:{'content-type':'application/octet-stream','transfer-encoding':'chunked'},body:'123456789'})).status,413);
 assert.equal((await f.request('/api/sync/pairings',{method:'POST',headers:{'content-type':'text/plain'},body:'x'})).status,415);
 assert.equal((await f.request('/fr',{method:'PUT',headers:{'content-type':'application/octet-stream'},body:'x'})).status,405);
 assert.equal(f.forwarded.length,0);assert.equal(f.guard.snapshot().syncUploads,0);
});
test('anonymous sync creation has its own budget without blocking health or ordinary pages',async t=>{
 const f=await fixture(t,{syncCreateBurst:1});const options={method:'POST',headers:{'content-type':'application/json'},body:'{}'};
 assert.equal((await f.request('/api/sync/pairings',options)).status,200);assert.equal((await f.request('/api/sync/vaults',options)).status,429);
 assert.equal((await f.request('/api/health')).status,200);assert.equal((await f.request('/fr')).status,200);
});
