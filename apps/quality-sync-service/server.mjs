import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPartLookup, createReadOnlyPreview, createWorkflow, RequestError, systems, validatePart, validateTarget } from './workflow.mjs';
import { connectionConfig, connectionTargets, createLookupAdapters, createSqlAdapters } from './sqlserver.mjs';
import { kfuConflict } from './upstream.mjs';
import { createCertificateReader } from './esweb-certificate.mjs';
import { runCurrentCertificateExport } from './scripts/check-current-certificate-export.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const publicFiles = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/session-ui.js',['session-ui.js','text/javascript']],
  ['/kfu-check.js',['kfu-check.js','text/javascript']],
  ['/styles.css',['styles.css','text/css']]]);
const platformFiles = new Map([['/platform.html',['platform.html','text/html']],['/platform.js',['platform.js','text/javascript']],
  ['/platform.css',['platform.css','text/css']],['/transfer.html',['transfer.html','text/html']],
  ['/transfer.js',['transfer.js','text/javascript']]]);
const platformPostRoutes = new Map([
  ['/api/platform/history',{keys:['part'],method:'history'}],
  ['/api/platform/detail',{keys:['part','id'],method:'detail'}],
  ['/api/platform/save',{keys:['part','id'],method:'save'}],
]);
const writeRoutes = new Map([
  ['/api/platform/write-access',{keys:['part'],method:'writeAccess'}],
  ['/api/platform/execute',{keys:['part','id','target','confirmedTarget'],method:'execute'}],
  ['/api/platform/operations',{keys:['part'],method:'operations'}],
  ['/api/platform/operation',{keys:['part','id'],method:'operation'}],
  ['/api/platform/recheck',{keys:['part','id'],method:'recheck'}],
  ['/api/platform/check-export',{keys:['part','id','instance','directory'],method:'checkExport'}],
  ['/api/platform/record-export',{keys:['part','id','instance','directory'],method:'recordExport'}],
  ['/api/platform/manual-complete',{keys:['part','id'],booleans:['confirmedFresh'],method:'manualComplete'}],
]);
const transferRoutes = new Map([
  ['/api/platform/transfer-preview',{keys:['part','target'],method:'previewTransfer'}],
  ['/api/platform/transfer-execute',{keys:['part','id','target','confirmedTarget'],method:'executeTransfer'}],
  ['/api/platform/transfer-history',{keys:['part'],method:'transferHistory'}],
  ['/api/platform/transfer-detail',{keys:['part','id'],method:'transferDetail'}],
]);
const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function requirePreviewPart(desk,part) {
  if (desk.previewScope !== 'selected-part' && part !== desk.previewPart)
    throw new RequestError(403,'本次操作仅开放指定的零件编号。');
  validatePart(part);
}
async function platformWriteAccess(desk,part,snapshot,fresh=false) {
  try {
    const report = typeof desk.writeAccess === 'function' ? await desk.writeAccess(part,snapshot,fresh) : desk.writeAccess;
    if (report?.part === part && Array.isArray(report.domains) && report.domains.length === systems.length &&
        systems.every(name=>report.domains.some(domain=>domain?.name === name && Array.isArray(domain.fields)))) {
      const allowed = report.allowed === true && report.domains.every(domain=>domain.allowed === true &&
        domain.fields.length > 0 && domain.fields.every(field=>field.read === true && field.update === true && field.writableDatabase === true));
      return {part:report.part,allowed,domains:report.domains};
    }
  } catch { /* Infrastructure errors must never grant access or disclose driver details. */ }
  return {part,allowed:false,domains:[],reason:'暂未取得本件完整的三库字段权限结果，请重新查询。'};
}
async function handlePlatformOperation(platform, method, data) {
  const {part,id,target} = data;
  if (id !== undefined && !operationId.test(id)) throw new RequestError(400,'调整单或预览标识无效。');
  switch (method) {
    case 'operations': return {operations:await platform.operations(part)};
    case 'operation': return platform.operation(part,id);
    case 'recheck': return platform.recheck(part,id);
    case 'previewTransfer':
      validateTarget(target);
      return platform.previewTransfer(part,target);
    case 'transferHistory': return {operations:await platform.transferHistory(part)};
    case 'transferDetail': return platform.transferDetail(part,id);
    case 'executeTransfer':
    case 'execute':
      validateTarget(target);
      if (target !== data.confirmedTarget) throw new RequestError(400,'确认输入的质量编号须与本次目标相同。');
      return platform[method](part,id,target,true);
    case 'manualComplete':
      if (!data.confirmedFresh) throw new RequestError(400,'请先确认已从改号后的在办原表重新导出全部证书。');
      return platform.manualComplete(part,id,{confirmedFresh:true});
    case 'checkExport':
    case 'recordExport': {
      const {exportDirectoryForPlatform} = await import('./scripts/platform-export.mjs');
      const directory = await exportDirectoryForPlatform(data.directory);
      return platform[method](part,id,{instance:data.instance,directory});
    }
  }
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data));
}
async function body(req, stringKeys, booleanKeys = [], optionalIntegerKeys = []) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new RequestError(415, '请求需要 JSON。');
  const buffers = []; let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 32768) throw new RequestError(413, '请求过大。');
    buffers.push(chunk);
  }
  const text = Buffer.concat(buffers).toString('utf8');
  let data;
  try { data = JSON.parse(text); } catch { throw new RequestError(400,'请求内容无效。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RequestError(400,'请求内容无效。');
  if (stringKeys) {
    // Once the required string fields are present, each duplicate (including
    // an escaped key) adds at least one extra JSON string token to the body.
    const tokens = text.match(/"(?:[^"\\]|\\.)*"/gu) ?? [];
    const integers = optionalIntegerKeys.filter(key=>Object.hasOwn(data,key));
    const scalarCount = booleanKeys.length + integers.length;
    if (Object.keys(data).length !== stringKeys.length + scalarCount || tokens.length !== 2 * stringKeys.length + scalarCount ||
        stringKeys.some(key => !Object.hasOwn(data,key) || typeof data[key] !== 'string') ||
        booleanKeys.some(key => !Object.hasOwn(data,key) || typeof data[key] !== 'boolean') ||
        integers.some(key=>!Number.isSafeInteger(data[key])))
      throw new RequestError(400,'请仅提交本次请求所需的零件编号和输入字段。');
  }
  return data;
}
const digest = value => createHash('sha256').update(value).digest();

export function createApp({ workflow, mode, writeEnabled, credentials, authenticate, lookupDesk, platform, currentUser, readExport = runCurrentCertificateExport }) {
  const transferEnabled = lookupDesk?.previewScope === 'selected-part' &&
    [...transferRoutes.values()].every(({method})=>typeof platform?.[method] === 'function');
  const transferOccupied = transferEnabled && typeof lookupDesk.transferOccupied === 'function';
  const enabledTransferRoutes = new Map(transferEnabled ? transferRoutes : []);
  if (transferOccupied)
    enabledTransferRoutes.set('/api/platform/transfer-occupied',{
      keys:['part'],optionalIntegers:['offset','pendingOffset'],method:'transferOccupied',
    });
  return http.createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'");
    const port = req.socket.localPort;
    if (!['127.0.0.1','localhost'].some(h => req.headers.host === h + ':' + port)) return json(res,403,{error:'仅接受本机入口。'});
    if (credentials && !timingSafeEqual(digest(req.headers.authorization || ''), digest(credentials))) {
      res.setHeader('WWW-Authenticate','Basic realm="Quality Sync", charset="UTF-8"'); return json(res,401,{error:'需要中台办理账号。'});
    }
    try {
      if (authenticate) {
        const allowed = await authenticate(req,res);
        if (res.writableEnded) return;
        if (allowed !== true) return json(res,401,{error:'需要本机查询身份验证。'});
      }
      const path = req.url;
      if (req.method === 'GET' && path === '/favicon.ico') { res.writeHead(204); return res.end(); }
      const resource = publicFiles.get(path) || (platform && platformFiles.get(path));
      if (req.method === 'GET' && resource) {
        const [file,type] = resource; const data = await readFile(join(here,'public',file));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}); return res.end(data);
      }
      if (req.method === 'GET' && path === '/api/status') {
        const selectable = lookupDesk?.previewScope === 'selected-part';
        const access = lookupDesk && writeEnabled && !selectable ? await platformWriteAccess(lookupDesk,lookupDesk.previewPart) : undefined;
        const effectiveWrite = access ? access.allowed : writeEnabled;
        return json(res,200,{mode,writeEnabled:effectiveWrite,systems,...(currentUser && {authRequired:true,authenticated:true,currentUser}),
          ...(lookupDesk && {lookupOnly:!effectiveWrite,part:lookupDesk.part}),
          ...(lookupDesk?.traceFields && {traceFields:true}),
          ...(transferEnabled && {transferCorrection:true}),
          ...(transferOccupied && {transferOccupied:true}),
          ...(selectable && {previewScope:'selected-part',...(writeEnabled && {writeScope:'selected-part'})}),
          ...(access && {writePart:lookupDesk.previewPart,writeAccess:access}),
          ...(lookupDesk?.allowPartSelection && {allowPartSelection:true}),
          ...(lookupDesk?.previewPart && {previewPart:lookupDesk.previewPart}), ...(platform && {platform:true})});
      }
      if (platform && req.method === 'GET') {
        if (path === '/api/platform/catalog') return json(res,200,await platform.catalog());
        if (path === '/api/platform/health') return json(res,200,await platform.health());
        const image = /^\/api\/platform\/evidence\/(?:(SC[0-9]{1,126})\/)?([0-9a-f-]{36})\/([a-f0-9]{64})$/.exec(path);
        if (writeEnabled && lookupDesk && image && operationId.test(image[2])) {
          const part = image[1] ?? lookupDesk.previewPart;
          let png;
          if (part === undefined && lookupDesk.previewScope === 'selected-part') {
            png = await platform.savedImage(image[2],image[3]);
          } else {
            requirePreviewPart(lookupDesk,part);
            png = await platform.image(part,image[2],image[3]);
          }
          res.writeHead(200,{'Content-Type':'image/png','Content-Length':png.length}); return res.end(png);
        }
      }
      const platformPost = platform && platformPostRoutes.get(path);
      const writeRoute = lookupDesk && writeEnabled && platform && writeRoutes.get(path);
      const transferRoute = enabledTransferRoutes.get(path);
      const readOnlyPreview = (lookupDesk?.previewPart || lookupDesk?.previewScope === 'selected-part') && path === '/api/readonly-preview';
      const traceQuery = lookupDesk?.traceFields && path === '/api/platform/trace-fields';
      if (lookupDesk && !(req.method === 'POST' && (path === '/api/lookup' || traceQuery || readOnlyPreview || platformPost || writeRoute || transferRoute)))
        throw new RequestError(403,'本工作台未开放此操作。');
      if (req.method === 'GET' && path === '/api/operations') {
        return json(res,200,{operations:workflow.list().map(({id,part,target,status,createdAt,updatedAt}) =>
          ({id,part,target,status,createdAt,updatedAt}))});
      }
      const evidence = /^\/api\/operations\/([0-9a-f-]{36})\/evidence\/([a-f0-9]{64})$/.exec(path);
      if (req.method === 'GET' && evidence) {
        const png = workflow.imageForOperation(evidence[1],evidence[2]);
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':png.length}); return res.end(png);
      }
      const operation = /^\/api\/operations\/([0-9a-f-]{36})(?:\/(execute|check-export|record-export|manual-complete))?$/.exec(path);
      if (req.method === 'GET' && operation && !operation[2]) return json(res,200,workflow.detail(operation[1]));
      if (req.method === 'POST') {
        if (req.headers['x-requested-with'] !== 'quality-sync' ||
            (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host) ||
            req.headers['sec-fetch-site'] === 'cross-site') throw new RequestError(403,'请从本机工作台提交。');
        const keys = transferRoute?.keys ?? writeRoute?.keys ?? platformPost?.keys ?? (readOnlyPreview ? ['part','target'] : traceQuery || lookupDesk?.allowPartSelection ? ['part'] : undefined);
        const data = await body(req,keys,writeRoute?.booleans,transferRoute?.optionalIntegers);
        if (transferRoute) {
          requirePreviewPart(lookupDesk,data.part);
          if (transferRoute.method === 'transferOccupied') {
            const {offset=0,pendingOffset=0} = data;
            if ([offset,pendingOffset].some(value=>value<0 || value>2147483622))
              throw new RequestError(400,'同图号质量编号清单的查询位置无效。');
            return json(res,200,await lookupDesk.transferOccupied(data.part,offset,pendingOffset));
          }
          if (transferRoute.method === 'executeTransfer' && !writeEnabled)
            throw new RequestError(403,'当前工作台仅开放预览，尚未开启转入订单改号写入。');
          return json(res,200,await handlePlatformOperation(platform,transferRoute.method,data));
        }
        if (traceQuery) {
          requirePreviewPart(lookupDesk,data.part);
          return json(res,200,await lookupDesk.traceFields(data.part));
        }
        if (writeRoute) {
          requirePreviewPart(lookupDesk,data.part);
          if (writeRoute.method === 'writeAccess') return json(res,200,await platformWriteAccess(lookupDesk,data.part));
          if (writeRoute.method === 'execute') {
            const report=await platformWriteAccess(lookupDesk,data.part,undefined,true);
            const conflict=kfuConflict(report.domains.find(d=>d.name==='kfu')?.kfuCheck);
            if (conflict) throw conflict;
            if (!report.allowed) throw new RequestError(403,'三套系统的改号权限尚未全部通过核对，本次未启动写入。');
          }
          return json(res,200,await handlePlatformOperation(platform,writeRoute.method,data));
        }
        if (platformPost) {
          requirePreviewPart(lookupDesk,data.part);
          if ('id' in data && (!data.id || data.id.trim() !== data.id || data.id.length > 128 || /[\u0000-\u001f\u007f]/u.test(data.id)))
            throw new RequestError(400,'预览记录标识无效。');
          const result = platformPost.method === 'history' ? await platform.history(data.part) :
            await platform[platformPost.method](data.part,data.id);
          return json(res,200,result);
        }
        if (readOnlyPreview) {
          requirePreviewPart(lookupDesk,data.part);
          validateTarget(data.target);
          const preview = await lookupDesk.preview(data.part,data.target);
          if (writeEnabled && platform?.recovery && preview.status === 'preview' &&
              !preview.domains.some(d=>d.rows.some(r=>r.action === 'change')) && await platform.recovery(data.part,data.target,preview.queriedAt))
            preview.recovery = true;
          if (platform) preview.draftId = await platform.remember(preview);
          return json(res,200,preview);
        }
        if (path === '/api/lookup') {
          if (lookupDesk) {
            if (!lookupDesk.allowPartSelection && (data.part !== lookupDesk.part || Object.keys(data).length !== 1))
              throw new RequestError(403,'仅能查询此入口授权的完整零件编号。');
            validatePart(data.part);
            const snapshot = await lookupDesk.lookup(data.part);
            if (lookupDesk.previewScope === 'selected-part' && writeEnabled)
              snapshot.writeAccess = await platformWriteAccess(lookupDesk,data.part,snapshot);
            return json(res,200,snapshot);
          }
          return json(res,200,await workflow.lookup(data.part));
        }
        if (path === '/api/preview') return json(res,201,await workflow.preview(data.part,data.target));
        if (operation?.[2] === 'execute') return json(res,200,await workflow.execute(operation[1]));
        if (operation?.[2] === 'check-export') return json(res,200,await workflow.checkExport(operation[1],data,readExport));
        if (operation?.[2] === 'record-export') return json(res,200,await workflow.recordExport(operation[1],data,readExport));
        if (operation?.[2] === 'manual-complete') return json(res,200,await workflow.manualComplete(operation[1],data,readExport));
      }
      json(res,404,{error:'未找到入口。'});
    } catch (err) {
      if (err instanceof RequestError)
        return json(res,err.status,{error:err.message,...(err.kfuCheck && {kfuCheck:err.kfuCheck})});
      json(res,500,{error:'处理失败，请检查本机服务和台账。'});
    }
  });
}

function businessCredentials(operator,token) {
  if (!operator || operator.includes(':') || !token) throw new Error('请配置中台办理人账号和访问口令。');
  return 'Basic '+Buffer.from(operator+':'+token).toString('base64');
}

export function createLookupApp(env, {part,authenticate,allowPartSelection = false,previewPart,previewScope,platform,writeEnabled=false,writeAccess,currentUser,connect = createLookupAdapters}) {
  if (previewScope !== undefined && (previewScope !== 'selected-part' || !allowPartSelection || previewPart !== undefined))
    throw new Error('按输入零件办理须开放单件选择，并使用一致的预览范围。');
  if (part !== undefined || !previewScope) validatePart(part);
  if (typeof allowPartSelection !== 'boolean') throw new Error('零件选择方式须为布尔值。');
  if (previewPart !== undefined) {
    validatePart(previewPart);
    if (!allowPartSelection && previewPart !== part) throw new Error('预览零件须在本工作台可查询的范围内。');
  }
  if (platform && !previewPart && !previewScope) throw new Error('平台预览记录需要指定授权的预览零件范围。');
  if (typeof writeEnabled !== 'boolean' || (writeEnabled && (env.QUALITY_SYNC_WRITE_ENABLED !== 'true' ||
      !platform || (!previewPart && !previewScope) || ['execute','operations','operation','recheck','image','checkExport','recordExport','manualComplete'].some(method=>typeof platform[method] !== 'function'))))
    throw new Error('正式写入需要明确启用写入配置、指定办理范围并接入完整的调整台账。');
  if (env.QUALITY_SYNC_MODE !== 'sqlserver') throw new Error('单件查询入口需要明确指定正式只读模式。');
  if (authenticate !== undefined && typeof authenticate !== 'function') throw new Error('需要有效的本机查询认证方式。');
  const credentials = authenticate ? undefined : businessCredentials(env.QUALITY_SYNC_OPERATOR,env.QUALITY_SYNC_ACCESS_TOKEN);
  const readEnv = {...env,QUALITY_SYNC_WRITE_ENABLED:'false'};
  connectionTargets(readEnv);
  for (const name of systems) connectionConfig(name.toUpperCase(),readEnv,true);
  async function withReadOnlyConnection(read,source='三域') {
    // A failed initial SQL connection is cached by that adapter set. Give each
    // authorized request its own read-only pools so the next query can reconnect.
    let connection;
    try {
      connection = await connect(readEnv);
      return await read(connection);
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(503,source+'只读查询失败，请核对数据库连接和读取权限后重试。');
    } finally {
      if (connection) {
        try { await connection.close(); }
        catch { throw new RequestError(503,source+'只读连接未能正常关闭，请重试。'); }
      }
    }
  }
  function lookup(selectedPart) {
    return withReadOnlyConnection(async ({adapters}) => {
      const snapshot = await createPartLookup(adapters,{includeSalesReference:true})(selectedPart);
      return {...snapshot,queriedAt:new Date().toISOString()};
    });
  }
  const preview = (selectedPart,target) => withReadOnlyConnection(({adapters}) => createReadOnlyPreview(adapters)(selectedPart,target));
  const traceFields = platform && previewScope === 'selected-part' ? selectedPart => withReadOnlyConnection(
    async connection => {
      const result = await connection.readTraceFields(selectedPart);
      if (result.part !== selectedPart) throw new Error('追溯页与查询零件不符。');
      return result;
    }, '勤哲追溯页') : undefined;
  function transferOccupied(selectedPart,offset,pendingOffset) {
    return withReadOnlyConnection(async connection=>{
      const result = await connection.readTransferOccupied(selectedPart,offset,pendingOffset);
      if (result.part !== selectedPart || result.offset !== offset || result.pending?.offset !== pendingOffset)
        throw new Error('同图号质量编号清单与查询零件或页码不符。');
      return result;
    },'勤哲同图号质量编号');
  }
  return createApp({mode:'sqlserver',writeEnabled,credentials,authenticate,platform,currentUser,lookupDesk:{part,allowPartSelection,previewPart,previewScope,writeAccess,lookup,preview,traceFields,transferOccupied}});
}

export async function startLookupDesk(env, {part,port,authenticate,allowPartSelection = false,previewPart}) {
  if (!Number.isInteger(port) || port<0 || port>65535) throw new Error('查询端口无效。');
  const server = createLookupApp(env,{part,authenticate,allowPartSelection,previewPart});
  await new Promise((ok,fail) => {server.once('error',fail);server.listen(port,'127.0.0.1',ok);});
  return {server,stop:() => new Promise((ok,fail)=>server.close(error=>error?fail(error):ok()))};
}

export async function start(env = process.env) {
  const mode = env.QUALITY_SYNC_MODE ?? 'isolated';
  const ends = connectionTargets(env);
  if (env.QUALITY_SYNC_WRITE_ENABLED && !['true','false'].includes(env.QUALITY_SYNC_WRITE_ENABLED)) throw new Error('写入配置无效。');
  const writeEnabled = env.QUALITY_SYNC_WRITE_ENABLED === 'true';
  const operator = mode === 'isolated' ? '本机隔离操作员' : env.QUALITY_SYNC_OPERATOR;
  let credentials;
  if (mode === 'sqlserver') credentials = businessCredentials(operator,env.QUALITY_SYNC_ACCESS_TOKEN);
  const port = Number(env.QUALITY_SYNC_PORT || '17321');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效。');
  const {adapters,close} = await createSqlAdapters(env);
  let workflow;
  try {
    const directory = resolve(env.QUALITY_SYNC_DATA_DIR || join(here,'local-data',mode));
    const dataset = digest(JSON.stringify([mode,ends])).toString('hex');
    const certificateReader = createCertificateReader(env);
    workflow = createWorkflow({adapters,directory,writeEnabled,operator,dataset,certificateReader});
    const server = createApp({workflow,mode,writeEnabled,credentials,
      readExport:(args,options) => runCurrentCertificateExport(args,{...options,env})});
    await new Promise((ok,fail) => {server.once('error',fail);server.listen(port,'127.0.0.1',ok);});
    return {server, async stop() {
      await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok())); workflow.close(); await close();
    }};
  } catch(e) { workflow?.close(); await close(); throw e; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const app = await start();
    console.log('质量编号工作台 http://127.0.0.1:'+app.server.address().port);
    const stop = () => app.stop().then(()=>process.exit(0)).catch(()=>process.exit(1));
    process.once('SIGINT',stop); process.once('SIGTERM',stop);
  } catch (err) { console.error(err.message); process.exitCode=1; }
}
