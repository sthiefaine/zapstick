export const SLACK_EXPORT_LIMITS={edge:128,bytes:128000,frames:50,inputBytes:20*1024*1024,timeoutMs:90000} as const;
export const SLACK_EXPORT_MESSAGES={
 unsupported:'L’export Slack nécessite un navigateur récent. Essaie Chrome, Edge ou Safari à jour.',
 invalid:'Impossible de lire ce média pour Slack. Essaie une autre image ou un GIF.',
 large:'Ce média est trop volumineux. Utilise un extrait plus court pour Slack.',
 empty:'Ce média est entièrement transparent. Ajoute une image visible avant de l’exporter.',
 output:'Impossible de réduire cet émoji sous 128 Ko. Essaie une animation plus simple.',
 timeout:'L’optimisation Slack prend trop de temps. Essaie un extrait plus court.',
 cancelled:'Optimisation Slack annulée.',
 busy:'Un émoji Slack est déjà en préparation.',
} as const;
export type SlackExportErrorCode=keyof typeof SLACK_EXPORT_MESSAGES;
export class SlackExportError extends Error{constructor(readonly code:SlackExportErrorCode){super(SLACK_EXPORT_MESSAGES[code]);this.name=code==='cancelled'?'AbortError':'SlackExportError';}}
export type SlackFit='fill'|'fit';
export type SlackExportResult={blob:Blob;extension:'png'|'gif';frames:number;width:128;height:128};
export type PixelBounds={x:number;y:number;width:number;height:number};
export function visibleBounds(rgba:Uint8Array|Uint8ClampedArray,width:number,height:number):PixelBounds|null{
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||rgba.length!==width*height*4)throw new SlackExportError('invalid');
 let left=width,top=height,right=-1,bottom=-1;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(rgba[(y*width+x)*4+3]>8){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);}
 return right<0?null:{x:left,y:top,width:right-left+1,height:bottom-top+1};
}
export function unionBounds(a:PixelBounds|null,b:PixelBounds|null):PixelBounds|null{
 if(!a)return b;if(!b)return a;
 const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
 return {x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,height:Math.max(a.y+a.height,b.y+b.height)-y};
}
/** Fixed coordinates for the whole loop avoid a different zoom on every frame. */
export function slackPlacement(bounds:PixelBounds,fit:SlackFit){
 const {x,y,width,height}=bounds,edge=SLACK_EXPORT_LIMITS.edge;
 if(fit==='fill'){const side=Math.min(width,height);return {sx:x+(width-side)/2,sy:y+(height-side)/2,sw:side,sh:side,dx:0,dy:0,dw:edge,dh:edge};}
 const scale=edge/Math.max(width,height),dw=width*scale,dh=height*scale;
 return {sx:x,sy:y,sw:width,sh:height,dx:(edge-dw)/2,dy:(edge-dh)/2,dw,dh};
}
/** Preserve every original delay when possible; otherwise sample the full loop,
 * including its first and last states, with the same total duration. */
export function slackSamples(durations:readonly number[],maximum:number=SLACK_EXPORT_LIMITS.frames){
 if(!durations.length||durations.some(value=>!Number.isFinite(value)||value<=0)||!Number.isInteger(maximum)||maximum<1)throw new SlackExportError('invalid');
 const total=durations.reduce((sum,value)=>sum+value,0);
 const count=Math.max(1,Math.min(maximum,durations.length,Math.floor(total/10)));
 if(count===durations.length)return durations.map((durationMs,sourceIndex)=>({sourceIndex,durationMs}));
 const ends:number[]=[];let elapsed=0;for(const value of durations)ends.push(elapsed+=value);
 const samples:{sourceIndex:number;durationMs:number}[]=[];let index=0,previousEnd=0;
 for(let slot=0;slot<count;slot++){
  const at=slot===count-1&&count>1?total-.001:slot*total/count;
  while(index<ends.length-1&&ends[index]<=at)index++;
  const end=Math.round((slot+1)*total/count),durationMs=end-previousEnd;previousEnd=end;
  const previous=samples.at(-1);if(previous?.sourceIndex===index)previous.durationMs+=durationMs;else samples.push({sourceIndex:index,durationMs});
 }
 return samples;
}
export const SLACK_GIF_PASSES=[{frames:50,colors:127},{frames:50,colors:63},{frames:40,colors:63},{frames:32,colors:31},{frames:24,colors:31},{frames:18,colors:31},{frames:12,colors:31},{frames:8,colors:15},{frames:4,colors:15},{frames:2,colors:15}] as const;
