// One optional TLS-fronted, host-based gateway on the existing listener.
// No user-supplied target URLs. Keep cookies and application paths on separate origins.
import http from 'node:http';
import { directoryAsset, employeePath, mount, appPath } from './lan-entry.mjs';
import { appAsset, isAppAsset, pmoClient } from './app-assets.mjs';
import { transportFor } from './private-transport.mjs';
import { createPrivateKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import {
  audit,
  hasRole,
  httpError,
  issueAssertion,
  sendFailure,
  setting,
  verifyAssertion,
} from './shared-kernel.mjs';

const maintenance = new Map([
  [
    'GET',
    new Set([
      '/ops/',
      '/result-management',
      '/result-management.js',
      '/result-management.css',
      '/ops-contract.js',
      '/style.css',
      '/foundation/tokens.css',
      '/foundation/components.css',
      '/ops/api/ticket',
      '/ops/api/results',
    ]),
  ],
  ['POST', new Set(['/ops/api/results', '/ops/api/batches'])],
]);
function selectHeaders(headers, allow) {
  return Object.fromEntries(allow.filter((k) => headers[k] !== undefined).map((k) => [k, headers[k]]));
}
const common = [
  'accept',
  'content-type',
  'content-length',
  'accept-language',
  'x-requested-with',
  'sec-fetch-site',
];
const safeResponse = [
  'cache-control',
  'content-type',
  'content-disposition',
  'content-length',
  'content-encoding',
  'content-security-policy',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'etag',
  'last-modified',
  'retry-after',
  'allow',
  'content-range',
  'accept-ranges',
  'vary',
];
export function createIngress({
  domain,
  identity,
  orders,
  key,
  host,
  items,
  codeMapSocket,
  localPort,
  directoryPort = 3130,
  pinRoutes = false,
}) {
  const scheme = localPort ? 'http' : 'https';
  if (localPort) domain = 'localhost:' + localPort;
  if ((!localPort && (!identity?.issuer || !identity?.key)) || !domain || !host)
    throw Error('Incomplete gateway configuration');
  if (codeMapSocket !== undefined && codeMapSocket !== '/run/infomat/map.sock')
    throw Error('Invalid code map socket');
  const hosts = new Map();
  const origins = new Map();
  for (const entry of items.filter((e) => e.access === 'host')) {
    const id = entry.id === 'material-readiness' ? 'orders' : entry.id;
    const hostname = id + '.' + domain;
    hosts.set(hostname, entry);
    origins.set(entry.port, scheme + '://' + hostname);
  }
  const opsHost = 'orders-ops.' + domain;
  const order = items.find((e) => e.id === 'orders');
  if (order && key && orders) hosts.set(opsHost, order);
  const lanRoutes = new Map(
    [...hosts]
      .filter(([, item]) => item.id !== 'code-map' && item.port !== 18080)
      .map(([name, item]) => [appPath(item.id), name])
  );
  const handle = async (req, res, trace, session, lan) => {
    const route =
      lan &&
      (req.url.startsWith(employeePath + '/')
        ? employeePath
        : /^\/apps\/[a-z][a-z0-9-]*(?=\/)/.exec(req.url)?.[0]);
    if (lan && !route) return false;
    const prefix = route ? mount + route : '';
    const authority = lan ? lanRoutes.get(route) : req.headers.host?.toLowerCase();
    if (lan) req.url = req.url.slice(route.length);
    if (authority === 'portal.' + domain) return false;
    const target = hosts.get(authority);
    const ops = authority === opsHost;
    let actor;
    try {
      if (!target) throw httpError(404, 'UNKNOWN_GATEWAY_HOST');
      if (lan && !session) throw httpError(401, 'LOGIN_REQUIRED');
      const origin = lan?.portalOrigin ?? scheme + '://' + authority;
      if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\'))
        throw httpError(400, 'INVALID_PATH');
      const url = new URL(req.url, origin);
      const write = !['GET', 'HEAD'].includes(req.method);
      if (url.origin !== origin || ((write || req.headers.origin) && req.headers.origin !== origin))
        throw httpError(403, 'ORIGIN_MISMATCH');
      const internal = '127.0.0.1:' + target.port;
      const headers = selectHeaders(req.headers, common);
      headers.host = internal;
      headers['x-request-id'] = trace;
      if (req.headers.origin) headers.origin = 'http://' + internal;
      const id = target.id === 'material-readiness' ? 'orders' : target.id;
      const directory = session && id === 'organization-directory';
      if (session && id === 'pmo') {
        if (/^\/(?:@fs|__open-in-editor|__vite|@vite\/env|\.env)(?:[./]|$)/i.test(url.pathname))
          throw httpError(403, 'RESTRICTED_ROUTE');
        if (!write && url.pathname === '/@vite/client') {
          res.writeHead(200, {
            'Content-Type': 'text/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(req.method === 'HEAD' ? undefined : pmoClient);
          return true;
        }
      }
      const paired = directory && Object.hasOwn(session, 'directory');
      const protectedHost = ops || target.id === 'code-map' || target.port === 18080;
      if (protectedHost) {
        if (!identity) throw httpError(403, 'ENGINEERING_FORBIDDEN');
        const raw = req.headers['x-infomat-identity'];
        const claims = verifyAssertion(raw, identity.key, {
          audience: ops ? 'infomat-ops-gateway' : 'infomat-portal',
          issuer: identity.issuer,
        });
        actor = claims.sub;
        if (ops) {
          if (!hasRole(claims, 'data_ops_admin') || !maintenance.get(req.method)?.has(url.pathname))
            throw httpError(403, 'OPS_FORBIDDEN');
          if (
            write &&
            (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '') ||
              headers['x-requested-with'] !== 'order-reconciliation')
          )
            throw httpError(403, 'OPS_ORIGIN');
          if (req.headers['x-ops-ticket']) headers['x-ops-ticket'] = req.headers['x-ops-ticket'];
          headers.authorization =
            'Bearer ' +
            issueAssertion(
              { sub: actor, roles: ['data_ops_admin'], aud: 'order-reconciliation-ops', iss: orders },
              key
            );
        } else if (write || !['developer', 'admin'].some((role) => hasRole(claims, role)))
          throw httpError(403, 'ENGINEERING_FORBIDDEN');
      } else {
        if (
          ['orders', 'material-readiness'].includes(target.id) &&
          (/^\/(ops|result-management|ops-contract|api\/result-maintenance)\b/.test(url.pathname) ||
            (write && url.pathname !== '/api/material-readiness/check'))
        )
          throw httpError(403, 'RESTRICTED_ROUTE');
        if (directory) {
          if (
            target.port !== directoryPort ||
            (host !== '127.0.0.1' && !(paired && host === 'host.docker.internal' && target.port === 3130))
          )
            throw httpError(503, 'DIRECTORY_PEER_UNAVAILABLE');
          if (write && /^\/api\/session/i.test(url.pathname)) throw httpError(403, 'PORTAL_SESSION_ONLY');
          if (paired) {
            if (!session.directory) {
              const denied = session.directory === null;
              if (
                req.headers['sec-fetch-dest'] === 'document' ||
                (!req.headers['sec-fetch-dest'] && req.headers.accept?.includes('text/html'))
              ) {
                res.writeHead(denied ? 403 : 503, {
                  'Content-Type': 'text/html; charset=utf-8',
                  'Cache-Control': 'no-store',
                });
                res.end(
                  '<!doctype html><html lang="zh-CN"><title>组织与员工目录</title><main><h1>组织与员工目录</h1><p>' +
                    (denied ? '当前账号没有目录访问权限。' : '目录服务暂不可用，请稍后返回门户重新登录。') +
                    '</p></main></html>'
                );
                return true;
              }
              throw httpError(
                denied ? 403 : 503,
                denied ? 'DIRECTORY_ACCESS_DENIED' : 'DIRECTORY_UNAVAILABLE'
              );
            }
            if (url.pathname.startsWith('/api/integration/')) throw httpError(403, 'RESTRICTED_ROUTE');
            headers.cookie = session.directory.cookie;
          } else headers['x-infomat-directory-session'] = session.cookie;
        }
        Object.assign(
          headers,
          selectHeaders(req.headers, [
            ...(session ? [] : ['cookie']),
            'if-match',
            'if-none-match',
            'range',
            'x-csrf-token',
            'x-review-csrf',
            'x-request-token',
            'x-xsrf-token',
          ])
        );
      }
      if (session?.cookies.has(authority)) headers.cookie = session.cookies.get(authority);
      const upstream = await new Promise((resolve, reject) => {
        const outbound = http.request(
          {
            ...(target.id === 'code-map' && codeMapSocket
              ? { socketPath: codeMapSocket }
              : transportFor(host, target.port)),
            method: req.method,
            path: url.pathname + url.search,
            headers,
          },
          resolve
        );
        outbound.setTimeout(120000, () => outbound.destroy(new Error('timeout')));
        outbound.on('error', reject);
        req.on('aborted', () => outbound.destroy());
        req.pipe(outbound);
      });
      if (directory && !paired && upstream.headers['x-infomat-directory-session'] !== 'portal') {
        upstream.resume();
        throw httpError(503, 'DIRECTORY_PORTAL_DISABLED');
      }
      const reply = selectHeaders(upstream.headers, safeResponse);
      if (target.id === 'authoring' && upstream.headers['x-infomat-schema-digest'])
        reply['x-infomat-schema-digest'] = upstream.headers['x-infomat-schema-digest'];
      if (
        session &&
        !directory &&
        upstream.statusCode === 200 &&
        req.method === 'GET' &&
        isAppAsset(upstream.headers, url.pathname, id, lan)
      ) {
        const body = await appAsset(upstream, {
          id,
          path: url.pathname,
          prefix,
          lan: Boolean(lan),
          port: localPort,
        });
        delete reply.etag;
        delete reply['last-modified'];
        reply['content-length'] = body.length;
        reply['cache-control'] = 'no-store';
        res.writeHead(200, reply);
        res.end(body);
        return true;
      }
      if (
        paired &&
        upstream.statusCode === 200 &&
        req.method === 'GET' &&
        [
          '/',
          '/app.js',
          '/batch-import.js',
          '/research-attendance/',
          '/research-attendance/page.js',
        ].includes(url.pathname)
      ) {
        const body = await directoryAsset(upstream, url.pathname, lan ? mount + employeePath : '');
        delete reply.etag;
        delete reply['last-modified'];
        reply['content-length'] = body.length;
        reply['cache-control'] = 'no-store';
        res.writeHead(200, reply);
        res.end(body);
        return true;
      }
      if (session) {
        // Rehearsal identities remain per-app and expire with this portal session.
        for (const cookie of upstream.headers['set-cookie'] || []) {
          const pair = cookie.split(';', 1)[0];
          if (
            (target.id === 'process-review' && pair.startsWith('review_session=')) ||
            (target.id === 'pmo' && /^infomat_reward_demo_\d+=/.test(pair))
          ) {
            if (pair.endsWith('=')) session.cookies.delete(authority);
            else session.cookies.set(authority, pair);
          }
        }
        reply['cache-control'] = 'no-store';
      } else if (!protectedHost && upstream.headers['set-cookie']) {
        reply['set-cookie'] = upstream.headers['set-cookie'].map(
          (cookie) => cookie.replace(/;\s*Domain=[^;]*/gi, '') + '; Secure'
        );
      }
      if (upstream.headers.location) {
        const next = new URL(upstream.headers.location, 'http://' + internal);
        const redirected = next.hostname === '127.0.0.1' && origins.get(Number(next.port));
        if (!redirected) {
          upstream.resume();
          throw httpError(502, 'UNREGISTERED_REDIRECT');
        }
        const destination = hosts.get(new URL(redirected).host);
        if (lan && !destination) {
          upstream.resume();
          throw httpError(502, 'UNREGISTERED_REDIRECT');
        }
        reply.location =
          (lan ? origin + mount + appPath(destination.id) : next.host === internal ? origin : redirected) +
          next.pathname +
          next.search +
          next.hash;
      }
      res.writeHead(upstream.statusCode, reply);
      await pipeline(upstream, res);
    } catch (e) {
      if (!res.headersSent) sendFailure(res, e.status ? e : httpError(502, 'UPSTREAM_ERROR'), trace);
      else res.destroy();
    } finally {
      audit('gateway', {
        actor,
        action: req.method,
        resource: ops ? 'orders-ops' : target?.id,
        result: String(res.statusCode),
        requestId: trace,
      });
    }
    return true;
  };
  const portalAuthority = 'portal.' + domain;
  const pinned = routes(items);
  return {
    handle,
    codeMapSocket,
    origins,
    portalAuthority,
    scheme,
    opsOrigin: hosts.has(opsHost) ? scheme + '://' + opsHost : undefined,
    portalOrigin: scheme + '://' + portalAuthority,
    checkRoutes(next) {
      if ((localPort || pinRoutes) && routes(next) !== pinned) throw Error('GATEWAY_RESTART_REQUIRED');
    },
  };
}
function routes(items) {
  return JSON.stringify(
    items.map(({ id, access, host, port }) => [id, access, host, port]).sort(([a], [b]) => a.localeCompare(b))
  );
}
export async function configuredIngress(env, options) {
  const codeMapSocket = env.PORTAL_CODE_MAP_SOCKET;
  if (codeMapSocket !== undefined && !env.PORTAL_GATEWAY_DOMAIN)
    throw Error('Code map socket requires the gateway');
  if (!env.PORTAL_GATEWAY_DOMAIN) return;
  const domain = setting(env, 'PORTAL_GATEWAY_DOMAIN', /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/);
  const key = env.PORTAL_OPS_SIGNING_KEY_FILE
    ? createPrivateKey(await readFile(env.PORTAL_OPS_SIGNING_KEY_FILE))
    : undefined;
  if (key && (key.asymmetricKeyType !== 'ed25519' || !env.ORDER_OPS_ISSUER))
    throw Error('Invalid operations signing configuration');
  return createIngress({
    ...options,
    domain,
    pinRoutes: true,
    key,
    codeMapSocket,
    orders: env.ORDER_OPS_ISSUER,
  });
}
