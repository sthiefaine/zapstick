// Self-hosted, cookie-free Umami analytics. The website id is public.
// Fragments and query strings can carry the collection key (#link=) or a private
// media token (#edit=, ?edit=): both exclusions below must stay enabled.
export const AUDIENCE_SCRIPT={
 defer:true,
 src:'https://stats.clairdev.com/script.js',
 'data-website-id':'44efc009-6ebf-4191-9fac-cdec37291364',
 'data-domains':'zapstick.clairdev.com',
 'data-exclude-search':'true',
 'data-exclude-hash':'true',
 'data-do-not-track':'true',
 'data-before-send':'zapstickAudience',
} as const;

// Umami draws a heatmap over the live page inside a frame: never count that view.
// The recorder (click and scroll heatmaps) ignores every option above and would
// send raw URLs, so it is loaded only on the real site without Do Not Track, and
// each of its requests is rewritten: path only, heatmap events only. Session
// replays are dropped here even if someone enables them in Umami. Fails closed.
// This inline script must stay before AUDIENCE_SCRIPT.
export const AUDIENCE_GUARD_SCRIPT=`(function(){
var framed=window.top!==window,dnt=navigator.doNotTrack||window.doNotTrack;
window.zapstickAudience=function(type,payload){return framed?null:payload};
if(location.hostname!=='${AUDIENCE_SCRIPT['data-domains']}'||framed||dnt==='1'||dnt==='yes')return;
var endpoint='https://stats.clairdev.com/api/record',send=window.fetch;
function drop(){return Promise.resolve(new Response('{}'))}
window.fetch=function(url,options){
if(url!==endpoint)return send.apply(window,arguments);
try{
var body=JSON.parse(options.body);
if(body.type!=='heatmap')return drop();
body.payload.events.forEach(function(event){var page=new URL(event.url);event.url=page.origin+page.pathname});
return send.call(window,url,Object.assign({},options,{body:JSON.stringify(body)}));
}catch(error){return drop()}};
window.addEventListener('load',function(){
var script=document.createElement('script');script.src='https://stats.clairdev.com/recorder.js';
script.setAttribute('data-website-id','${AUDIENCE_SCRIPT['data-website-id']}');document.head.appendChild(script)});
})();`;
