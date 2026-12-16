// Inputs: the fixed application catalog and PORTAL_* runtime settings.
// Navigation and probes stay read-only. The optional change BFF has its own control store.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { portalSettings, validateManifest, legacyCatalog } from './catalog.mjs';
import { registry, defaultCatalog } from './registry.mjs';
import { createAccountClient } from './account-client.mjs';
import { createDirectoryClient } from './directory-client.mjs';
import { createLanEntries, enterLan, lanAsset, lanCatalog } from './lan-entry.mjs';
import { createPortalAccess } from './portal-session.mjs';
import { configuredIngress, createIngress } from './ingress.mjs';
import { validators } from './public/contracts.js';
import { requestId, audit } from './shared-kernel.mjs';
import { createPublicKey } from 'node:crypto';
import { createStatusReader as makeReader, fetchWebpage } from './webpage-status.mjs';
export { fetchWebpage, probeService } from './webpage-status.mjs';

const catalog = legacyCatalog(validateManifest(JSON.parse(await readFile(defaultCatalog, 'utf8'))));
export const services = catalog.map(({ pageMarker: _marker, ...item }) => item);

export function createStatusReader({ items = catalog, ...settings } = {}) {
  return makeReader({ items, ...settings });
}

const staticFiles = new Map([
  ['/campus.svg', ['campus.svg', 'image/svg+xml']],
  ['/login.html', ['login.html', 'text/html; charset=utf-8']],
  ['/login.js', ['login.js', 'text/javascript; charset=utf-8']],
  ['/login.css', ['login.css', 'text/css; charset=utf-8']],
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
  accounts,
  directoryClient,
  lanHosts = [],
  directoryOnly = false,
  isolatedRoutes,
} = {}) {
  let directory, access, lanEntries;
  function initialize() {
    if (!directoryOnly) {
      gateway ??= createIngress({
        localPort: server.address().port,
        identity,
        items: catalog,
        host: probeHost,
        ...isolatedRoutes,
      });
      accounts ??= createAccountClient();
      access = createPortalAccess({ accounts, gateway, directoryClient });
      lanEntries = createLanEntries(lanHosts, server.address().port, accounts, directoryClient);
    }
    directory = registry({
      catalogFile,
      probeHost,
      portalPort: () => server.address().port,
      statusReader,
      identity,
      origins: gateway?.origins,
      portalAuthority: gateway?.portalAuthority,
      portalOrigin: gateway?.portalOrigin,
      // Probe the private, built-in page without sending a user's credentials to any target.
      fetcher: access
        ? async (url, options) => {
            if (
              url.port === String(server.address().port) &&
              url.hostname === '127.0.0.1' &&
              url.pathname === '/reference-data/'
            )
              return new Response(
                await readFile(new URL('./public/reference-data/index.html', import.meta.url)),
                {
                  headers: { 'Content-Type': 'text/html' },
                }
              );
            return fetchWebpage(url, options);
          }
        : undefined,
      codeMapSocket: gateway?.codeMapSocket,
      checkRoutes: gateway?.checkRoutes,
    });
  }
  const server = http.createServer(async (request, response) => {
    const trace = requestId(request);
    response.setHeader('X-Request-Id', trace);
    const local = server.address().port;
    const localAlias =
      gateway?.scheme === 'http' &&
      ['localhost:' + local, '127.0.0.1:' + local].includes(request.headers.host);
    // Docker's published port does not preserve the host's loopback peer address.
    const localProbe =
      request.url === '/api/health' &&
      ['GET', 'HEAD'].includes(request.method) &&
      (localAlias ||
        (/^127\.0\.0\.1(?::\d+)?$/.test(request.headers.host || '') &&
          ['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)));
    let page;
    const lan = lanEntries?.get(request.headers.host);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (access && !localProbe) {
      if (localAlias) {
        if (request.method === 'GET' && /^\/(?!\/)/.test(request.url) && !request.url.includes('\\')) {
          response.writeHead(303, { Location: gateway.portalOrigin + request.url });
          response.end();
          return;
        }
      }
      try {
        if (lan && !enterLan(request, response, lan)) return;
        page = await (lan?.access ?? access).authorize(request, response);
        if (!page) return;
      } catch (error) {
        const known = error.status && /^[A-Z_]+$/.test(error.code);
        const reason = known ? error.code : 'ACCOUNT_UNAVAILABLE';
        response.writeHead(known ? error.status : 503, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: reason }));
        return;
      }
    }
    if (gateway && !localProbe) {
      try {
        await directory.load();
      } catch {
        audit('portal.error', { requestId: trace, result: 'GATEWAY_CATALOG_UNAVAILABLE' });
        response.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(JSON.stringify({ error: 'GATEWAY_CATALOG_UNAVAILABLE' }));
        return;
      }
      if (await gateway.handle(request, response, trace, page?.session, lan)) return;
    }
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    );
    if ((page?.path ?? request.url).startsWith('/api/changes/')) {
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
      const path = page?.path ?? new URL(request.url, 'http://portal.local').pathname;
      let body;
      let contentType = 'application/json; charset=utf-8';
      if (Object.hasOwn(validators, path)) {
        const data = await directory.readDirectory(request, path, response);
        if (lan && path === '/api/catalog') lanCatalog(data, lan);
        if (!validators[path](data)) throw Error('INVALID_RESPONSE');
        body = JSON.stringify(data);
      } else if (
        staticFiles.has(path) &&
        (!path.startsWith('/changes/') || (await changes?.visible?.(request.headers)))
      ) {
        const [filename, type] = staticFiles.get(path);
        body = await readFile(new URL(`./public/${filename}`, import.meta.url));
        if (lan) body = lanAsset(type, body);
        if (path === '/' && page?.session) {
          const name = page.session.name
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
          body = body
            .toString()
            .replace(
              '<!-- portal-user -->',
              () =>
                '<span id="user-name">' +
                name +
                '</span><button id="logout" class="ui-button">退出登录</button>'
            );
        }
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
  server.once('listening', initialize);
  server.once('close', () => {
    access?.close();
    for (const lan of lanEntries?.values() || []) lan.access.close();
  });
  return server;
}

export async function startPortal({ directoryOnly = false } = {}) {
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
  const accounts = directoryOnly ? undefined : createAccountClient(process.env.PORTAL_ACCOUNT_ORIGIN);
  const paired = process.env.PORTAL_DIRECTORY_MODE === 'paired-login';
  const lanHosts = process.env.PORTAL_LAN_HOSTS?.split(',') || [];
  if (
    (paired &&
      (gateway ||
        directoryOnly ||
        probeHost !== 'host.docker.internal' ||
        process.env.PORTAL_ACCOUNT_ORIGIN !== 'http://host.docker.internal:3000')) ||
    (lanHosts.length && (!paired || identity || changes)) ||
    (!paired && process.env.PORTAL_DIRECTORY_MODE)
  )
    throw Error('Invalid paired portal configuration');
  const directoryClient = paired ? createDirectoryClient() : undefined;
  const server = createPortalServer({
    probeHost,
    changes,
    identity,
    gateway,
    directoryOnly,
    accounts,
    directoryClient,
    lanHosts,
  });
  server.once('listening', () => changes?.start());
  server.once('close', () => changes?.close().catch(() => console.error('CHANGE_CONTROL_CLOSE_FAILED')));
  server.listen(port, bindHost, () => console.log(`Infomat portal listening on http://${bindHost}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startPortal();
