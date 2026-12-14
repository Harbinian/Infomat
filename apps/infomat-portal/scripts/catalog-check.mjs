// Compare the served directory to the requested revision using the three public contracts.
import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { legacyCatalog, visibleCatalog } from '../catalog.mjs';
import { validators } from '../public/contracts.js';
export const revision = (doc) => createHash('sha256').update(JSON.stringify(doc)).digest('hex');
// Only an explicit DNS suffix is accepted, never a URL, authority or upstream.
function trustedDomain(domain) {
  if (
    typeof domain !== 'string' ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
  )
    throw Error('Invalid gateway domain');
  return domain;
}
export function gatewayArgs(argv) {
  const index = argv.findIndex((arg) => arg.startsWith('--gateway'));
  if (index < 0) return { args: argv };
  if (argv[index] !== '--gateway-domain' || index !== argv.length - 2)
    throw Error('Append --gateway-domain DOMAIN');
  return { args: argv.slice(0, index), gatewayDomain: trustedDomain(argv[index + 1]) };
}
// Derive the ordinary view independently of the gateway implementation or returned URLs.
function expectedCatalog(doc, gatewayDomain) {
  const view = visibleCatalog(doc);
  if (gatewayDomain === undefined) return view;
  trustedDomain(gatewayDomain);
  for (const entry of view.entries) {
    if (!['portal', 'host'].includes(entry.access)) throw Error('Unsupported gateway target');
    const name =
      entry.access === 'portal'
        ? 'portal'
        : entry.legacy_id === 'material-readiness'
          ? 'orders'
          : entry.legacy_id;
    const hostname = name + '.' + gatewayDomain;
    if (hostname.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))
      throw Error('Invalid gateway hostname');
    entry.base_url = 'https://' + hostname;
  }
  return view;
}
async function readEndpoint(url, gatewayDomain) {
  const signal = AbortSignal.timeout(5000);
  if (gatewayDomain === undefined) return fetch(url, { redirect: 'error', signal });
  // HTTP Host selects the virtual portal. Never resolve the supplied suffix,
  // follow a redirect, forward credentials or use the environment proxy.
  const response = await new Promise((resolve, reject) => {
    get(
      {
        hostname: '127.0.0.1',
        port: url.port || 80,
        path: url.pathname,
        agent: false,
        headers: { host: 'portal.' + gatewayDomain },
        signal,
      },
      resolve
    ).on('error', reject);
  });
  if (response.statusCode !== 200) {
    response.resume();
    if (response.statusCode >= 300 && response.statusCode < 400) throw Error('Unexpected gateway redirect');
    return new Response(null, { status: response.statusCode });
  }
  return new Response(response, { headers: response.headers });
}
export async function auditCatalog(doc, base, gatewayDomain) {
  const digest = revision(doc);
  const rows = legacyCatalog(doc);
  if (
    !(base instanceof URL) ||
    base.hostname !== '127.0.0.1' ||
    base.protocol !== 'http:' ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  )
    throw Error('Only local verification is supported');
  const view = expectedCatalog(doc, gatewayDomain);
  const paths = ['/api/health', '/api/services', '/api/catalog'];
  const [health, services, ordinary] = await Promise.all(
    paths.map(async (path) => {
      const response = await readEndpoint(new URL(path, base), gatewayDomain);
      const data = await response.json().catch(() => null);
      return {
        path,
        code: response.status,
        valid: validators[path](data),
        digest: response.headers.get('x-portal-catalog') === digest,
        data,
      };
    })
  );
  const expected = rows.map(({ pageMarker: _marker, ...row }) => row);
  const deployed = Array.isArray(services.data?.services) ? services.data.services : [];
  const differences = expected.flatMap((row) => {
    const current = deployed.filter((s) => s?.id === row.id);
    if (current.length !== 1) return [{ id: row.id, fields: [current.length ? 'duplicate' : 'missing'] }];
    const changed = Object.keys(row).filter((key) => !isDeepStrictEqual(row[key], current[0][key]));
    if (Object.keys(current[0]).some((k) => !Object.hasOwn(row, k))) changed.push('unexpected-field');
    return changed.length ? [{ id: row.id, fields: changed }] : [];
  });
  const statuses = [health, services, ordinary].map(({ path, code, digest }) => ({ path, code, digest }));
  const healthOk = health.data?.status === 'ok' && health.data?.service === 'infomat-portal';
  const legacyMatches = isDeepStrictEqual(deployed, expected);
  const viewMatches = isDeepStrictEqual(ordinary.data, view);
  const matches =
    healthOk &&
    legacyMatches &&
    viewMatches &&
    statuses.every((s) => s.code === 200 && s.digest) &&
    [health, services, ordinary].every((s) => s.valid);

  return {
    ...(gatewayDomain === undefined ? {} : { gatewayDomain }),
    matches,
    healthOk,
    legacyMatches,
    viewMatches,
    statuses,
    differences,
    liveCount: deployed.length,
    expectedCount: expected.length,
  };
}
