import {copyFile,mkdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
const require=createRequire(import.meta.url);
const VERSION='1.5.0';
const manifest=require.resolve('@jsquash/webp/package.json');
if(JSON.parse(await readFile(manifest,'utf8')).version!==VERSION)throw new Error(`Expected @jsquash/webp ${VERSION}: update this script and lib/stickers/webp-software.ts together.`);
const source=path.join(path.dirname(manifest),'codec','enc');
const destination=path.resolve(`public/vendor/webp/${VERSION}`);
await mkdir(destination,{recursive:true});
// Safari cannot encode WebP from a canvas: the browser loads this encoder from our own origin instead.
for(const name of ['webp_enc.js','webp_enc.wasm','webp_enc_simd.js','webp_enc_simd.wasm'])await copyFile(path.join(source,name),path.join(destination,name));
await copyFile('public/licenses/jsquash-webp-Apache-2.0.txt',path.join(destination,'LICENSE.txt'));
await copyFile('public/licenses/libwebp-BSD-3-Clause.txt',path.join(destination,'LICENSE.libwebp.txt'));
console.log(`Local WebP encoder ${VERSION} assets prepared.`);
