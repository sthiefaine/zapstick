type Detector={detect:(source:HTMLVideoElement)=>Promise<{rawValue:string}[]>};
type DetectorConstructor={new(options:{formats:string[]}):Detector;getSupportedFormats?:()=>Promise<string[]>};
const unsupported='Ce navigateur ne permet pas le scan. Utilise l’appareil photo du téléphone ou colle le lien d’association.';

export function cameraErrorMessage(error:unknown):string{
 if(error instanceof DOMException){
  if(error.name==='NotAllowedError'||error.name==='SecurityError')return 'Autorise la caméra dans ton navigateur, puis réessaie. Tu peux aussi coller le lien d’association.';
  if(error.name==='NotFoundError')return 'Aucune caméra disponible. Colle le lien d’association.';
  if(error.name==='NotReadableError')return 'La caméra est utilisée par une autre application. Ferme-la, puis réessaie.';
 }
 return error instanceof Error?error.message:'Impossible d’ouvrir la caméra. Tu peux coller le lien d’association.';
}

/** Local QR detection. Opening settings never starts a camera or requests access. */
export class PairingCamera{
 private stream?:MediaStream;
 private timer?:ReturnType<typeof setTimeout>;
 private stopped=false;
 private started=false;
 constructor(private video:HTMLVideoElement,private onResult:(value:string)=>boolean,private onError:(error:unknown)=>void){}
 async start(){
  if(this.started||this.stopped)return;this.started=true;
  try{
   if(globalThis.isSecureContext===false)throw new Error('La caméra nécessite HTTPS. Ouvre Zapstick avec son adresse https://.');
   const Native=(globalThis as typeof globalThis&{BarcodeDetector?:DetectorConstructor}).BarcodeDetector;
   if(!Native||!navigator.mediaDevices?.getUserMedia)throw new Error(unsupported);
   if(Native.getSupportedFormats&&!(await Native.getSupportedFormats()).includes('qr_code'))throw new Error(unsupported);
   if(this.stopped)return;
   const detector=new Native({formats:['qr_code']});
   const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});
   if(this.stopped){for(const track of stream.getTracks())track.stop();return;}
   this.stream=stream;this.video.srcObject=stream;await this.video.play();if(this.stopped)return;
   const scan=async()=>{
    if(this.stopped)return;
    try{
     if(this.video.readyState>=2){
      const results=await detector.detect(this.video);if(this.stopped)return;
      for(const result of results)if(this.onResult(result.rawValue)){this.stop();return;}
     }
    }catch(error){if(!this.stopped){this.stop();this.onError(error);}return;}
    if(!this.stopped)this.timer=setTimeout(()=>void scan(),200);
   };
   void scan();
  }catch(error){this.stop();throw error;}
 }
 stop(){
  if(this.stopped)return;this.stopped=true;clearTimeout(this.timer);
  for(const track of this.stream?.getTracks()??[])track.stop();this.stream=undefined;
  this.video.pause();this.video.srcObject=null;
 }
}
