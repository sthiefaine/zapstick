'use client';

import {useEffect,useId,useMemo,useState,useSyncExternalStore} from 'react';
import {ArrowRight,Camera,Check,Copy,Link2,LoaderCircle,Monitor,QrCode,RefreshCw,ShieldCheck,Smartphone,Unplug,X} from 'lucide-react';
import QRCode from '@/vendor/qrcode';
import {usePreferences} from '@/components/preferences-provider';
import {useConfirmAction} from './confirm-action';
import {PairingScanner} from './pairing-scanner';
import {CollectionSyncClient,type SyncStatus} from '@/lib/stickers/sync-client';
import {recoveryCode} from '@/lib/stickers/sync-protocol';
import type {Collection} from '@/lib/stickers/types';
import './collection-sync.css';
import {ownMessage} from '@/lib/stickers/errors';

type Options={ready:boolean;collection:Collection;getCollection:()=>Collection;beforeRead:()=>Promise<unknown>;apply:(collection:Collection)=>void;disabled:()=>boolean};
export function useCollectionSync(options:Options){
 const [client]=useState(()=>new CollectionSyncClient(options));
 const state=useSyncExternalStore(client.subscribe,client.getSnapshot,client.getSnapshot);
 useEffect(()=>{client.configure(options);});
 useEffect(()=>{if(!options.ready)return;void client.start();return()=>client.stop();},[client,options.ready]);
 useEffect(()=>{client.changed();},[client,options.collection]);
 return {client,state};
}
type Sync=ReturnType<typeof useCollectionSync>;
/** Ordinary QR, rendered locally with rounded modules and intact finder patterns.
 * Decoration stays outside the four-module white quiet zone. */
export function ZapstickPairingCode({value,label}:{value:string;label:string}){
 const shape=useMemo(()=>{
  if(value.length>600||/[^\x20-\x7e]/.test(value))throw new Error('Ce lien ne peut pas être encodé.');
  const qr=new QRCode(0,3);qr.addData(value);qr.make();const size=qr.getModuleCount(),paths:string[]=[];
  const finder=(x:number,y:number)=>x<7&&y<7||x>=size-7&&y<7||x<7&&y>=size-7;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.isDark(y,x)&&!finder(x,y))paths.push(`M${x+4+.12} ${y+4}h.76q.12 0 .12.12v.76q0 .12-.12.12h-.76q-.12 0-.12-.12v-.76q0-.12.12-.12Z`);
  return {size,modules:paths.join('')};
 },[value]);
 const {size,modules}=shape;
 return <div className="sync-code-orbit"><div className="sync-code-frame"><svg className="sync-qr" xmlns="http://www.w3.org/2000/svg" role="img" aria-label={label} viewBox={`0 0 ${size+8} ${size+8}`}>
  <rect width={size+8} height={size+8} fill="#fff"/>
  <path d={modules} fill="#192b48"/>
  {[[4,4],[size-3,4],[4,size-3]].map(([x,y])=><g key={`${x}-${y}`}><rect x={x} y={y} width="7" height="7" rx="1" fill="#192b48"/><rect x={x+1} y={y+1} width="5" height="5" rx=".5" fill="white"/><rect x={x+2} y={y+2} width="3" height="3" rx=".45" fill="#192b48"/></g>)}
 </svg></div><span className="sync-orbit-spark sync-orbit-spark-one" aria-hidden="true">✦</span><span className="sync-orbit-spark sync-orbit-spark-two" aria-hidden="true">✧</span></div>;
}
const phaseLabel:Record<SyncStatus['phase'],string>={loading:'Ouverture de la synchronisation…',local:'Sur cet appareil',syncing:'Synchronisation…',synced:'Tout est à jour',offline:'En attente de connexion',error:'Synchronisation à vérifier'};
export function CollectionSyncSettings({sync,disabled=false}:{sync:Sync;disabled?:boolean}){
 const {t}=usePreferences(),confirm=useConfirmAction(),{client,state}=sync;
 const [recoveryOpen,setRecoveryOpen]=useState(false),[code,setCode]=useState(''),[copied,setCopied]=useState(false),[showSecret,setShowSecret]=useState(false),[help,setHelp]=useState(false),[localError,setLocalError]=useState('');
 const [scanning,setScanning]=useState(false),[linkOpen,setLinkOpen]=useState(false),[pairLink,setPairLink]=useState('');
 const inputId=useId(),busy=disabled||state.working||state.phase==='loading';
 const linkId=useId();
 const run=async(operation:()=>Promise<unknown>)=>{setLocalError('');try{await operation();}catch(error){if(error instanceof Error&&error.name!=='AbortError')setLocalError(ownMessage(error,'Une erreur est survenue.'));}};
 useEffect(()=>{if(state.credentials)void client.refreshDevices().catch(()=>{});},[client,state.credentials]);
 useEffect(()=>{if(!copied)return;const timeout=setTimeout(()=>setCopied(false),2500);return()=>clearTimeout(timeout);},[copied]);
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setCopied(true);}catch{setLocalError('Sélectionne le texte pour le copier.');}};
 return <section className="settings-group collection-sync" aria-labelledby="collection-sync-heading">
  <div className="sync-heading"><div className="sync-heading-icon"><Link2 size={21}/></div><div><h2 id="collection-sync-heading">{t('Ta collection, partout')}</h2><p>{t('Ton téléphone et ton PC. La même collection.')}</p></div><span className="sync-small-star" aria-hidden="true">✦</span></div>
  {state.available===false?<p className="sync-muted" role="status">{t('La synchronisation sera bientôt disponible sur ce site.')}</p>:<>
   <button className="button secondary full-width sync-scan-button" type="button" disabled={busy} aria-expanded={scanning} aria-controls={scanning?'sync-camera-panel':undefined} onClick={()=>setScanning(value=>!value)}><Camera size={20}/>{t('Scanner un QR code')}</button>
   {scanning?<PairingScanner onClose={()=>setScanning(false)} onDetected={value=>{setScanning(false);void run(()=>client.acceptPairLink(value));}}/>:null}
   <button className="settings-row" type="button" disabled={busy} aria-expanded={linkOpen} onClick={()=>setLinkOpen(value=>!value)}><Link2 size={18}/><span>{t('Coller un lien d’association')}</span><ArrowRight size={16}/></button>
   {linkOpen?<form className="sync-recovery" onSubmit={event=>{event.preventDefault();setScanning(false);void run(()=>client.acceptPairLink(pairLink));}}><label htmlFor={linkId}>{t('Lien d’association')}</label><textarea id={linkId} value={pairLink} onChange={event=>setPairLink(event.target.value)} rows={3} maxLength={2048} autoCapitalize="none" autoCorrect="off" spellCheck={false} required/><button className="button primary" type="submit" disabled={busy||!pairLink.trim()}>{t('Continuer')}</button></form>:null}
   {state.credentials?<>
    <div className={`sync-status sync-status-${state.phase}`} role="status">{state.phase==='syncing'?<LoaderCircle className="spin" size={17}/>:state.phase==='synced'?<Check size={17}/>:<ShieldCheck size={17}/>}<span>{t(phaseLabel[state.phase])}</span><button className="round-button" type="button" aria-label={t('Synchroniser maintenant')} disabled={busy||state.phase==='syncing'} onClick={()=>void run(()=>client.sync())}><RefreshCw size={17}/></button></div>
    <p className="sync-muted">{t('Chiffrée de bout en bout. Les changements se retrouvent à la prochaine ouverture, avec Internet.')}</p>
    <button className="settings-row" type="button" disabled={busy} onClick={()=>setHelp(v=>!v)} aria-expanded={help}><QrCode size={19}/><span>{t('Ajouter un appareil')}</span><ArrowRight size={16}/></button>
    {help?<div className="sync-help"><Monitor size={24}/><p>{t('Sur le nouvel appareil, ouvre Zapstick → Réglages → Afficher mon QR. Scanne ce code avec le téléphone qui possède ta collection.')}</p></div>:null}
    <h3 className="sync-subheading">{t('Mes appareils')}</h3>
    <ul className="sync-devices">{state.devices.map(device=><li key={device.id}><span className="sync-device-icon">{/Android|iPhone|iPad/i.test(device.name)?<Smartphone size={20}/>:<Monitor size={20}/>}</span><span><strong>{device.name}</strong>{device.id===state.credentials!.deviceId?<small>{t('Cet appareil')}</small>:null}</span><button className="round-button" type="button" disabled={busy} aria-label={t('Déconnecter {name}',{name:device.name})} onClick={()=>void run(async()=>{if(await confirm({title:t('Déconnecter cet appareil ?'),description:t('Ses éléments restent enregistrés localement. Les prochaines modifications ne seront plus synchronisées.')}))await client.disconnect(device.id);})}><Unplug size={17}/></button></li>)}</ul>
    {state.credentials.recovery?<><button className="settings-row" type="button" disabled={busy} onClick={()=>setShowSecret(v=>!v)} aria-expanded={showSecret}><ShieldCheck size={19}/><span>{t('Mon code de récupération')}</span><ArrowRight size={16}/></button>{showSecret?<div className="sync-recovery"><p>{t('Garde ce code dans un endroit privé. Il permet de retrouver ta collection sans tes appareils.')}</p><textarea readOnly aria-label={t('Code de récupération')} value={recoveryCode(state.credentials)} rows={3}/><button className="button secondary" type="button" onClick={()=>void copy(recoveryCode(state.credentials!))}><Copy size={16}/>{t(copied?'Copié':'Copier le code')}</button></div>:null}</>:<p className="sync-muted">{t('Le code de récupération est disponible sur l’appareil d’origine.')}</p>}
    <button className="sync-delete" type="button" disabled={busy} onClick={()=>void run(async()=>{if(await confirm({title:t('Supprimer la copie synchronisée ?'),description:t('Tous les appareils seront déconnectés. Leurs collections locales seront conservées.')}))await client.deleteRemote();})}>{t('Supprimer la copie synchronisée')}</button>
   </>:<>
    <p className="sync-muted">{t('Affiche ce code sur ton PC et scanne-le avec l’appareil photo de ton téléphone. Aucune inscription.')}</p>
    {state.pair?<div className="sync-pair-card">
     <span className="sync-pill"><span/>{t(state.pair.expired?'Code expiré':'Prêt à se connecter')}</span>
     {!state.pair.expired?<ZapstickPairingCode value={state.pair.url} label={t('QR code pour relier cet appareil')}/>:<div className="sync-expired"><RefreshCw size={35}/><p>{t('Ce QR code a expiré. Affiche un nouveau code.')}</p></div>}
     <div className="sync-pair-caption"><Smartphone size={19}/><span>{t('Scanne. Confirme. Retrouve tout.')}</span></div>
     <p className="sync-muted">{t('Code privé à usage unique, valable cinq minutes.')}</p>
     <details className="sync-link-fallback"><summary>{t('Le scan ne fonctionne pas ?')}</summary><p>{t('Ouvre ce lien sur le téléphone qui possède ta collection. Ne le partage pas publiquement.')}</p><textarea readOnly rows={3} aria-label={t('Lien d’association')} value={state.pair.url}/><button className="button secondary" type="button" onClick={()=>void copy(state.pair!.url)}><Copy size={16}/>{t(copied?'Copié':'Copier le lien')}</button></details>
     <div className="two-actions"><button className="button secondary" type="button" disabled={busy} onClick={()=>void run(()=>client.cancelPair())}>{t('Annuler')}</button><button className="button secondary" type="button" disabled={busy} onClick={()=>void run(()=>client.createPair())}><RefreshCw size={16}/>{t('Nouveau code')}</button></div>
    </div>:<button className="button primary full-width sync-primary" type="button" disabled={busy||state.available!==true} onClick={()=>void run(()=>client.createPair())}>{state.working?<LoaderCircle className="spin" size={19}/>:<QrCode size={21}/>}<span>{t('Afficher mon QR')}</span><span aria-hidden="true">✦</span></button>}
    <button className="settings-row" type="button" disabled={busy||!!state.pair||state.available!==true} onClick={()=>void run(()=>client.activate())}><ShieldCheck size={19}/><span>{t('Activer la synchronisation sur cet appareil')}</span><ArrowRight size={16}/></button>
    <button className="settings-row" type="button" disabled={busy||!!state.pair||state.available!==true} aria-expanded={recoveryOpen} onClick={()=>setRecoveryOpen(v=>!v)}><RefreshCw size={19}/><span>{t('Utiliser un code de récupération')}</span><ArrowRight size={16}/></button>
    {recoveryOpen?<form className="sync-recovery" onSubmit={event=>{event.preventDefault();void run(()=>client.recover(code));}}><label htmlFor={inputId}>{t('Code de récupération')}</label><textarea id={inputId} value={code} onChange={event=>setCode(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} rows={3} required/><button className="button primary" type="submit" disabled={busy||!code.trim()}>{t('Retrouver ma collection')}</button></form>:null}
   </>}
  </>}
  {state.notice?<p className="sync-notice" role="status"><Check size={17}/>{t(state.notice)}</p>:null}
  {localError||state.error?<div className="sync-error-retry"><p className="inline-error" role="alert">{t(localError||state.error)}</p><button className="button secondary" type="button" disabled={busy||state.phase==='syncing'} onClick={()=>void run(()=>client.retry())}><RefreshCw size={16}/>{t('Réessayer')}</button></div>:null}
 </section>;
}
export function IncomingSyncPair({sync}:{sync:Sync}){
 const {t}=usePreferences(),{client,state}=sync,incoming=state.incoming;
 const title=useId();
 useEffect(()=>{if(!incoming)return;const previous=document.activeElement;const timeout=setTimeout(()=>document.getElementById(title)?.focus(),0);return()=>{clearTimeout(timeout);if(previous instanceof HTMLElement)previous.focus();};},[incoming,title]);
 if(!incoming)return null;
 return <div className="sync-dialog-backdrop"><section className="sync-dialog" role="dialog" aria-modal="true" aria-labelledby={title} onKeyDown={event=>{if(event.key==='Escape'&&!state.working)client.dismissIncoming();if(event.key==='Tab'){const elements=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]'));const first=elements[0],last=elements.at(-1);if(!first){event.preventDefault();return;}if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}}}>
  <button className="round-button sync-dialog-close" type="button" aria-label={t('Annuler')} disabled={state.working} onClick={()=>client.dismissIncoming()}><X size={20}/></button>
  <div className="sync-dialog-art" aria-hidden="true"><Smartphone size={34}/><span>✦</span><Monitor size={42}/></div>
  <h2 id={title} tabIndex={-1}>{t('On relie tes appareils ?')}</h2>
  <p>{t('Autoriser {name} à accéder à ta collection ?',{name:incoming.name??t('ce nouvel appareil')})}</p>
  <p className="sync-muted">{t('Les collections seront fusionnées. Tes stickers, dossiers, favoris et sons resteront disponibles sur les deux appareils.')}</p>
  <div className="sync-private-note"><ShieldCheck size={18}/><span>{t('Association privée. Tu peux déconnecter cet appareil à tout moment.')}</span></div>
  {state.error?<div className="sync-error-retry"><p className="inline-error" role="alert">{t(state.error)}</p><button className="button secondary" type="button" disabled={state.working} onClick={()=>void client.retry().catch(()=>{})}><RefreshCw size={16}/>{t('Réessayer')}</button></div>:null}
  <div className="two-actions"><button className="button secondary" type="button" disabled={state.working} onClick={()=>client.dismissIncoming()}>{t('Annuler')}</button><button className="button primary" type="button" disabled={state.working||!incoming.name||state.available!==true} onClick={()=>void client.approve().catch(()=>{})}>{state.working?<LoaderCircle size={18} className="spin"/>:<Link2 size={18}/>} {t('Relier cet appareil')}</button></div>
 </section></div>;
}
