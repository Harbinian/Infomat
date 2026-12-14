// One optional TLS-fronted, host-based gateway on the existing listener.
// No user-supplied target URLs. Keep cookies and application paths on separate origins.
import http from 'node:http';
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
export function createIngress({ domain, identity, orders, key, host, items, codeMapSocket }) {
  if (!identity?.issuer || !identity?.key || !domain || !host)
    throw Error('Incomplete gateway configuration');
  if (codeMapSocket !== undefined && codeMapSocket !== '/run/infomat/map.sock')
    throw Error('Invalid code map socket');
  const hosts = new Map();
  const origins = new Map();
  for (const entry of items.filter((e) => e.access === 'host')) {
    const id = entry.id === 'material-readiness' ? 'orders' : entry.id;
    const hostname = id + '.' + domain;
    hosts.set(hostname, entry);
    origins.set(entry.port, 'https://' + hostname);
  }
  const opsHost = 'orders-ops.' + domain;
  const order = items.find((e) => e.id === 'orders');
  if (order && key && orders) hosts.set(opsHost, order);
  const handle = async (req, res, trace) => {
    const authority = req.headers.host?.toLowerCase();
    if (authority === 'portal.' + domain) return false;
    const target = hosts.get(authority);
    const ops = authority === opsHost;
    let actor;
    try {
      if (!target) throw httpError(404, 'UNKNOWN_GATEWAY_HOST');
      const origin = 'https://' + authority;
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
      const protectedHost = ops || target.id === 'code-map' || target.port === 18080;
      if (protectedHost) {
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
        Object.assign(
          headers,
          selectHeaders(req.headers, [
            'cookie',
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
      const upstream = await new Promise((resolve, reject) => {
        const outbound = http.request(
          {
            ...(target.id === 'code-map' && codeMapSocket
              ? { socketPath: codeMapSocket }
              : { hostname: host, port: target.port }),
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
      const reply = selectHeaders(upstream.headers, safeResponse);
      if (target.id === 'authoring' && upstream.headers['x-infomat-schema-digest'])
        reply['x-infomat-schema-digest'] = upstream.headers['x-infomat-schema-digest'];
      if (!protectedHost && upstream.headers['set-cookie']) {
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
        reply.location =
          (next.host === internal ? origin : redirected) + next.pathname + next.search + next.hash;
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
  return { handle, codeMapSocket, origins, portalAuthority: 'portal.' + domain };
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
  // Text and search may change in place. Changing a proxy target needs a matching restart.
  const routes = (items) =>
    JSON.stringify(
      items
        .map(({ id, access, host, port }) => [id, access, host, port])
        .sort(([a], [b]) => a.localeCompare(b))
    );
  const pinned = routes(options.items);
  return {
    ...createIngress({ ...options, domain, key, codeMapSocket, orders: env.ORDER_OPS_ISSUER }),
    checkRoutes(items) {
      if (routes(items) !== pinned) throw Error('GATEWAY_RESTART_REQUIRED');
    },
  };
}
