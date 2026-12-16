import http from 'node:http';
import { isIPv4 } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { downloadDrafts } from './intake.mjs';
import facts from './department-facts.cjs';
import { Store } from './store.mjs';
import { createMysqlReviewStore } from './mysql-store.mjs';
import { executeCommand, getPublicState, importMaterials, ReviewError } from './domain.mjs';
import { loadReviewContext } from './review-context.mjs';
import { loadReviewRound, withReviewRound } from './review-round.mjs';
import { frontendAssets } from './frontend-release.mjs';
import { openRehearsalArchive, prepareArchive } from './pmo-archive.mjs';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const loopbackHosts = ['127.0.0.1', 'localhost'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const vendors = {
  '/vendor/cytoscape.min.js': ['cytoscape/dist/cytoscape.min.js'],
  '/vendor/dagre.min.js': ['@dagrejs/dagre/dist/dagre.min.js', 'dagre/dist/dagre.min.js'],
  '/vendor/cytoscape-dagre.js': ['cytoscape-dagre/cytoscape-dagre.js']
};
const json = (response, status, body, extraHeaders = {}) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  response.end(JSON.stringify(body));
};
const deny = (message, code = 'FORBIDDEN', status = 403) => { throw new ReviewError(message, code, status); };
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function isPrivateIPv4(address) {
  return isIPv4(address) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address);
}

function validateHost(request, allowedHosts) {
  const host = request.headers.host;
  const match = /^(localhost|(?:\d{1,3}\.){3}\d{1,3})(?::(\d{1,5}))?$/.exec(host || '');
  if (!match || !(allowedHosts.includes(match[1]) ||
      (allowedHosts.includes('private-ipv4') && isPrivateIPv4(match[1])))) {
    deny('访问地址未列入评审服务的允许清单', 'INVALID_HOST');
  }
  if (Number(match[2] || 80) !== request.socket.localPort) deny('访问端口与评审服务不一致', 'INVALID_HOST');
  return `http://${host}`;
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') deny('请求必须使用 application/json', 'CONTENT_TYPE', 415);
  let bytes = 0; const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) deny('请求内容过大', 'BODY_TOO_LARGE', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) deny('请求内容必须为 JSON 对象', 'INVALID_JSON', 400);
    return body;
  } catch (error) {
    if (error instanceof ReviewError) throw error;
    deny('请求不是有效 JSON', 'INVALID_JSON', 400);
  }
}

export function createApp({ dataDir, store = new Store({ dataDir }), publicDir = path.join(appDir, 'public'),
  frontendRoot = process.env.REVIEW_FRONTEND_ROOT, archive = null,
  allowedHosts = loopbackHosts, network = 'loopback', reviewContext = loadReviewContext(process.env.REVIEW_CONTEXT_PATH), reviewRound = loadReviewRound(process.env.REVIEW_ROUND_PATH) } = {}) {
  const startupState = store.read();
  const ready = startupState instanceof Promise ? startupState.then(state => withReviewRound(state, reviewRound))
    : withReviewRound(startupState, reviewRound);
  const publicState=async (userId,options)=>withReviewRound(getPublicState(await store.read(),userId,options),reviewRound);
  const frontend = frontendAssets(frontendRoot);
  const sessions = new Map();
  const sessionCookie = request => String(request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('review_session='))?.slice('review_session='.length);
  const sessionFor = request => {
    const cookie = sessionCookie(request);
    const session = cookie && sessions.get(cookie);
    if (!session || session.expiresAt < Date.now()) { if (cookie) sessions.delete(cookie); return null; }
    return session;
  };
  const sessionResult = async (session, state) => {
    state ??= await store.read();
    return { intakeContract:facts.version, users: state.users, currentUser: session ? state.users.find(user => user.id === session.userId) || null : null, csrfToken: session?.csrfToken || '', mode: 'local-isolated', network, archiveMode:archive?'rehearsal':'disabled', frontendVersion: (await frontend.active())?.version ?? null };
  };

  async function staticFile(pathname, response) {
    let filename;
    if (vendors[pathname]) {
      for (const candidate of vendors[pathname]) {
        const candidatePath = path.join(appDir, 'node_modules', candidate);
        try { if ((await stat(candidatePath)).isFile()) { filename = candidatePath; break; } } catch { /* A missing optional alias is tried next. */ }
      }
      if (!filename) deny('本地前端依赖尚未安装', 'STATIC_NOT_FOUND', 404);
    } else {
      const release = /^\/_frontend\/([a-z0-9-]+)\/(.+)$/.exec(pathname);
      const relative = pathname === '/' ? 'index.html' : release ? release[2] : pathname.slice(1);
      if (!relative || relative.split(/[\\/]/).some(segment => !segment || segment === '.' || segment === '..' || segment.startsWith('.')) || !MIME[path.extname(relative)]) deny('页面不存在', 'NOT_FOUND', 404);
      let publicRoot;
      try {
        const activeRelease = pathname === '/' ? await frontend.active() : null;
        const directory = release ? await frontend.releasePath(release[1]) : activeRelease?.directory ?? publicDir;
        if (!directory) deny('页面不存在', 'NOT_FOUND', 404);
        publicRoot = await realpath(directory);
        filename = await realpath(path.resolve(publicRoot, relative));
      } catch { deny('页面不存在', 'NOT_FOUND', 404); }
      if (!filename.startsWith(`${publicRoot}${path.sep}`) || !(await stat(filename)).isFile()) deny('页面不存在', 'NOT_FOUND', 404);
    }
    const content = await readFile(filename);
    response.writeHead(200, { 'Content-Type': MIME[path.extname(filename)] || 'application/octet-stream' });
    response.end(content);
  }

  async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    try {
      const origin = validateHost(request, allowedHosts);
      if (request.method !== 'GET' && request.method !== 'POST') deny('不支持此请求方法', 'METHOD_NOT_ALLOWED', 405);
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) deny('请求路径无效', 'INVALID_PATH', 400);
      let pathname;
      try { pathname = decodeURIComponent(request.url.split('?')[0]); } catch { deny('请求路径编码无效', 'INVALID_PATH', 400); }
      if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some(segment => segment === '..' || segment === '.')) deny('请求路径无效', 'INVALID_PATH', 400);
      const session = sessionFor(request);
      if (request.method === 'POST') {
        if (request.headers.origin !== origin) deny('写入请求必须来自当前评审服务页面', 'INVALID_ORIGIN');
        if (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) deny('不允许跨站写入', 'INVALID_ORIGIN');
      }
      if (pathname === '/api/health' && request.method === 'GET') {
        const round=withReviewRound(await store.read(),reviewRound).reviewRound;
        json(response, 200, { service: 'process-review-service', version: '0.1.0', jointReviewContract: 'continuous-joint-review-v1', opinionEntryContract: 'pmo-scribe-v2', intakeContract: facts.version, mode: 'local-isolated', storage: store.storage ?? 'isolated-sqlite', formalIntegration: false, network, reviewContextDigest:reviewContext?.digest, reviewContext:reviewContext?.summary,reviewRound:round?{label:round.label,digest:round.digest,retainOnly:round.retainOnly,capturedAt:round.capturedAt,currentCount:round.currentCount,historyCount:round.historyCount,departments:round.departments}:null }); return;
      }
      if (pathname === '/api/session') {
        if (request.method === 'GET') { json(response, 200, await sessionResult(session)); return; }
        const body = await readJson(request);
        if (body.userId === '') {
          sessions.delete(sessionCookie(request));
          json(response, 200, await sessionResult(null), { 'Set-Cookie': 'review_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); return;
        }
        const state = await store.read();
        if (!state.users.some(user => user.id === body.userId)) deny('演练身份不存在', 'INVALID_USER', 400);
        for (const [key, value] of sessions) if (value.expiresAt < Date.now()) sessions.delete(key);
        if (sessions.size >= 1000) deny('本机演练会话过多', 'SESSION_LIMIT', 429);
        const token = randomBytes(32).toString('hex');
        const created = { userId: body.userId, csrfToken: randomBytes(32).toString('hex'), expiresAt: Date.now() + 12 * 60 * 60 * 1000 };
        sessions.set(token, created);
        json(response, 200, await sessionResult(created, state), { 'Set-Cookie': `review_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` }); return;
      }
      if (!pathname.startsWith('/api/')) {
        if (request.method !== 'GET') deny('页面不存在', 'NOT_FOUND', 404);
        const entry = pathname === '/review-home' || pathname === '/materials' || pathname === '/intake';
        await staticFile(entry ? '/' : pathname, response); return;
      }
      if (!session) deny('请先选择本地演练身份', 'AUTH_REQUIRED', 401);
      if (request.method === 'POST' && !equal(request.headers['x-review-csrf'], session.csrfToken)) deny('会话校验已变化，请核对身份后重试', 'INVALID_CSRF');
      if (pathname === '/api/bootstrap' && request.method === 'GET') { json(response, 200, {...await publicState(session.userId,{includeIssueLedger:true}),reviewContext:reviewContext?.summary,frontendVersion:(await frontend.active())?.version ?? null}); return; }
      const supportingMatch=pathname.match(/^\/api\/review-support\/([a-f0-9]{64})$/);
      if(supportingMatch && request.method==='GET') {
        const source=reviewContext?.supporting.get(supportingMatch[1]);
        if(!source)deny('补充材料不存在','NOT_FOUND',404);
        response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="review-support.json"'});
        response.end(source.rawText);return;
      }
      const materialMatch = pathname.match(/^\/api\/materials\/([A-Za-z0-9-]+)$/);
      if (materialMatch && request.method === 'GET') {
        const metadata = (await publicState(session.userId)).materials.find(material => material.id === materialMatch[1]);
        if (!metadata) deny('材料不存在', 'NOT_FOUND', 404);
        json(response, 200, { ...metadata, ...await store.material(metadata.id),reviewContext:reviewContext?.bySha.get(metadata.sha256) }); return;
      }
      const draft = pathname.match(/^\/api\/intake\/files\/(draft-[a-f0-9-]+)$/);
      const bulk = pathname === '/api/intake/download' && request.method === 'POST';
      if ((draft && request.method === 'GET') || bulk) {
        const ids = bulk ? (await readJson(request)).ids : [draft[1]];
        const { bytes, name } = await downloadDrafts(store, await publicState(session.userId), ids, bulk);
        response.writeHead(200, { 'Content-Type':bulk ? 'application/zip' : 'application/json; charset=utf-8',
          'Content-Disposition':"attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g,'%27') });
        response.end(bytes); return;
      }
      if (pathname === '/api/commands' && request.method === 'POST') {
        const body = await readJson(request);
        const state = await executeCommand(store, { reviewRound, type: body.type, payload: body.payload, expectedRevision: body.expectedRevision, actorId: session.userId });
        json(response, 200, { state: withReviewRound(getPublicState(state, session.userId,{includeIssueLedger:true}),reviewRound) }); return;
      }
      if (pathname === '/api/import' && request.method === 'POST') {
        if(reviewRound?.retainOnly)deny('本轮仅接收第19周共享目录中已核对的提交材料，请先核对并更新清单','REVIEW_ROUND_LOCKED',403);
        const body = await readJson(request);
        const state = await importMaterials(store, { files: body.files, expectedRevision: body.expectedRevision, actorId: session.userId });
        json(response, 200, { state: withReviewRound(getPublicState(state, session.userId,{includeIssueLedger:true}),reviewRound) }); return;
      }
      if (pathname === '/api/approved-archive') {
        const state=await publicState(session.userId);
        if (!state.currentUser.roles.includes('pmo')) deny('仅 PMO 可办理成果固化。');
        if (!archive) deny('当前服务尚未开启成果库写入。','ARCHIVE_DISABLED',403);
        if (request.method==='GET') {
          const id=new URL(request.url,origin).searchParams.get('batch');
          const receipt=await archive.lookup(id);
          if (!receipt) deny('演练成果库中没有这个固化批次。','ARCHIVE_NOT_FOUND',404);
          json(response,200,receipt);
        } else {
          const batch=await prepareArchive(state,store,session.userId,await readJson(request));
          json(response,200,await archive.save(batch));
        }
        return;
      }
      if (pathname === '/api/export' && request.method === 'GET') {
        const state = await publicState(session.userId);
        const materials = [];
        for (const material of state.materials) materials.push({ ...material, ...await store.material(material.id) });
        json(response, 200, { format: 'process-review-local-export-v1', mode: 'local-isolated', exportedAt: new Date().toISOString(), ...state, reviewContextDigest:reviewContext?.digest,reviewContext:reviewContext?.catalog,materials }, { 'Content-Disposition': 'attachment; filename="process-review-local-export.json"' }); return;
      }
      deny('接口不存在', 'NOT_FOUND', 404);
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      const known = error instanceof ReviewError;
      json(response, known ? error.status : 500, { error: known ? error.message : '本地服务处理失败，本次操作未确认保存', code: known ? error.code : 'INTERNAL_ERROR' });
    }
  }
  return { handler, store, ready, close: () => { sessions.clear(); return store.close(); } };
}

export async function startServer({ port = Number(process.env.REVIEW_PORT || 3090), dataDir = process.env.REVIEW_DATA_DIR,
  host = '127.0.0.1', lanHosts = [], storage = 'sqlite', ...options } = {}) {
  const allPrivate = lanHosts.length === 1 && lanHosts[0] === 'private-ipv4';
  const lanEnabled = host === '0.0.0.0' && lanHosts.length > 0 && (allPrivate || lanHosts.every(isPrivateIPv4));
  if ((!lanEnabled && host !== '127.0.0.1') || !Number.isInteger(port) || port < 0 || port > 65535 || [3000, 3001].includes(port)) {
    throw new ReviewError('默认仅监听 127.0.0.1。全地址监听须明确配置局域网 IPv4，禁止使用 3000/3001', 'INVALID_LISTEN');
  }
  const network = lanEnabled ? 'lan' : 'loopback';
  const allowedHosts = lanEnabled ? [...loopbackHosts, ...lanHosts] : loopbackHosts;
  if (!['sqlite', 'mysql'].includes(storage) || (storage === 'mysql' && lanEnabled)) {
    throw new ReviewError('MySQL候选仅供回环隔离验证，请核对存储选择和监听地址', 'INVALID_STORAGE_MODE');
  }
  const store = options.store ?? (storage === 'mysql' ? await createMysqlReviewStore() : undefined);
  let app, server, archive;
  try {
    archive = await openRehearsalArchive(host,port);
    app = createApp({ dataDir, ...options, store, allowedHosts, network, archive });
    await app.ready;
    server = http.createServer(app.handler);
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  } catch (error) {
    await archive?.close();
    if (app) await app.close();
    else await store?.close();
    if (storage === 'mysql' && !(error instanceof ReviewError) && error.code !== 'EADDRINUSE') {
      throw new ReviewError('评审隔离库暂不可用，请核对连接与库结构', 'MYSQL_REVIEW_NOT_READY', 503);
    }
    throw error;
  }
  return { server, store: app.store, port: server.address().port, close: async () => { server.closeIdleConnections(); await new Promise(resolve => server.close(resolve)); await app.close(); await archive?.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const host = process.env.REVIEW_BIND_HOST || '127.0.0.1';
    const lanHosts = (process.env.REVIEW_LAN_IP || '').split(',').map(address => address.trim()).filter(Boolean);
    const running = await startServer({ host, lanHosts, storage: process.env.REVIEW_STORAGE || 'sqlite' });
    console.log(`Isolated process review listening on ${host}:${running.port} (synthetic rehearsal identities)`);
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; await running.close(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  } catch (error) { console.error(error.code === 'EADDRINUSE' ? 'Review port is already in use; no existing service was stopped.' : error.message); process.exitCode = 1; }
}
