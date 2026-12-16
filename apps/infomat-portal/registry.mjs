import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { legacyCatalog, validateManifest, visibleCatalog } from './catalog.mjs';
import { verifyAssertion } from './shared-kernel.mjs';
import { createStatusReader } from './webpage-status.mjs';
import { validateCatalog } from './public/contracts.js';

export const defaultCatalog = new URL('./portal-catalog.json', import.meta.url);
export function registry({
  catalogFile = defaultCatalog,
  probeHost,
  codeMapSocket,
  portalPort,
  statusReader,
  identity,
  origins,
  portalAuthority,
  portalOrigin,
  fetcher,
  checkRoutes,
}) {
  let current;
  async function load() {
    const raw = await readFile(catalogFile, 'utf8');
    if (current?.raw === raw) return current;
    const doc = validateManifest(JSON.parse(raw));
    if (!validateCatalog(visibleCatalog(doc, ['admin', 'developer']))) throw Error('INVALID_PUBLIC_CONTRACT');
    const items = legacyCatalog(doc);
    checkRoutes?.(items);
    const readStatus =
      statusReader ||
      createStatusReader({ items, host: probeHost, codeMapSocket, portalPort, portalAuthority, fetcher });
    const revision = createHash('sha256').update(JSON.stringify(doc)).digest('hex');
    current = { raw, doc, items, readStatus, revision };
    return current;
  }
  async function readDirectory(req, path, res) {
    const { doc, items, readStatus, revision } = await load();
    res.setHeader('X-Portal-Catalog', revision);
    if (path === '/api/health') return { status: 'ok', service: 'infomat-portal', version: '1.0.0' };
    // Preserve the v1 inventory shape behind the same session guard.
    if (path === '/api/services') return { services: items.map(({ pageMarker: _marker, ...e }) => e) };
    let roles = [];
    const assertion =
      req.headers['x-infomat-identity'] || req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (identity && assertion) {
      roles = verifyAssertion(assertion, identity.key, {
        issuer: identity.issuer,
        audience: 'infomat-portal',
      }).roles;
    }
    const view = visibleCatalog(doc, roles);
    res.setHeader('X-Portal-View', view.tiers.map((t) => t.id).join(','));
    if (origins)
      for (const entry of view.entries) {
        if (entry.access === 'portal' && portalAuthority)
          entry.base_url = portalOrigin ?? 'https://' + portalAuthority;
        if (entry.access !== 'host') continue;
        const origin = origins.get(entry.port);
        if (!origin) throw Error('Missing gateway mapping');
        entry.base_url = origin;
      }
    if (path === '/api/catalog') return view;
    const status = await readStatus();
    const ids = new Set(view.entries.map((e) => e.legacy_id));
    return { ...status, services: status.services.filter((s) => ids.has(s.id)) };
  }
  return { readDirectory, load };
}
