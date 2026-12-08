import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const code=ts.transpileModule(await readFile(new URL('../lib/stickers/qr-scanner.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {PairingCamera,cameraErrorMessage}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
async function until(condition){const deadline=Date.now()+2000;while(!condition()){if(Date.now()>deadline)assert.fail('Timed out waiting for camera');await new Promise(resolve=>setTimeout(resolve,5));}}
function fixture(t,{detect=async()=>[],permission,formats=['qr_code']}={}){
 const saved=new Map(['navigator','BarcodeDetector','isSecureContext'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 let requested=0,stopped=0,paused=0,options;
 const stream={getTracks:()=>[{stop(){stopped++;}}]},video={readyState:2,srcObject:null,play:async()=>{},pause(){paused++;}};
 const Native=class{static getSupportedFormats=async()=>formats;detect=detect;};
 for(const [key,value]of Object.entries({isSecureContext:true,BarcodeDetector:Native,navigator:{mediaDevices:{getUserMedia:async value=>{requested++;options=value;return permission?permission():stream;}}}}))Object.defineProperty(globalThis,key,{configurable:true,value});
 const cameras=[];t.after(()=>{for(const camera of cameras)camera.stop();for(const[key,descriptor]of saved){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
 return {video,stream,create:(onResult=()=>false,onError=()=>{})=>{const camera=new PairingCamera(video,onResult,onError);cameras.push(camera);return camera;},requested:()=>requested,stopped:()=>stopped,paused:()=>paused,options:()=>options};
}
test('camera access starts explicitly, prefers the rear camera without audio and stops after a QR is accepted',async t=>{
 const f=fixture(t,{detect:async()=>[{rawValue:'pairing'}]}),found=[],camera=f.create(value=>{found.push(value);return true;});assert.equal(f.requested(),0);
 await camera.start();await until(()=>f.stopped()===1);assert.deepEqual(found,['pairing']);assert.equal(f.options().audio,false);assert.equal(f.options().video.facingMode.ideal,'environment');assert.equal(f.video.srcObject,null);camera.stop();assert.equal(f.stopped(),1);
});
test('closing a pending permission request releases a camera granted later',async t=>{
 let grant;const permission=new Promise(resolve=>{grant=resolve;});const f=fixture(t,{permission:()=>permission}),camera=f.create();const opening=camera.start();await until(()=>f.requested()===1);
 camera.stop();grant(f.stream);await opening;assert.equal(f.stopped(),1);assert.equal(f.video.srcObject,null);
});
test('closing during detection discards late results and releases the video',async t=>{
 let resolve;const pending=new Promise(done=>{resolve=done;});const f=fixture(t,{detect:()=>pending}),found=[],camera=f.create(value=>{found.push(value);return true;});await camera.start();camera.stop();resolve([{rawValue:'late'}]);await Promise.resolve();await Promise.resolve();assert.deepEqual(found,[]);assert.equal(f.stopped(),1);assert.equal(f.video.srcObject,null);
});
test('an unrelated QR can be rejected while scanning continues for a valid code',async t=>{
 let frames=0;const f=fixture(t,{detect:async()=>[{rawValue:++frames===1?'unrelated':'pairing'}]}),found=[],camera=f.create(value=>{found.push(value);return value==='pairing';});await camera.start();await until(()=>f.stopped()===1);assert.deepEqual(found,['unrelated','pairing']);
});
test('unsupported browsers and insecure origins never request camera permission',async t=>{
 const f=fixture(t,{formats:[]});await assert.rejects(f.create().start(),/ne permet pas le scan/);assert.equal(f.requested(),0);
 Object.defineProperty(globalThis,'isSecureContext',{configurable:true,value:false});await assert.rejects(f.create().start(),/HTTPS/);assert.equal(f.requested(),0);
});
test('camera permission denial offers a useful fallback and detector errors release tracks',async t=>{
 const denial=new DOMException('Denied','NotAllowedError'),f=fixture(t,{permission:async()=>{throw denial;}});await assert.rejects(f.create().start(),error=>error===denial);assert.match(cameraErrorMessage(denial),/Autorise la caméra/);
});
test('detector failure stops the active stream before reporting it',async t=>{
 const failure=new Error('Detector failed'),f=fixture(t,{detect:async()=>{throw failure;}}),errors=[];await f.create(()=>false,error=>errors.push(error)).start();await until(()=>errors.length===1);assert.equal(errors[0],failure);assert.equal(f.stopped(),1);
});
