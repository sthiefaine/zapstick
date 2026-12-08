'use client';

import {useEffect,useRef,useState} from 'react';
import {Camera,LoaderCircle,X} from 'lucide-react';
import {usePreferences} from '@/components/preferences-provider';
import {PairingCamera,cameraErrorMessage} from '@/lib/stickers/qr-scanner';
import {parsePairingLink} from '@/lib/stickers/sync-protocol';

export function PairingScanner({onDetected,onClose}:{onDetected:(value:string)=>void;onClose:()=>void}){
 const {t}=usePreferences(),video=useRef<HTMLVideoElement>(null),callbacks=useRef({onDetected,onClose});
 const [ready,setReady]=useState(false),[error,setError]=useState('');
 useEffect(()=>{callbacks.current={onDetected,onClose};},[onDetected,onClose]);
 useEffect(()=>{
  const element=video.current;if(!element)return;let active=true;
  const fail=(error:unknown)=>{if(active)setError(cameraErrorMessage(error));};
  const camera=new PairingCamera(element,value=>{
   try{parsePairingLink(value,window.location.origin);}catch(error){fail(error);return false;}
   callbacks.current.onDetected(value);return true;
  },fail);
  const deadline=setTimeout(()=>{camera.stop();fail(new Error('La caméra n’a pas répondu. Ferme le scan et réessaie.'));},30000);
  void camera.start().then(()=>{clearTimeout(deadline);if(active)setReady(true);},error=>{clearTimeout(deadline);fail(error);});
  const leave=()=>{camera.stop();callbacks.current.onClose();};
  const hide=()=>{if(document.hidden)leave();};
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',leave);
  return()=>{active=false;clearTimeout(deadline);camera.stop();document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',leave);};
 },[]);
 return <div className="sync-scanner" id="sync-camera-panel">
  <div className="sync-scanner-heading"><Camera size={19}/><strong>{t('Scanner un QR code')}</strong><button className="round-button" type="button" aria-label={t('Fermer le scan')} onClick={onClose}><X size={19}/></button></div>
  <div className="sync-camera-view"><video ref={video} muted playsInline autoPlay aria-label={t('Aperçu de la caméra pour scanner le QR code')}/><span className="sync-camera-target" aria-hidden="true"/>{!ready&&!error?<span className="sync-camera-wait" role="status"><LoaderCircle className="spin" size={24}/>{t('Ouverture de la caméra…')}</span>:null}</div>
  <p className="sync-muted">{t('Vise le QR code affiché dans les réglages de l’autre appareil.')}</p>
  <p className="sync-muted">{t('Le scan reste sur ton téléphone. Aucune image n’est envoyée.')}</p>
  {error?<p className="inline-error" role="alert">{t(error)}</p>:null}
 </div>;
}
