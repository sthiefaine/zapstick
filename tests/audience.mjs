import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

const source=ts.transpileModule(await readFile(new URL('../lib/audience.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {AUDIENCE_GUARD_SCRIPT}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const endpoint='https://stats.clairdev.com/api/record';
function run({hostname='zapstick.clairdev.com',doNotTrack=null,framed=false}={}){
 const sent=[],loaded=[],original=async(...args)=>{sent.push(args);return new Response('{}');};
 const window={fetch:original,addEventListener:(_,callback)=>callback()};window.top=framed?{}:window;
 const document={createElement:()=>({setAttribute(){}}),head:{appendChild:script=>loaded.push(script.src)}};
 new Function('window','location','navigator','document',AUDIENCE_GUARD_SCRIPT)(window,{hostname},{doNotTrack},document);
 return {window,sent,loaded,original};
}
test('heatmap requests carry neither fragments nor query strings, and replays never leave',async()=>{
 const {window,sent,loaded}=run();
 assert.deepEqual(loaded,['https://stats.clairdev.com/recorder.js']);
 const event=url=>({type:'click',url});
 await window.fetch(endpoint,{body:JSON.stringify({type:'record',payload:{events:[{}]}})});
 await window.fetch(endpoint,{body:'unreadable'});
 assert.equal(sent.length,0);
 await window.fetch(endpoint,{body:JSON.stringify({type:'heatmap',payload:{events:[event('https://zapstick.clairdev.com/fr?edit=secret#link=key')]}})});
 assert.deepEqual(JSON.parse(sent[0][1].body).payload.events,[event('https://zapstick.clairdev.com/fr')]);
 await window.fetch('/api/other',{body:'untouched'});
 assert.deepEqual(sent[1],['/api/other',{body:'untouched'}]);
});
test('nothing is loaded off the real site, in a frame or under Do Not Track',()=>{
 for(const options of [{hostname:'localhost'},{framed:true},{doNotTrack:'1'}]){
  const {window,loaded,original}=run(options);
  assert.deepEqual(loaded,[]);assert.equal(window.fetch,original);
  assert.equal(window.zapstickAudience('event',{url:'x'})===null,Boolean(options.framed));
 }
});
