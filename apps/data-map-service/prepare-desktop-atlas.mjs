import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atlasDigest } from './desktop-atlas.mjs';

const input=process.argv[2];
if(!input)throw new Error('用法：node prepare-desktop-atlas.mjs <用户指定的桌面 HTML>');
const bytes=await readFile(input);
const sha=value=>createHash('sha256').update(value).digest('hex');
if(sha(bytes)!==atlasDigest)throw new Error('输入与已适配版本不同，请核对原图后更新适配。');
const target=fileURLToPath(new URL('../../artifacts/data-map-service/source/desktop-atlas-20261128.html',import.meta.url));
await mkdir(path.dirname(target),{recursive:true});
try{await writeFile(target,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}
if(sha(await readFile(target))!==atlasDigest)throw new Error('目标已有不同内容，已保留原文件。');
console.log('已核对地图快照：'+target);
