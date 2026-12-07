import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),nodeRequire=createRequire(import.meta.url),cache=new Map();
let currentLocale='fr',simulateStarted=false,booleanStates=0;
function load(file){
 const absolute=path.resolve(root,file);
 if(cache.has(absolute))return cache.get(absolute).exports;
 const loaded={exports:{}};cache.set(absolute,loaded);
 const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const require=specifier=>{
  if(specifier==='react')return {...React,useState:initial=>{const state=React.useState(initial);if(typeof initial==='boolean'&&booleanStates++===0&&simulateStarted)return[true,state[1]];return state;}};
  if(specifier==='@/components/preferences-provider')return{usePreferences:()=>({locale:currentLocale,t:source=>source})};
  if(specifier.endsWith('.module.css'))return{};
  if(!specifier.startsWith('.')&&!specifier.startsWith('@/'))return nodeRequire(specifier);
  let target=specifier.startsWith('@/')?path.join(root,specifier.slice(2)):path.resolve(path.dirname(absolute),specifier);
  if(!path.extname(target))target+='.ts';
  return load(target);
 };
 new Function('require','module','exports',code)(require,loaded,loaded.exports);
 return loaded.exports;
}
const {IntroVideo}=load('components/zapstick/intro-video.tsx');

test('the film loads no MP4 or captions before a click and uses the matching local poster',()=>{
 for(const [locale,film] of [['fr','fr'],['en','en'],['pt-BR','pt-br'],['es','es'],['de','de'],['zh-CN','zh-cn'],['ja','ja'],['ru','ru']]){
  currentLocale=locale;
  booleanStates=0;
  const html=renderToStaticMarkup(React.createElement(IntroVideo,{active:true}));
  const video=html.match(/<video\b[^>]*>/)?.[0];assert.ok(video);
  assert.equal(/\ssrc=/.test(video),false,`${locale}: no video source before play`);
  assert.match(video,/preload="none"/);assert.match(video,/controls=""/);assert.match(video,/playsInline=""/);
  assert.equal(/autoPlay|autoplay/.test(video),false);
  assert.equal(html.includes('<track'),false);
  assert.ok(html.includes(`/videos/zapstick-intro-${film}.jpg`));
  assert.ok(html.includes('Lire le film de présentation de Zapstick'));
  assert.ok(html.includes('35 s'));assert.equal(html.includes('2 min'),false);
  assert.match(video,/poster="[^"\s]+\.jpg\?v=\d+"/);
  assert.equal((html.match(/Découvrir Zapstick/g)??[]).length,1);
 }
});

test('captions are available after play but stay off by default in every film language',()=>{
 simulateStarted=true;
 try{
  for(const [locale,film] of [['fr','fr'],['en','en'],['pt-BR','pt-br'],['es','es'],['de','de'],['zh-CN','zh-cn'],['ja','ja'],['ru','ru']]){
   currentLocale=locale;booleanStates=0;
   const html=renderToStaticMarkup(React.createElement(IntroVideo,{active:true}));
   const track=html.match(/<track\b[^>]*>/)?.[0];assert.ok(track);
   assert.match(track,/kind="captions"/);
   assert.ok(track.includes(`/videos/zapstick-intro-${film}.vtt`));
   assert.ok(track.includes(`srcLang="${locale}"`));
   assert.doesNotMatch(track,/\sdefault(?:\s|=|\/?>)/);
  }
 }finally{simulateStarted=false;booleanStates=0;}
});

test('eight localized caption tracks follow the 35-second cut and contain no fallback language',()=>{
 const storyboard=JSON.parse(fs.readFileSync(path.join(root,'scripts/intro/storyboard.json'),'utf8'));
 assert.equal(storyboard.duration,35);assert.equal(storyboard.fps,30);assert.equal(storyboard.bpm,150);
 assert.deepEqual(storyboard.locales,['fr','en','pt-BR','es','de','zh-CN','ja','ru']);
 assert.equal(storyboard.scenes[0].id,'link');assert.equal(storyboard.shots.length,26);
 let end=0;for(const shot of storyboard.shots){assert.equal(shot.start,end);assert.ok(shot.end>shot.start);assert.ok(shot.end-shot.start<=2);end=shot.end;}assert.equal(end,35);
 const seconds=value=>{const[h,m,s]=value.split(':').map(Number);return h*3600+m*60+s;};
 for(const locale of storyboard.locales){
  const content=fs.readFileSync(path.join(root,`public/videos/zapstick-intro-${locale.toLowerCase()}.vtt`),'utf8');
  const blocks=content.trim().split(/\n\n+/);assert.equal(blocks.shift(),'WEBVTT');assert.equal(blocks.length,storyboard.scenes.length);let end=0;
  assert.equal(content.includes('undefined'),false);
  for(const[index,block]of blocks.entries()){
   const[id,timing,...text]=block.split('\n'),scene=storyboard.scenes[index];const[from,to]=timing.split(' --> ').map(seconds);
   assert.equal(id,scene.id);assert.equal(from,end);assert.equal(from,scene.start);assert.equal(to,scene.end);assert.ok(to>from);
   assert.ok(text.includes(scene.text[locale].title));assert.ok(text.includes(scene.text[locale].body));end=to;
  }assert.equal(end,35);
 }
});
test('the audible montage follows the chosen excerpt and continues across its punch-in cut',()=>{
 const{audio,shots}=JSON.parse(fs.readFileSync(path.join(root,'scripts/intro/storyboard.json'),'utf8'));
 const first=audio.demos.find(d=>d.id==='mix-original'),second=audio.demos.find(d=>d.id==='mix-added');
 assert.equal(first.duration,audio.firstSeconds);assert.equal(Math.round((first.at+first.duration)*44100),Math.round(second.at*44100));
 assert.equal(second.start,audio.addedSourceStart);assert.equal(second.duration,audio.addedSeconds);
 assert.equal(first.duration+second.duration,audio.compositionSeconds);
 assert.equal(shots.find(s=>s.id==='listen-first').start,first.at);
 assert.equal(shots.find(s=>s.id==='listen-second').start,second.at);
 assert.equal(Math.round(shots.find(s=>s.id==='listen-punch').end*44100),Math.round((second.at+second.duration)*44100));
});
test('all display text is shaped with bundled font outlines, including CJK and Cyrillic',()=>{
 const copy=JSON.parse(fs.readFileSync(path.join(root,'scripts/intro/copy.json'),'utf8')),fonts=JSON.parse(fs.readFileSync(path.join(root,'scripts/intro/typography.json'),'utf8'));
 for(const[locale,labels]of Object.entries(copy)){
  const font=Object.values(fonts).find(f=>f.locales.includes(locale));assert.ok(font,locale);
  for(const text of Object.values(labels)){
   const layout=font.layouts[text];assert.ok(layout,`${locale}: ${text}`);assert.ok(layout.w>0&&layout.h>0);assert.ok(layout.paths.length);
   for(const[name]of layout.paths){assert.ok(font.glyphs[name]);assert.notEqual(name,'.notdef');}
  }
 }
});
