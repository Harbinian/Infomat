import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { snapshotPaths } from './config.mjs';
import { validateSnapshot } from './mes-process.mjs';

const root=await realpath(fileURLToPath(new URL('../../',import.meta.url)));
const base='infomat-data-lineage-review-api:model-governance-20261130';
const baseId='sha256:9531754e43b6b5a5c99d25d94bdb7bfee96c20b8cd92256c7e5648462cca21b9';
const frozenRoot='artifacts/data-map/docker-9997/terminology-context-20261125/site';
const mapApp='apps/data-map-service', reviewApp='apps/data-lineage-review-service';
const files=new Set();
function add(dir,names){for(const name of names)files.add(dir+'/'+name);}
add(mapApp,['server.mjs','config.mjs','desktop-atlas.mjs','field-governance.mjs','frozen-site.mjs','healthcheck.mjs','migrate-history.mjs','prepare-storage.mjs']);
add(mapApp,['mes-process.mjs']);
for (const app of [mapApp, reviewApp]) add(app+'/public/foundation',['tokens.css','components.css']);
add(mapApp+'/public',['mes-atlas.js','mes-trace.js','mes-process.css','mes-process.html','mes-process.js','mes-process-scene.mjs']);
const mesSnapshot='artifacts/data-map-service/mes-process/2026-12-02.v1/snapshot.json';
files.add(mesSnapshot);
add(mapApp+'/public',['atlas-controls.html','atlas-layers.js','atlas-names.js','atlas-ui.css','atlas-ui.js','catalog.html','catalog.js','workspace.css','workspace.js','shell.html','navigation.js','view-bridge.js']);
add(reviewApp,['architecture-catalog.mjs','architecture-review.mjs','batch-report.mjs','report-csv.mjs','candidates.mjs','catalog-audit.mjs',
  'field-usage.mjs','http-interface.mjs','json-catalog.mjs','lineage-graph.mjs','lineage-review.mjs','presentation.mjs','review-context.mjs',
  'server.mjs','store.mjs','catalog-reader.mjs','web.mjs','joint-review-preparation-batch.json']);
add(reviewApp+'/public',['index.html','matrix.html','trace.html','app.js','audit-ui.js','candidates.js','comparison.js',
  'field-presentation.js','review-model.js','style.css','trace.js','trace.css']);
add(reviewApp+'/public/architecture',['app.mjs','scene.mjs','model.mjs','rollup.mjs','business-view.mjs','field-picker.mjs',
  'governance.mjs','governance.css','styles.css','example.json','icons.svg','input-inventory.mjs','index.html']);
add(reviewApp+'/node_modules/three',['LICENSE','build/three.core.js','build/three.module.js']);
add('artifacts/data-lineage-review-service',Object.values(snapshotPaths));
add('artifacts/data-map-service/source',['desktop-atlas-20261128.html']);
const manifest=JSON.parse(await readFile(path.join(root,frozenRoot,'site-manifest.json'),'utf8'));
add(frozenRoot,['site-manifest.json']);
for(const entry of Object.values(manifest.files)){
  if(typeof entry.file!=='string' || entry.file.includes('\\') || path.posix.isAbsolute(entry.file) ||
      entry.file.split('/').some(part=>!part||part.startsWith('.')) || !/\.(?:html|svg|png|md|json|zip)$/i.test(entry.file)) {
    throw new Error('静态资料包的文件范围无效。');
  }
  add(frozenRoot,[entry.file]);
}
const dir=path.join(root,'artifacts/data-map-service/docker-builds');
await mkdir(dir,{recursive:true});
const context=await mkdtemp(path.join(dir,'release-'));
const hash=createHash('sha256');hash.update(baseId);
const content=[];
for(const file of [...files].sort()) {
  const absolute=path.join(root,...file.split('/'));
  if(path.relative(absolute,await realpath(absolute))!=='') throw new Error('打包文件不得跳转到其他位置。');
  const bytes=await readFile(absolute),digest=createHash('sha256').update(bytes).digest('hex');
  if(file===mesSnapshot) validateSnapshot(JSON.parse(bytes));
  if(file.startsWith(frozenRoot+'/') && !file.endsWith('/site-manifest.json')) {
    const name=file.slice(frozenRoot.length+1);
    if(!Object.values(manifest.files).some(row=>row.file===name&&row.sha256===digest&&row.bytes===bytes.length)) throw new Error('静态文件与来源清单不符。');
  }
  const target=path.join(context,'bundle',file);
  await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes,{flag:'wx'});
  hash.update(file+'\0'+digest+'\n');content.push({file,sha256:digest,bytes:bytes.length});
}
const recipe=await readFile(path.join(root,mapApp,'Dockerfile'));
await writeFile(path.join(context,'Dockerfile'),recipe,{flag:'wx'});hash.update(recipe);
const digest=hash.digest('hex'),image='infomat/data-map-governance:release-'+digest.slice(0,16);
if(process.argv.includes('--build')){
  const docker=(args,stdio='pipe')=>execFileSync('docker',args,{stdio,encoding:'utf8',windowsHide:true});
  if(docker(['image','inspect',base,'--format','{{.Id}}']).trim()!==baseId) throw new Error('本地 Node 基础镜像身份变化。');
  docker(['build','--pull=false','--network=none','--build-arg','NODE_RUNTIME='+base,
    '--label','org.infomat.data-map.bundle='+digest,'--tag',image,context],'inherit');
}
const result={image,sourceDigest:digest,baseId,context,files:content.length,bytes:content.reduce((total,row)=>total+row.bytes,0)};
await writeFile(context+'.json',JSON.stringify({...result,content},null,2),{flag:'wx'});
console.log(JSON.stringify(result));
