import http from 'node:http';
import { readFileSync } from 'node:fs';
import { architectureCatalog } from './architecture-catalog.mjs';
import { isAllowedHost, json, port, responseHeaders, send } from './http-interface.mjs';

const api = new URL(process.env.REVIEW_API_ORIGIN || 'http://api:3093');
const previewPort = process.env.REVIEW_PREVIEW_PORT;
const standalonePreview = !!previewPort && !process.env.REVIEW_API_ORIGIN;
if (api.protocol !== 'http:' || api.href !== api.origin + '/') throw new Error('Invalid review API origin');

export const assets = new Map([
  ['/foundation/tokens.css', ['text/css; charset=utf-8', 'foundation/tokens.css']],
  ['/foundation/components.css', ['text/css; charset=utf-8', 'foundation/components.css']],
  ['/', ['text/html; charset=utf-8', 'index.html']],
  ['/matrix', ['text/html; charset=utf-8', 'matrix.html']],
  ['/trace', ['text/html; charset=utf-8', 'trace.html']],
  ['/architecture', ['text/html; charset=utf-8', 'architecture/index.html']],
  ['/trace.js', ['text/javascript; charset=utf-8', 'trace.js']],
  ['/trace.css', ['text/css; charset=utf-8', 'trace.css']],
  ['/app.js', ['text/javascript; charset=utf-8', 'app.js']],
  ['/candidates.js', ['text/javascript; charset=utf-8', 'candidates.js']],
  ['/comparison.js', ['text/javascript; charset=utf-8', 'comparison.js']],
  ['/review-model.js', ['text/javascript; charset=utf-8', 'review-model.js']],
  ['/field-presentation.js', ['text/javascript; charset=utf-8', 'field-presentation.js']],
  ['/audit-ui.js', ['text/javascript; charset=utf-8', 'audit-ui.js']],
  ['/style.css', ['text/css; charset=utf-8', 'style.css']],
].map(([route, [type, file]]) => [route, [type, readFileSync(new URL(`./public/${file}`, import.meta.url))]]));

for (const [file, type] of Object.entries({
  'app.mjs': 'text/javascript', 'scene.mjs': 'text/javascript', 'model.mjs': 'text/javascript', 'rollup.mjs': 'text/javascript',
  'business-view.mjs': 'text/javascript', 'field-picker.mjs': 'text/javascript',
  'governance.mjs': 'text/javascript', 'governance.css':'text/css',
  'styles.css': 'text/css', 'example.json': 'application/json', 'icons.svg': 'image/svg+xml', 'input-inventory.mjs':'text/javascript',
})) {
  assets.set('/architecture/' + file, [type + '; charset=utf-8', readFileSync(new URL('./public/architecture/' + file, import.meta.url))]);
}
for (const file of ['three.module.js', 'three.core.js']) {
  assets.set('/architecture/' + file, ['text/javascript; charset=utf-8', readFileSync(new URL('./node_modules/three/build/' + file, import.meta.url))]);
}

if (standalonePreview) {
  const [type, page] = assets.get('/architecture');
  assets.set('/architecture', [type, page.toString().replace('<body>', '<body class="standalone-preview">')]);
}

export async function sendArchitectureDataset(response, key) {
  try {
    const snapshot = await architectureCatalog(key);
    if (snapshot) return json(response, 200, { source:'configured', ...snapshot, reviewAvailable:!standalonePreview });
    if (key !== 'main') return json(response,404,{message:'未配置所选模型。'});
    return json(response,200,{source:'demo',data:JSON.parse(assets.get('/architecture/example.json')[1].toString())});
  } catch {
    return json(response, 503, { message: '架构文件读取失败，请检查配置的文件及 JSON 格式。' });
  }
}

function forwardApi(request, response, path) {
  const headers = { host: request.headers.host };
  for (const header of ['origin', 'content-type', 'content-length']) {
    if (request.headers[header] !== undefined) headers[header] = request.headers[header];
  }
  const upstream = http.request({ hostname: api.hostname, port: api.port, path, method: request.method, headers }, incoming => {
    const disposition = incoming.headers['content-disposition'];
    response.writeHead(incoming.statusCode, responseHeaders(incoming.headers['content-type'] ?? 'application/json',
      disposition ? { 'Content-Disposition': disposition } : undefined));
    incoming.on('error', () => response.destroy());
    incoming.pipe(response);
  });
  upstream.setTimeout(15000, () => upstream.destroy());
  upstream.on('error', () => {
    if (response.headersSent) response.destroy();
    else if (!response.destroyed) json(response, 502, { message: '评审服务暂时不可用，请稍后重试。' });
  });
  request.on('error', () => upstream.destroy());
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });
  request.pipe(upstream);
}

export function handleReviewPage(request, response) {
  const host = request.headers.host;
  const allowed = previewPort ? ['127.0.0.1', 'localhost'].some(name => host === name + ':' + previewPort) : isAllowedHost(host);
  if (!allowed) return json(response, 403, { message: '请通过评审服务的 IP 地址和端口打开页面。' });
  if (!request.url?.startsWith('/') || request.url.startsWith('//')) {
    return json(response, 400, { message: '页面地址无效。' });
  }
  const { pathname, search } = new URL(request.url, `http://${host}`);
  if (process.env.REVIEW_RESPONSIBILITY_ONLY === '1' && ['GET','HEAD'].includes(request.method)) {
    if (pathname === '/') return send(response, 302, 'text/plain', '', { Location: '/matrix' + search });
    if (['/trace', '/architecture', '/architecture/dataset'].includes(pathname)) {
      const target = new URL('http://' + host);
      target.port = String(Number(process.env.REVIEW_DATA_MAP_PORT || 9997));
      target.pathname = pathname;
      target.search = search;
      return send(response, 302, 'text/plain', '', { Location: target.href });
    }
  }
  if (standalonePreview && pathname === '/') return send(response, 302, 'text/plain', '', { Location: '/architecture' });
  if (standalonePreview && pathname.startsWith('/api/')) return json(response, 503, { message: '本机独立预览未配置字段评审 API。' });
  if (pathname === '/architecture/dataset' && ['GET','HEAD'].includes(request.method)) return sendArchitectureDataset(response,new URLSearchParams(search).get('model') || 'main');
  if (pathname.startsWith('/api/')) return forwardApi(request, response, pathname + search);
  if (request.method === 'GET' || request.method === 'HEAD') {
    if (pathname === '/favicon.ico') return send(response, 204, 'image/x-icon', '');
    const asset = assets.get(pathname);
    if (asset) return send(response, 200, ...asset);
  }
  return json(response, 404, { message: '评审页面不存在。' });
}

// The preview serves only the local interface, on a separate loopback port.
if (process.env.DATA_MAP_EMBEDDED !== '1') {
  http.createServer(handleReviewPage).listen(previewPort ? Number(previewPort) : port, previewPort ? '127.0.0.1' : '0.0.0.0');
}
