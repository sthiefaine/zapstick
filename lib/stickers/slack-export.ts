import {SLACK_EXPORT_LIMITS,SLACK_EXPORT_MESSAGES,SlackExportError,type SlackExportErrorCode,type SlackExportResult,type SlackFit} from './slack-export-core';
export type {SlackExportResult,SlackFit} from './slack-export-core';
let active=false;
export async function exportSlackEmoji(blob:Blob,{fit='fill',signal,onProgress}:{fit?:SlackFit;signal?:AbortSignal;onProgress?:(percent:number)=>void}={}):Promise<SlackExportResult>{
 const check=()=>{if(signal?.aborted)throw new SlackExportError('cancelled');};check();
 if(active)throw new SlackExportError('busy');
 if(blob.size>SLACK_EXPORT_LIMITS.inputBytes)throw new SlackExportError('large');
 if(typeof Worker==='undefined'||typeof OffscreenCanvas==='undefined')throw new SlackExportError('unsupported');
 active=true;
 const notify=(value:number)=>{try{onProgress?.(value);}catch{/* Progress must not interrupt cleanup. */}};
 try{
  let input=blob,offset=0;
  if(blob.type.startsWith('video/')){const {convert,defaults}=await import('./convert');check();const result=await convert(blob,{...defaults,animated:true,duration:6},percent=>notify(Math.round(percent*.25)),signal);input=result.blob;offset=25;}
  check();notify(offset);
  return await new Promise<SlackExportResult>((resolve,reject)=>{
   let worker:Worker;try{worker=new Worker(new URL('./slack-export.worker.ts',import.meta.url),{type:'module'});}catch{reject(new SlackExportError('unsupported'));return;}
   let done=false,progress=offset;
   const finish=(error?:Error,result?:SlackExportResult)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);worker.onmessage=worker.onerror=worker.onmessageerror=null;worker.terminate();if(error)reject(error);else if(result){notify(100);resolve(result);}};
   const abort=()=>finish(new SlackExportError('cancelled'));
   const timer=setTimeout(()=>finish(new SlackExportError('timeout')),SLACK_EXPORT_LIMITS.timeoutMs);
   worker.onmessage=({data}:MessageEvent<{type:string;percent?:number;result?:SlackExportResult;code?:SlackExportErrorCode}>)=>{
    if(done)return;
    if(data.type==='progress'){progress=Math.max(progress,Math.min(99,offset+Math.round((data.percent??0)*(100-offset)/100)));notify(progress);return;}
    const result=data.result;
    if(data.type==='result'&&result&&result.blob instanceof Blob&&result.blob.size>0&&result.blob.size<SLACK_EXPORT_LIMITS.bytes&&result.width===128&&result.height===128&&Number.isInteger(result.frames)&&result.frames>=1&&result.frames<=50&&((result.extension==='png'&&result.blob.type==='image/png'&&result.frames===1)||(result.extension==='gif'&&result.blob.type==='image/gif')))finish(undefined,result);
    else finish(new SlackExportError(data.code&&Object.hasOwn(SLACK_EXPORT_MESSAGES,data.code)?data.code:'invalid'));
   };
   worker.onerror=worker.onmessageerror=()=>finish(new SlackExportError('invalid'));
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
   try{worker.postMessage({blob:input,fit});}catch{finish(new SlackExportError('invalid'));}
  });
 }finally{active=false;}
}
