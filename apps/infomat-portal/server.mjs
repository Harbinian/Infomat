// Inputs: the fixed application catalog and PORTAL_* runtime settings.
// Navigation and probes stay read-only. The optional change BFF has its own control store.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { portalSettings, validateManifest, legacyCatalog } from './catalog.mjs';
import { registry, defaultCatalog } from './registry.mjs';
import { configuredIngress } from './ingress.mjs';
import { validators } from './public/contracts.js';
import { requestId, audit } from './shared-kernel.mjs';
import { createPublicKey } from 'node:crypto';
import { createStatusReader as makeReader } from './webpage-status.mjs';
export { fetchWebpage, probeService } from './webpage-status.mjs';

const catalog = legacyCatalog(validateManifest(JSON.parse(await readFile(defaultCatalog, 'utf8'))));
export const services = catalog.map(({ pageMarker: _marker, ...item }) => item);

export function createStatusReader({ items = catalog, ...settings } = {}) {
  return makeReader({ items, ...settings });
}

const staticFiles = new Map([
  ['/directory.js', ['directory.js', 'text/javascript; charset=utf-8']],
  ['/contracts.js', ['contracts.js', 'text/javascript; charset=utf-8']],
  ['/foundation/ui.js', ['foundation/ui.js', 'text/javascript; charset=utf-8']],
  ['/foundation/components.css', ['foundation/components.css', 'text/css; charset=utf-8']],
  ['/foundation/tokens.css', ['foundation/tokens.css', 'text/css; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/workspace-ui.css', ['workspace-ui.css', 'text/css; charset=utf-8']],
  ['/workspace-ui.js', ['workspace-ui.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/changes/', ['changes/index.html', 'text/html; charset=utf-8']],
  ['/changes/app.js', ['changes/app.js', 'text/javascript; charset=utf-8']],
  ['/changes/styles.css', ['changes/styles.css', 'text/css; charset=utf-8']],
  ['/reference-data/', ['reference-data/index.html', 'text/html; charset=utf-8']],
  ['/reference-data/app.js', ['reference-data/app.js', 'text/javascript; charset=utf-8']],
  ['/reference-data/charts.js', ['reference-data/charts.js', 'text/javascript; charset=utf-8']],
  ['/reference-data/model.js', ['reference-data/model.js', 'text/javascript; charset=utf-8']],
  ['/reference-data/styles.css', ['reference-data/styles.css', 'text/css; charset=utf-8']],
  ['/reference-data/snapshot.json', ['reference-data/snapshot.json', 'application/json; charset=utf-8']],
]);

export function createPortalServer({
  probeHost = '127.0.0.1',
  statusReader,
  changes,
  catalogFile,
  identity,
  gateway,
} = {}) {
  const { readDirectory, load } = registry({
    catalogFile,
    probeHost,
    portalPort: () => server.address().port,
    statusReader,
    identity,
    origins: gateway?.origins,
    portalAuthority: gateway?.portalAuthority,
    codeMapSocket: gateway?.codeMapSocket,
    checkRoutes: gateway?.checkRoutes,
  });
  const server = http.createServer(async (request, response) => {
    const trace = requestId(request);
    response.setHeader('X-Request-Id', trace);
    const localProbe =
      request.url === '/api/health' &&
      /^127\.0\.0\.1(?::\d+)?$/.test(request.headers.host || '') &&
      ['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
    if (gateway && !localProbe) {
      try {
        await load();
      } catch {
        audit('portal.error', { requestId: trace, result: 'GATEWAY_CATALOG_UNAVAILABLE' });
        response.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(JSON.stringify({ error: 'GATEWAY_CATALOG_UNAVAILABLE' }));
        return;
      }
      if (await gateway.handle(request, response, trace)) return;
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    );
    response.setHeader('Cache-Control', 'no-store');
    if (request.url.startsWith('/api/changes/')) {
      if (!changes) {
        response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'CHANGE_DISABLED' }));
        return;
      }
      return changes.handle(request, response, new URL(request.url, 'http://portal.local'));
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' });
      response.end();
      return;
    }
    try {
      const path = new URL(request.url, 'http://portal.local').pathname;
      let body;
      let contentType = 'application/json; charset=utf-8';
      if (Object.hasOwn(validators, path)) {
        const data = await readDirectory(request, path, response);
        if (!validators[path](data)) throw Error('INVALID_RESPONSE');
        body = JSON.stringify(data);
      } else if (
        staticFiles.has(path) &&
        (!path.startsWith('/changes/') || (await changes?.visible?.(request.headers)))
      ) {
        const [filename, type] = staticFiles.get(path);
        body = await readFile(new URL(`./public/${filename}`, import.meta.url));
        if (path === '/' && (await changes?.visible?.(request.headers)))
          body = body
            .toString()
            .replace(
              '<!-- change-control -->',
              '<a class="change-entry" href="/changes/">数据更正申请与审批 ↗</a>'
            );
        contentType = type;
      } else {
        response.writeHead(404);
        response.end('Not found');
        return;
      }
      response.writeHead(200, { 'Content-Type': contentType });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      const rejected = error.code === 'INVALID_ASSERTION';
      audit('portal.error', {
        requestId: trace,
        result: rejected ? 'INVALID_ASSERTION' : 'PORTAL_UNAVAILABLE',
      });
      response.writeHead(rejected ? 401 : 503, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: rejected ? 'INVALID_ASSERTION' : 'PORTAL_UNAVAILABLE' }));
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port, bindHost, probeHost } = portalSettings(process.env);
  const changes =
    process.env.CHANGE_ENABLED !== '1'
      ? undefined
      : await import('./changes/api.mjs')
          .then(({ configuredControl }) => configuredControl(process.env))
          .catch(() => {
            throw new Error('CHANGE_CONTROL_STARTUP_FAILED');
          });
  const identity = process.env.PORTAL_IDENTITY_KEY_FILE
    ? {
        key: createPublicKey(await readFile(process.env.PORTAL_IDENTITY_KEY_FILE)),
        issuer: process.env.PORTAL_IDENTITY_ISSUER,
      }
    : undefined;
  const gateway = await configuredIngress(process.env, { identity, items: catalog, host: probeHost });
  const server = createPortalServer({ probeHost, changes, identity, gateway });
  server.once('listening', () => changes?.start());
  server.once('close', () => changes?.close().catch(() => console.error('CHANGE_CONTROL_CLOSE_FAILED')));
  server.listen(port, bindHost, () => console.log(`Infomat portal listening on http://${bindHost}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
