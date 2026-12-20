'use client';

import {useEffect,useRef,useState} from 'react';
import {Check,Crop,Download,LoaderCircle,X} from 'lucide-react';
import {usePreferences} from '@/components/preferences-provider';
import {download} from '@/lib/stickers/store';
import type {Sticker} from '@/lib/stickers/types';
import type {SlackExportResult,SlackFit} from '@/lib/stickers/slack-export';
import {Media,mediaBlob} from './media';
import './slack-download.css';
import {ownMessage} from '@/lib/stickers/errors';

type Prepared=SlackExportResult&{fit:SlackFit;source?:Blob;src?:string};
export function SlackDownload({sticker,disabled=false,onBusy}:{sticker:Sticker;disabled?:boolean;onBusy?:(busy:boolean)=>void}){
 const {t}=usePreferences(),[open,setOpen]=useState(false),[fit,setFit]=useState<SlackFit>('fill'),[progress,setProgress]=useState<number|null>(null),[result,setResult]=useState<Prepared|null>(null),[error,setError]=useState('');
 const operation=useRef<AbortController|null>(null),busyCallback=useRef(onBusy);
 useEffect(()=>{busyCallback.current=onBusy;},[onBusy]);
 useEffect(()=>()=>{operation.current?.abort();operation.current=null;busyCallback.current?.(false);},[sticker.blob,sticker.src]);
 const prepared=result?.source===sticker.blob&&result?.src===sticker.src&&result?.fit===fit?result:null;
 async function prepare(next:SlackFit){
  if(disabled||operation.current)return;
  setFit(next);setOpen(true);setError('');if(result?.source===sticker.blob&&result?.src===sticker.src&&result?.fit===next)return;
  const controller=new AbortController();operation.current=controller;setProgress(0);busyCallback.current?.(true);
  try{
   const {exportSlackEmoji}=await import('@/lib/stickers/slack-export'),source=await mediaBlob(sticker);
   if(controller.signal.aborted)return;
   const output=await exportSlackEmoji(source,{fit:next,signal:controller.signal,onProgress:value=>{if(!controller.signal.aborted)setProgress(Math.round(value));}});
   if(!controller.signal.aborted)setResult({...output,fit:next,source:sticker.blob,src:sticker.src});
  }catch(error){if(!controller.signal.aborted)setError(ownMessage(error,'Impossible de préparer cet émoji Slack.'));}
  finally{if(operation.current===controller){operation.current=null;setProgress(null);busyCallback.current?.(false);}}
 }
 function close(){operation.current?.abort();setOpen(false);}
 return <div className="slack-download">
  <button type="button" className="button secondary full-width" disabled={disabled||progress!==null} aria-expanded={open} onClick={()=>void prepare(fit)}><Crop size={18}/>{t('Optimiser pour Slack')}</button>
  {open?<section className="slack-export-panel" aria-label={t('Émoji Slack')} aria-busy={progress!==null}>
   <div className="slack-export-heading"><strong>{t('Émoji Slack')}</strong><button className="round-button" type="button" aria-label={t('Fermer l’export Slack')} onClick={close}><X size={18}/></button></div>
   <p>{t('128 × 128 px · moins de 128 Ko · PNG ou GIF')}</p>
   <div className="segmented slack-fit" role="group" aria-label={t('Cadrage pour Slack')}><button type="button" aria-pressed={fit==='fill'} className={fit==='fill'?'selected':''} disabled={disabled||progress!==null} onClick={()=>void prepare('fill')}>{t('Remplir le carré')}</button><button type="button" aria-pressed={fit==='fit'} className={fit==='fit'?'selected':''} disabled={disabled||progress!==null} onClick={()=>void prepare('fit')}>{t('Tout conserver')}</button></div>
   <p className="slack-export-hint">{t(fit==='fill'?'Les marges transparentes sont retirées. Les bords peuvent être recadrés pour remplir le carré.':'Les marges transparentes sont retirées et toute l’image est conservée, sans déformation.')}</p>
   {progress!==null?<div className="slack-export-progress" role="status"><LoaderCircle size={23} className="spin"/><span>{t('Optimisation Slack… {percent} %',{percent:progress})}</span><button className="quiet-button" type="button" onClick={close}>{t('Annuler')}</button></div>:prepared?<>
    <div className="slack-export-preview checker"><Media sticker={{...sticker,name:t('Aperçu de l’émoji Slack'),blob:prepared.blob,src:undefined,mime:prepared.blob.type,kind:prepared.extension==='gif'?'animated':'static'}} className="slack-preview-image"/></div>
    <p className="slack-export-ready"><Check size={16}/>{t('{format} · {size} Ko · prêt pour Slack',{format:prepared.extension.toUpperCase(),size:(prepared.blob.size/1024).toFixed(1)})}</p>
    <button className="button primary full-width" type="button" disabled={disabled} onClick={()=>download(prepared.blob,`${sticker.name.replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,70)||'emoji'}-slack.${prepared.extension}`)}><Download size={18}/>{t('Télécharger pour Slack')}</button>
   </>:null}
   {sticker.sound?<p className="slack-export-hint">{t('Les émojis Slack sont muets. L’animation est conservée.')}</p>:null}
   {error?<><p className="inline-error" role="alert">{t(error)}</p><button className="button secondary" type="button" disabled={disabled} onClick={()=>void prepare(fit)}>{t('Réessayer')}</button></>:null}
  </section>:null}
 </div>;
}
