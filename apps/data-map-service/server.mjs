import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { configureMap } from './config.mjs';
import { openFrozenMap, applyWorkspace } from './frozen-site.mjs';
import { fieldGovernance, governanceExport } from './field-governance.mjs';
import { ReviewError } from '../data-lineage-review-service/store.mjs';

import { catalogVersion, catalogVersionParts, digest, loadMesProcess } from './mes-process.mjs';

const config=configureMap();
const [{ handleReviewRequest,reviewContextForMap },{assets,sendArchitectureDataset},{json,send},frozen,{handleAtlas,atlasRedirect}] = await Promise.all([
  import('../data-lineage-review-service/server.mjs'),import('../data-lineage-review-service/web.mjs'),
  import('../data-lineage-review-service/http-interface.mjs'),openFrozenMap(config.siteDir),import('./desktop-atlas.mjs')
]);
async function readMesCandidate() {
  if (!config.mesProcessPath) return null;
  try {
    const parts = await Promise.all(catalogVersionParts.map(async ([, env]) => digest(await readFile(process.env[env]))));
    return await loadMesProcess(config.mesProcessPath, {...reviewContextForMap, directoryDigest:catalogVersion(parts)});
  } catch (error) {
    console.error('MES 业务流快照无法读取', error.code ?? error.name);
    return null;
  }
}
const mes = await readMesCandidate();
const mapFiles = new Map([
  ['/foundation/tokens.css',['foundation/tokens.css','text/css']],
  ['/foundation/components.css',['foundation/components.css','text/css']],
  ['/workspace.js',['workspace.js','text/javascript']],['/workspace.css',['workspace.css','text/css']],
  ['/navigation.js',['navigation.js','text/javascript']],['/view-bridge.js',['view-bridge.js','text/javascript']],
  ['/governance',['catalog.html','text/html']],['/catalog.js',['catalog.js','text/javascript']]
]);
if (config.mesProcessPath) {
  for (const [route, file, type] of [
    ['/mes-process','mes-process.html','text/html'],
    ['/mes-process.css','mes-process.css','text/css'],
    ['/mes-process.js','mes-process.js','text/javascript'],
    ['/mes-process-scene.mjs','mes-process-scene.mjs','text/javascript'],
    ['/mes-trace.js','mes-trace.js','text/javascript']
  ]) mapFiles.set(route,[file,type]);
}
const topics=Object.keys(frozen.manifest.files).filter(route=>route.endsWith('.html'));
const pages=new Set(['/','/atlas','/atlas/examples/material','/trace','/governance','/architecture',...topics]);
if (config.mesProcessPath) pages.add('/mes-process');
const shell=(await readFile(new URL('./public/shell.html',import.meta.url),'utf8'))
  .replace('__MES_NAV__', config.mesProcessPath ? '<a class="map-nav-link" href="/mes-process">MES 业务流</a>' : '')
  .replace('__MAP_ROUTES__',JSON.stringify({topics,aliases:frozen.redirects,mesProcess:!!config.mesProcessPath}).replaceAll('<','\\u003c'));
const viewHeaders={'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"};
const sharedReads=new Set(['/api/health','/api/fields','/api/catalog','/api/catalog-audit','/api/catalog-audit/pending-names.csv',
  '/api/lineage/summary','/api/lineage/search','/api/lineage/trace','/api/lineage/export','/api/lineage-candidates']);
const server=http.createServer(async (request,response)=>{
  try {
    const host=request.headers.host;
    if(!config.hosts.has(host)) return json(response,403,{message:'请使用已登记的地图地址和端口。'});
    if(!request.url?.startsWith('/')||request.url.startsWith('//')) return json(response,400,{message:'地图地址无效。'});
    const url=new URL(request.url,'http://'+host);
    const read=request.method==='GET'||request.method==='HEAD';
    if(!read && request.method!=='POST') return json(response,405,{message:'不支持此操作。'});
    if(!read && request.headers.origin!==url.origin) return json(response,403,{message:'请从当前地图页面提交。'});
    const embedded=url.pathname.startsWith('/_view/');
    if(embedded) {
      url.pathname=url.pathname.slice('/_view'.length);
      if(!read || !pages.has(url.pathname)) return json(response,404,{message:'工作区页面不存在。'});
    }
    const route=url.pathname;
    if(read && route === '/mes-process' && mes) {
      const params = new URLSearchParams({mes:'1',flow:'1'});
      for (const [from,to] of [['version','version'],['object','mesObject'],['behavior','mesBehavior'],['branches','branches']]) {
        if (url.searchParams.has(from)) params.set(to,url.searchParams.get(from));
      }
      return send(response,302,'text/plain','',{Location:(embedded?'/_view':'')+'/atlas?'+params});
    }
    if(read && pages.has(route)) {
      const redirect=atlasRedirect(url);
      if(redirect) return send(response,302,'text/plain','',{Location:(embedded?'/_view':'')+redirect});
      if(!embedded) return send(response,200,'text/html; charset=utf-8',request.method==='HEAD'?'':shell,
        {'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    }
    if(route==='/' || route==='/atlas' || route.startsWith('/atlas/') || route.startsWith('/api/atlas/') || ['/atlas-ui.css','/atlas-ui.js'].includes(route)) {
      if(await handleAtlas(request,response,url,config.dataDir,mes?.model)) return;
    }
    if(read && route==='/api/mes-process' && config.mesProcessPath) {
      const headers = {'Cache-Control':'no-store'};
      const version = url.searchParams.get('version');
      const field = url.searchParams.get('field');
      if(!mes) return json(response,503,{message:'MES 业务流候选快照暂不可用。'},headers);
      if(version !== null && version !== mes.model.version) {
        return json(response,404,{message:'该业务流版本当前不可用。',version:mes.model.version},headers);
      }
      if(request.method==='HEAD') return send(response,200,'application/json','',headers);
      if(field !== null) return json(response,200,{version:mes.model.version,behaviors:mes.forField(field)},headers);
      return json(response,200,mes.model,headers);
    }
    if(read && route==='/healthz') {
      const {files,...summary}=frozen.manifest;
      return json(response,200,{...summary,status:'ok',service:'infomat-data-map',files:Object.keys(files).length,
        frozenRevision:summary.revision,legacyDefaultView:summary.default_view,default_view:'desktop_atlas',
        current_database_verified:false,business_accepted:false,governanceStorage:config.network==='lan'?'dedicated-sqlite':'isolated-sqlite',
        ...(config.mesProcessPath ? {mesProcess:mes ? {version:mes.model.version,snapshotSha256:mes.model.snapshotSha256,atlasCoupled:true} : {status:'unavailable'}} : {})});
    }
    if(read && route==='/matrix') {
      const target=new URL(url);target.port=String(config.matrixPort);
      return send(response,302,'text/plain','',{Location:target.href});
    }
    if(read && mapFiles.has(route)) {
      const [file,type]=mapFiles.get(route);
      const body=await readFile(new URL('./public/'+file,import.meta.url));
      return send(response,200,type+'; charset=utf-8',request.method==='HEAD'?'':type==='text/html'?applyWorkspace(body):body,embedded?viewHeaders:undefined);
    }
    if(read && route==='/architecture/dataset') return sendArchitectureDataset(response,url.searchParams.get('model')||'main');
    if(read && (route==='/field-presentation.js'||route==='/trace'||route==='/trace.js'||route==='/trace.css'||route==='/architecture'||route.startsWith('/architecture/'))) {
      const asset=assets.get(route);
      if(asset) {
        let body = asset[0].startsWith('text/html') ? applyWorkspace(asset[1]) : asset[1];
        if(route==='/trace' && config.mesProcessPath) {
          body = Buffer.from(body.toString('utf8').replace('</head>','<link rel="stylesheet" href="/mes-process.css"><script defer src="/mes-trace.js"></script></head>'));
        }
        return send(response,200,asset[0],request.method==='HEAD'?'':body,embedded?viewHeaders:undefined);
      }
    }
    if(read && ['/api/governance/export','/api/export'].includes(route)) {
      return json(response,200,governanceExport(reviewContextForMap),{'Content-Disposition':'attachment; filename="map-governance-history.json"'});
    }
    const field=route.match(/^\/api\/fields\/([^/]+)\/governance$/);
    if(field && ['GET','POST'].includes(request.method)) return json(response,200,await fieldGovernance(request,reviewContextForMap,decodeURIComponent(field[1])));
    const reviewRoute=route==='/api/architecture/reviews'||/^\/api\/items\/[^/]+\/reviews$/.test(route)||/^\/api\/lineage\/relations(?:\/REL-[a-f0-9]{32})?$/.test(route);
    if((read && (sharedReads.has(route)||/^\/api\/fields\/[^/]+\/name-reference$/.test(route))) || reviewRoute ||
        (request.method==='POST' && route==='/api/lineage-candidates/validate')) return handleReviewRequest(request,response);
    if(read && route==='/favicon.ico') return send(response,204,'image/x-icon','');
    if(read && frozen.serve(request,response,url)) return;
    return json(response,404,{message:'地图入口或治理对象不存在。'});
  } catch(error) {
    if(!response.headersSent) json(response,error instanceof ReviewError ? error.status : 500,{message:error instanceof ReviewError?error.message:'地图请求未完成。'});
    else response.destroy();
    if(!(error instanceof ReviewError)) console.error(error);
  }
});
server.requestTimeout=20000;
server.headersTimeout=10000;
server.listen(config.port,config.bind,()=>console.log('Data map listening on http://'+config.bind+':'+config.port));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>reviewContextForMap.store.close()));
