// Run through verify-workspace.mjs. Exercise the production HTTP handlers against
// separate synthetic catalogs and databases on three loopback sockets.
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fieldId } from '../../apps/data-lineage-review-service/store.mjs';
import { configureCatalog, atlasSnapshot, verifyMapOperations } from './verify-map-operations.mjs';
import { createExchangeCheck } from './verify-exchange.mjs';

assert.equal(process.env.MAP_SYNTHETIC_TEST, '1', 'Use node apps/data-map-service/verify-workspace.mjs');
assert(!Object.keys(process.env).some((key) => /^(?:REVIEW_|DATA_MAP_)/.test(key)));
const artifacts = fileURLToPath(new URL('../../artifacts/map-workspace/', import.meta.url));
await mkdir(artifacts, { recursive: true });
const root = await mkdtemp(join(artifacts, 'fixture-'));
const write = async (name, value) => {
  const path = join(root, name);
  await writeFile(path, JSON.stringify(value), { flag: 'wx' });
  return path;
};
const sockets = [];
async function reserve() {
  const server = http.createServer();
  sockets.push(server);
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const port = server.address().port;
  return { port, server, origin: 'http://127.0.0.1:' + port };
}
const web = await reserve(),
  backend = await reserve(),
  map = await reserve();
// The desktop case uses a public snapshot column name, with synthetic lineage and roles.
const desktop = process.env.MAP_EDGE_TEST === '1';
const [table, column] = desktop ? ['dbo.SO_SODetails', 'iSOsID'] : ['dbo.sample', 'code'];
const id = fieldId('用友U8', table, column);
const field = {
  id: 'MO-01',
  system: '用友U8',
  group: 'lineage',
  title: '示例流程引用',
  source: 'dbo.previous.code',
  target: table + '.' + column,
  evidence: '合成依据',
};
const position = {
  id: 'POS-' + 'a'.repeat(24),
  department: '合成部门',
  office: '',
  team: '',
  name: '核对岗',
};
const catalog = await write('catalog.json', { format: 'field-lineage-review-v1', items: [field] });
const positions = await write('positions.json', {
  format: 'review-position-catalog-v1',
  source: { date: '2026-01-01' },
  positions: [position],
});
const expanded = process.env.MAP_CONTRACTS === '1';
if (expanded) Object.assign(process.env, await configureCatalog({ root, write, catalog, table, column, id }));
const html = Buffer.from('<html><head></head><body>fixture</body></html>');
await writeFile(join(root, 'example.html'), html, { flag: 'wx' });
await write('site-manifest.json', {
  homepage: '/example.html',
  overview: '/example.html',
  files: {
    '/example.html': {
      file: 'example.html',
      bytes: html.length,
      sha256: createHash('sha256').update(html).digest('hex'),
    },
  },
});
Object.assign(process.env, {
  DATA_MAP_EMBEDDED: '1',
  DATA_MAP_PORT: String(map.port),
  DATA_MAP_MATRIX_PORT: String(web.port),
  DATA_MAP_DATA_DIR: join(root, 'map'),
  DATA_MAP_SNAPSHOTS: root,
  DATA_MAP_SITE_DIR: root,
  REVIEW_RESPONSIBILITY_ONLY: '1',
  REVIEW_HOST_PORT: String(web.port),
  REVIEW_DATA_MAP_PORT: String(map.port),
  REVIEW_API_ORIGIN: backend.origin,
  REVIEW_CATALOG_PATH: catalog,
  REVIEW_POSITION_CATALOG_PATH: positions,
  REVIEW_DATA_DIR: join(root, 'roles'),
});
// No renderer is needed. Stub only the optional Three.js asset reads, and
// hand the map listener its already reserved socket to prevent a port race.
const webUrl = new URL('../../apps/data-lineage-review-service/web.mjs', import.meta.url).href;
const mapReviewUrl = new URL('./server.mjs', webUrl).href;
const mapUrl = new URL('../../apps/data-map-service/server.mjs', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    // Production runs these applications in separate processes. The host allowlist
    // is captured at module load and must use the matching port for each one.
    if (context.parentURL === mapReviewUrl && specifier === './http-interface.mjs')
      return next('./http-interface.mjs?map-fixture', context);
    if (context.parentURL === webUrl && specifier === 'node:fs')
      return { url: 'fixture:web-files', shortCircuit: true };
    if (context.parentURL === mapUrl && specifier === 'node:http')
      return { url: 'fixture:listener', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (expanded && url === new URL('./desktop-atlas.mjs', mapUrl).href) {
      // Seed only the in-memory cache. HTTP dispatch, validation, writes and exports run unchanged.
      const result = next(url, context);
      const code = Buffer.from(result.source).toString('utf8');
      assert.match(code, /let snapshot;/);
      return { ...result, source: code + '\nsnapshot=(' + atlasSnapshot.toString() + ')();\n' };
    }
    if (url === 'fixture:web-files')
      return {
        format: 'module',
        shortCircuit: true,
        source:
          "import {readFileSync as read} from 'node:fs';export const readFileSync=(path,...rest)=>String(path).includes('/node_modules/three/')||String(path).endsWith('/example.json')?Buffer.alloc(0):read(path,...rest)",
      };
    if (url === 'fixture:listener')
      return {
        format: 'module',
        shortCircuit: true,
        source: "export default { createServer:globalThis[Symbol.for('map.synthetic.listener')] }",
      };
    return next(url, context);
  },
});
const wrapped = Symbol.for('map.synthetic.listener');
globalThis[wrapped] = (listener) => {
  map.server.on('request', listener);
  return {
    listen(port, host) {
      assert.equal(host, '127.0.0.1');
      assert.equal(port, map.port);
    },
    close() {},
  };
};
const stores = [];
try {
  const roles = await import('../../apps/data-lineage-review-service/server.mjs?role-fixture');
  stores.push(roles.reviewContextForMap.store);
  backend.server.on('request', roles.handleReviewRequest);
  const { handleReviewPage } = await import('../../apps/data-lineage-review-service/web.mjs');
  web.server.on('request', handleReviewPage);
  process.env.REVIEW_RESPONSIBILITY_ONLY = '0';
  process.env.REVIEW_HOST_PORT = String(map.port);
  process.env.REVIEW_DATA_DIR = process.env.DATA_MAP_DATA_DIR;
  const governance = await import('../../apps/data-lineage-review-service/server.mjs');
  stores.push(governance.reviewContextForMap.store);
  const notes = { 'MO-01': { writeRule: 'historical-rule', changeRule: 'historical-change' } };
  const original = {
    completed: true,
    masterData: true,
    lineageNotes: notes,
    matrix: { create: { R: 'historical-role' } },
  };
  for (const store of stores)
    store.save(id, { expectedVersion: 0, submissionId: randomUUID(), record: original });
  await import('../../apps/data-map-service/server.mjs');
  process.env.REVIEW_RESPONSIBILITY_ONLY = '1';
  assert.equal(map.server.listenerCount('request'), 1);
  if (process.env.MAP_CONTRACTS === '1') {
    map.contract = await createExchangeCheck('data-map');
    web.contract = await createExchangeCheck('field-responsibility-review');
  }
  const call = async (target, path, { body, origin = target.origin, status = 200, absent, invalid } = {}) => {
    const request = new Request(target.origin + path, {
      redirect: 'manual',
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: invalid === 'json' ? body : JSON.stringify(body),
    });
    const response = await fetch(request.clone());
    assert.equal(response.status, status, path + ' HTTP ' + response.status);
    if (path.startsWith('/api/') || path === '/healthz' || path.startsWith('/architecture/dataset'))
      await target.contract?.verify(request, response, { absent, invalid });
    return response;
  };
  const json = async (...args) => (await call(...args)).json();
  const download = async (target, path) => {
    const response = await call(target, path);
    assert.match(response.headers.get('content-disposition') || '', /attachment/);
    return response.json();
  };
  const search = '?field=' + id + '&source=test';
  for (const source of [map, web]) {
    for (const route of [
      '/api/health',
      '/api/fields',
      '/api/catalog',
      '/api/catalog-audit',
      '/api/lineage/summary',
      '/api/lineage-candidates',
      '/api/items/MO-01/reviews',
    ])
      await json(source, route);
    const found = await json(
      source,
      '/api/lineage/search?' + new URLSearchParams({ q: column, system: '用友U8' })
    );
    assert(found.fields.some((field) => field.id === id));
    const trace = await json(source, '/api/lineage/trace?field=' + id);
    assert.equal(trace.root.id, id);
    await download(source, '/api/lineage/export');
  }
  assert.equal((await json(map, '/healthz')).status, 'ok');
  for (const [source, path, target, destination] of [
    [web, '/', web, '/matrix'],
    [web, '/trace', map, '/trace'],
    [web, '/architecture', map, '/architecture'],
    [map, '/matrix', web, '/matrix'],
    [map, '/legacy-map', map, '/example.html'],
    [map, '/overview', map, '/example.html'],
  ]) {
    const res = await call(source, path + search, { status: 302 });
    assert.equal(
      new URL(res.headers.get('location'), source.origin).href,
      target.origin + destination + search
    );
  }
  const shell = await (await call(map, '/trace' + search)).text();
  for (const path of ['/governance', '/architecture', '/example.html'])
    assert.equal(await (await call(map, path + search)).text(), shell);
  assert.match(await (await call(web, '/matrix' + search)).text(), /字段职责评审/);
  const prefix = '/api/fields/' + id,
    govern = prefix + '/governance',
    matrix = prefix + '/matrix';
  const record = await json(map, govern);
  assert.equal(record.review.legacyVersion, 1);
  assert.deepEqual(record.review.lineageNotes, notes);
  const edit = {
    catalogDigest: record.catalogDigest,
    expectedVersion: 0,
    submissionId: randomUUID(),
    reviewer: '演练',
    masterData: false,
    lineageNotes: { 'MO-01': { writeRule: 'map-only', changeRule: 'next' } },
  };
  await call(map, govern, { body: edit, origin: web.origin, status: 403 });
  await call(map, govern, { body: { ...edit, lineageNotes: {} }, status: 409 });
  await call(map, matrix, { body: edit, status: 404, absent: true });
  await call(map, '/api/fields/missing/governance', { status: 404 });
  await call(map, '/api/fields/missing/governance', { body: edit, status: 404 });
  await call(map, govern, { body: { ...edit, reviewer: '' }, status: 400 });
  await call(map, '/_view/api/export', { status: 404 });
  assert.equal((await json(map, govern, { body: edit })).review.version, 1);
  await call(map, govern, { body: { ...edit, submissionId: randomUUID() }, status: 409 });
  const updated = await json(map, govern);
  assert.equal(updated.history.length, 1);
  assert.deepEqual(updated.legacyHistory[0].lineageNotes, notes);
  const current = await download(map, '/api/governance/export');
  const old = await download(map, '/api/export');
  assert.deepEqual({ ...current, exportedAt: null }, { ...old, exportedAt: null });
  assert.equal(current.fieldHistory.length, 1);
  assert.equal(current.legacyFieldHistory.length, 1);
  assert(!JSON.stringify(current).includes('historical-role'));
  assert.deepEqual(current.fieldHistory[0].lineageNotes, edit.lineageNotes);
  const metadata = await json(web, '/api/fields');
  assert.equal(metadata.responsibilityOnly, true);
  assert.equal(metadata.dataMapPort, map.port);
  assert(metadata.fields.some((field) => field.id === id));
  assert.equal(record.field.id, id);
  const prior = await json(web, matrix);
  assert.equal(prior.review.legacyVersion, 1);
  assert.equal(prior.review.completed, false);
  const selections = Object.fromEntries(
    ['create', 'read', 'update', 'retire'].map((action) => [action, { R: [], A: [], C: [], I: [] }])
  );
  selections.create.R = null;
  selections.read.R = [position.id];
  const body = {
    scope: prior.scope,
    catalogDigest: metadata.catalogDigest,
    positionCatalogDigest: metadata.positionCatalog.digest,
    expectedVersion: 0,
    submissionId: randomUUID(),
    completed: true,
    selections,
  };
  await call(web, govern, { body: edit, status: 409, absent: true });
  await call(web, '/api/fields/missing/matrix', { status: 404 });
  await call(web, '/api/fields/missing/matrix', { body, status: 404 });
  await call(web, '/api/collection-batches/missing/report.csv', { status: 404 });
  await call(web, matrix, { body, origin: map.origin, status: 403 });
  await call(web, matrix, { body: { ...body, masterData: false }, status: 409, invalid: 'body' });
  const saved = (await json(web, matrix, { body })).review;
  assert.equal(saved.version, 1);
  assert.equal(saved.matrix.create.R, 'historical-role');
  assert(saved.matrix.read.R.includes(position.name));
  assert.deepEqual((await json(web, matrix, { body })).review, saved);
  const history = await json(web, matrix + '?history=1');
  const progress = await json(web, '/api/progress');
  assert.equal(progress.fieldStates[id].version, saved.version);
  assert.equal(progress.fieldStates[id].status, 'completed');
  assert.equal(history.jointHistory.length, 1);
  assert.equal(history.history.length, 1);
  const roleExport = await download(web, '/api/responsibilities/export');
  assert.equal(roleExport.sourceCatalogs[0].history.length, 1);
  assert(!JSON.stringify(roleExport).includes('historical-rule'));
  assert(JSON.stringify(roleExport).includes('historical-role'));
  const csv = await call(web, '/api/collection-batches/outline-revision/report.csv');
  assert.match(csv.headers.get('content-disposition'), /attachment/);
  const csvText = await csv.text();
  assert.match(csvText, /原联合评审版本/);
  assert(!csvText.includes('historical-rule'));
  const legacy = await json(web, '/api/export');
  assert.notEqual(legacy.format, roleExport.format);
  assert(JSON.stringify(legacy).includes('historical-rule'));
  assert(!JSON.stringify(legacy).includes('map-only'));
  if (expanded) {
    await verifyMapOperations({ map, web, id, call, json, download });
    map.contract.report();
    web.contract.report();
  }
  for (const store of stores) {
    assert.equal(store.history(id).length, 1);
    assert.deepEqual(store.latest(id).lineageNotes, notes);
  }
  console.log(
    'PASS dual map/role redirects, legacy export, role-only export, field history and denied cross-writes'
  );
  if (desktop) {
    const { verifyFieldNavigation } = await import('./verify-field-navigation.mjs');
    await verifyFieldNavigation({ map, web, id, root, table, column });
  }
} finally {
  hooks.deregister();
  delete globalThis[wrapped];
  for (const server of sockets) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  for (const store of stores) store.close();
}
