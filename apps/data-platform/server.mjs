import http from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { HubError } from './catalog.mjs';

const assets = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/app.js', 'app.js'],
  ['/foundation/tokens.css', 'foundation/tokens.css'],
  ['/foundation/components.css', 'foundation/components.css'],
  ['/foundation/ui.js', 'foundation/ui.js'],
]);
const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
const bad = () => {
  throw new HubError('请求参数无效，请核对标识和范围。');
};

function query(url, allowed) {
  const values = {};
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(values, key) || value.length > 256) bad();
    if (['depth', 'offset', 'limit'].includes(key)) {
      if (!/^\d{1,8}$/.test(value)) bad();
      values[key] = Number(value);
    } else if (['includeExcluded', 'includeCandidates'].includes(key)) {
      if (!['0', '1'].includes(value)) bad();
      values[key] = value === '1';
    } else values[key] = value;
  }
  if (allowed.includes('id') && !values.id) bad();
  return values;
}

function dispatch(url, hub, directory) {
  const { version } = hub.summary;
  const labels = (ids) =>
    Object.fromEntries(
      [...new Set(ids)].map((id) => {
        const { system, table, name } = hub.asset(id).node;
        return [id, system + ' · ' + table + '.' + name];
      })
    );
  if (url.searchParams.has('version') && url.searchParams.get('version') !== version)
    throw new HubError('目录版本已变化，请重新载入。', 409);
  const params = (...keys) => query(url, ['version', ...keys]);
  switch (url.pathname) {
    case '/api/health':
      params();
      return { service: 'infomat-data-platform', status: 'ok', version, mode: 'local-readonly' };
    case '/api/summary':
      params();
      return hub.summary;
    case '/api/services': {
      params();
      const data = directory?.();
      if (!data) return { version, available: false, reason: '当前没有已核对的合成视图。' };
      return {
        ...data,
        fieldLabels: labels(data.views.flatMap((v) => v.columns.flatMap((c) => c.fieldIds))),
      };
    }
    case '/api/assets':
      return hub.assets(params('q', 'system', 'layer', 'limit', 'offset', 'includeExcluded'));
    case '/api/asset':
      return hub.asset(params('id').id);
    case '/api/trace': {
      const options = params('id', 'direction', 'depth', 'includeCandidates');
      return hub.trace(options.id, options);
    }
    case '/api/product': {
      const product = hub.product(params('id').id);
      return { ...product, fieldLabels: labels(product.lineage.inputs.flatMap((i) => i.fieldIds)) };
    }
    default:
      throw new HubError('未找到该入口。', 404);
  }
}

function createReader(hub, directory) {
  const files = new Map(
    [...assets].map(([route, file]) => [
      route,
      {
        type: mime[file.split('.').at(-1)],
        body: readFileSync(new URL('./public/' + file, import.meta.url)),
      },
    ])
  );
  return (path, method, origin, source, site) => {
    const send = (status, payload, type = 'application/json') => ({
      status,
      headers: {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
      },
      body:
        method === 'HEAD' || status === 204
          ? undefined
          : Buffer.isBuffer(payload)
            ? payload
            : JSON.stringify(payload),
    });
    try {
      if (!origin || (source && source !== origin) || !['same-origin', 'none', undefined].includes(site))
        throw new HubError('仅限当前本机入口。', 403);
      if (!['GET', 'HEAD'].includes(method)) throw new HubError('当前入口只提供读取。', 405);
      if (!/^\/(?!\/)/.test(path) || path.length > 3072 || path.includes('\\')) bad();
      const url = new URL(path, origin);
      const file = files.get(url.pathname);
      if (file) return send(200, file.body, file.type);
      if (url.pathname === '/favicon.ico') return send(204);
      return send(200, dispatch(url, hub, directory));
    } catch (error) {
      if (error instanceof HubError) return send(error.status, { error: error.message });
      return send(500, { error: '读取失败，请核对本机版本。' });
    }
  };
}

// Compatibility adapter for the loopback contract tests. The desktop command never starts it.
export function createServer(hub, directory) {
  const read = createReader(hub, directory);
  return http.createServer((req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    const origin = req.headers.host === host ? 'http://' + host : null;
    const result = read(req.url, req.method, origin, req.headers.origin, req.headers['sec-fetch-site']);
    res.writeHead(result.status, result.headers);
    res.end(result.body);
  });
}

function localPlaywright() {
  const require = createRequire(import.meta.url);
  if (process.env.PLAYWRIGHT_MODULE) return require(process.env.PLAYWRIGHT_MODULE);
  try {
    return require('playwright');
  } catch {
    if (!process.env.APPDATA) throw Error('Install Playwright or set PLAYWRIGHT_MODULE to its entry file.');
    return require(join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
  }
}

// A disconnected Edge process on Windows can leave Playwright waiting for process cleanup.
// Let the caller finish reporting errors before the standalone command runs its exit handlers.
async function closeWorkbench(browser, standalone) {
  const closing = browser.close();
  if (!standalone || process.platform !== 'win32') return closing;
  let timer;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), 5000);
    });
    if (await Promise.race([closing.then(() => true), timeout])) return;
    const connected = browser.isConnected();
    setImmediate(() => process.exit(process.exitCode ?? (connected ? 1 : 0))).unref();
    if (connected) throw new HubError('工作台未能正常断开 Edge 连接。');
    console.error('Edge 已断开，清理等待超时，交由 Playwright 在命令退出时回收本次会话。');
  } finally {
    clearTimeout(timer);
  }
}

// The name is reserved for this context. No DNS resolution or socket is needed.
export async function openWorkbench(hub, directory, { headless = false, standalone = false } = {}) {
  const origin = 'https://workbench.invalid';
  const read = createReader(hub, directory);
  let browser;
  try {
    const { chromium } = localPlaywright();
    browser = await chromium.launch({
      channel: 'msedge',
      headless,
      args: [
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    });
    const context = await browser.newContext({
      viewport: { width: 1699, height: 828 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    const page = await context.newPage();
    context.on('page', (other) => {
      if (other !== page) void other.close();
    });
    await context.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || request.frame() !== page.mainFrame()) return route.abort();
      const headers = request.headers();
      return route.fulfill(
        read(url.pathname + url.search, request.method(), origin, headers.origin, headers['sec-fetch-site'])
      );
    });
    let closing;
    const close = () => (closing ??= closeWorkbench(browser, standalone));
    return { browser, page, origin, close };
  } catch {
    if (browser) await closeWorkbench(browser, standalone);
    throw new HubError('无法打开本机工作台，请核对 Microsoft Edge 和 Playwright 的安装及版本。');
  }
}
