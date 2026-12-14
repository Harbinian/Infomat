// Loopback tests, synthetic identities and a temporary order result store. Never collect source data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, request } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPortalServer } from '../server.mjs';
import { createIngress, configuredIngress } from '../ingress.mjs';
import { issueAssertion, verifyAssertion } from '../shared-kernel.mjs';
import { validateManifest, visibleCatalog, legacyCatalog } from '../catalog.mjs';
import { validators } from '../public/contracts.js';
import { searchIndex, destination, fieldAction } from '../public/directory.js';
import { mapLink } from '../../data-lineage-review-service/public/review-model.js';
import { snapshotLink } from '../../data-lineage-review-service/public/field-presentation.js';
import { fixture, commands } from '../../order-reconciliation-service/scripts/isolated-orders.mjs';
import { workspaceView } from '../../../pmo/gantt-react/src/utils/workspaceRoutes.js';
import { initialSection, responsibilityLink } from '../../process-review-service/public/workspace.js';
import protocol from '../../mdm-platform/shared/browserProtocol.js';
import { paths as directoryPaths } from '../../organization-directory-service/public/directory-navigation.mjs';
const doc = JSON.parse(await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8'));
const pair = generateKeyPairSync('ed25519');
const identity = { issuer: 'test-issuer', key: pair.publicKey };
const token = (roles, aud = 'infomat-portal') =>
  issueAssertion({ roles, sub: 'isolated-user', aud, iss: identity.issuer }, pair.privateKey);
async function listen(t, options = {}) {
  const server = createPortalServer({
    identity,
    statusReader: async () => ({ scope: 'webpage', services: [] }),
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port;
}
test('the live command rejects individual field drift even when health and destinations stay unchanged', async (t) => {
  const file = join(await mkdtemp(join(tmpdir(), 'portal-proof-')), 'catalog.json');
  const snapshot = structuredClone(doc);
  await writeFile(file, JSON.stringify(snapshot));
  const base = await listen(t, { catalogFile: file });
  const check = () =>
    promisify(execFile)(process.execPath, [join(import.meta.dirname, 'catalog-sync.mjs'), '--live', base], {
      windowsHide: true,
      timeout: 12000,
    });
  const summary = (result) => JSON.parse(result.stdout.split('\n')[0]);
  const match = summary(await check());
  assert.ok(match.matches);
  assert.deepEqual(match.differences, []);
  snapshot.entries[0].summary = 'Test-only metadata divergence';
  await writeFile(file, JSON.stringify(snapshot));
  await assert.rejects(check(), (err) => {
    const result = summary(err);
    assert.ok(err.code === 1 && !result.matches && result.healthOk);
    assert.ok(!err.stdout.includes(snapshot.entries[0].summary));
    assert.deepEqual(result.differences, [{ id: snapshot.entries[0].legacy_id, fields: ['description'] }]);
    return true;
  });
});

test('a changed upstream cannot be published while the gateway still routes to the old one', async (t) => {
  const file = join(await mkdtemp(join(tmpdir(), 'portal-gateway-')), 'catalog.json');
  const snapshot = structuredClone(doc);
  const save = () => writeFile(file, JSON.stringify(snapshot));
  await save();
  const gateway = await configuredIngress(
    { PORTAL_GATEWAY_DOMAIN: 'qa.invalid' },
    {
      identity,
      host: '127.0.0.1',
      items: legacyCatalog(snapshot),
    }
  );
  const base = await listen(t, { catalogFile: file, gateway });
  const check = async (host, path) =>
    new Promise((resolve, reject) => {
      const req = request(base + path, { headers: { host: host + '.qa.invalid' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  const entry = snapshot.entries[0];
  const previous = structuredClone(entry);
  entry.summary += '。';
  await save();
  assert.equal(await check('portal', '/api/catalog'), 200);
  assert.equal(await check('orders-ops', '/ops/'), 404);
  entry.port = 42057;
  entry.base_url = 'http://localhost:' + entry.port;
  validateManifest(snapshot);
  await save();
  assert.equal(await check('portal', '/api/catalog'), 503);
  assert.equal(await check('orders-ops', '/ops/'), 503);
  assert.equal((await fetch(base + '/api/health')).status, 503);
  Object.assign(entry, previous);
  await save();
  assert.equal(await check('portal', '/api/catalog'), 200);
});
test('all public operations, roles, SSOT reload, stale data rejection and recovery', async (t) => {
  const file = join(await mkdtemp(join(tmpdir(), 'portal-catalog-')), 'catalog.json');
  const copy = structuredClone(doc);
  const save = () => writeFile(file, JSON.stringify(copy));
  await save();
  const base = await listen(t, { catalogFile: file });
  const response = await fetch(base + '/api/catalog');
  const rev = response.headers.get('x-portal-catalog');
  assert.ok(rev);
  const ordinary = await response.json();
  assert.equal(ordinary.entries.length, 12);
  assert.equal(
    ordinary.tiers.some((t) => t.id === 'engineering_ops'),
    false
  );
  assert.equal(JSON.stringify(ordinary).includes('pageMarker'), false);
  for (const path of Object.keys(validators)) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('x-request-id'));
    assert.equal(r.headers.get('x-portal-catalog'), rev);
    if (['/api/catalog', '/api/status'].includes(path))
      assert.equal(r.headers.get('x-portal-view'), ordinary.tiers.map((t) => t.id).join(','));
    assert.ok(validators[path](await r.json()), path);
    const h = await fetch(base + path, { method: 'HEAD' });
    assert.equal(h.status, 200);
    assert.equal(await h.text(), '');
    assert.equal((await fetch(base + path, { method: 'POST' })).status, 405);
  }
  for (const [roles, count] of [
    [['developer'], 13],
    [['admin'], 13],
    [['operator'], 12],
  ]) {
    const r = await fetch(base + '/api/catalog', { headers: { Authorization: 'Bearer ' + token(roles) } });
    assert.equal((await r.json()).entries.length, count);
  }
  assert.equal(
    (
      await fetch(base + '/api/catalog', { headers: { 'x-role': 'developer', 'x-user': 'admin' } }).then(
        (r) => r.json()
      )
    ).entries.length,
    12
  );
  assert.equal(
    (
      await fetch(base + '/api/catalog', {
        headers: { Authorization: 'Bearer ' + token(['developer'], 'other') },
      })
    ).status,
    401
  );
  copy.entries[0].summary = 'ISOLATED REVISION';
  await save();
  const changed = await fetch(base + '/api/services');
  assert.notEqual(changed.headers.get('x-portal-catalog'), rev);
  assert.equal((await changed.json()).services[0].description, copy.entries[0].summary);
  copy.entries[0].actions[0].route = '//foreign.invalid';
  await save();
  assert.equal((await fetch(base + '/api/health')).status, 503);
  await writeFile(file, JSON.stringify(doc));
  assert.equal((await fetch(base + '/api/catalog')).headers.get('x-portal-catalog'), rev);
});
test('published routes match deployed applications without leaking internal fields', () => {
  const entries = visibleCatalog(validateManifest(doc)).entries;
  let count = 0;
  const find = searchIndex(entries);
  for (const entry of entries) {
    const original = doc.entries.find((e) => e.id === entry.id);
    entry.actions.forEach((a, i) => {
      assert.ok(!Object.hasOwn(a, 'compatibility'));
      const candidate = original.actions[i];
      const fallback = candidate.compatibility;
      if (!fallback) return;
      count++;
      assert.ok([3130, 3090, 5173].includes(entry.port));
      assert.equal(a.route, fallback.route);
      assert.ok(a.label.includes(fallback.hint));
      for (const word of candidate.keywords) assert.ok(find(word).some((hit) => hit.action === a));
    });
  }
  assert.equal(count, 17);
  for (const route of ['/ops/', '/api/health', '//external', '/result-management.js', '/../']) {
    const invalid = structuredClone(doc);
    invalid.entries[0].actions[0].compatibility = { route, hint: '' };
    assert.throws(() => validateManifest(invalid), /action/);
  }
});
test('tier membership, boundaries, action search order and actual workspace deep links', () => {
  const upgraded = structuredClone(doc);
  for (const entry of upgraded.entries) for (const a of entry.actions) delete a.compatibility;
  const entries = visibleCatalog(validateManifest(upgraded), ['admin']).entries;
  assert.deepEqual(
    doc.tiers.map((t) => entries.filter((e) => e.tier === t.id).map((e) => e.legacy_id)),
    [
      ['mdm', 'organization-directory', 'authoring', 'pmo', 'orders', 'material-readiness', 'u8-query'],
      ['process-review', 'data-map', 'lineage-review'],
      ['reference-data', 'functions'],
      ['code-map'],
    ]
  );
  const find = searchIndex(entries);
  for (const e of entries) {
    for (const action of e.actions) {
      if (e.port === 3000)
        assert.ok(
          protocol.pages.some((p) => p.href === action.route),
          action.route
        );
      if (e.port === 3130) assert.ok(Object.values(directoryPaths).includes(action.route), action.route);
      const url = new URL(destination(e, action.route, new URL('http://10.0.0.2:8080')));
      assert.equal(url.hostname, '10.0.0.2');
      assert.equal(url.port, String(e.port));
      assert.equal(url.pathname + url.search + url.hash, action.route);
      for (const keyword of action.keywords) {
        const hits = find(keyword);
        assert.ok(
          hits.some((h) => h.entry === e && h.action === action && h.score === 100 && h.exact),
          keyword
        );
        assert.ok(hits.every((h, i) => !i || hits[i - 1].score >= h.score));
      }
    }
  }
  for (const [key, path] of Object.entries({
    存货: '/app/inventory',
    调岗: '/employees/transfer',
    在制品: '/work-in-progress',
    字段职责: '/matrix',
    版本领取: '/app/editions',
    周会: '/weekly-meeting',
    流程: '/workbench/',
    血缘: '/trace',
    供料补采: '/supply-trace',
  }))
    assert.equal(find(key)[0].action.route, path, key);
  for (const [key, view] of Object.entries({
    周会: 'weekly-issues',
    本周交付: 'thisweek',
    延期交付: 'overdue',
    任务清单: 'tasks',
    甘特图: 'gantt',
  }))
    assert.equal(workspaceView(new URL(find(key)[0].action.route, 'http://localhost')), view);
  for (const [key, view] of Object.entries({
    评审材料: 'materials',
    历史快照: 'history',
    评审待办: 'feedback',
    我的意见: 'opinions',
  }))
    assert.equal(initialSection(new URL(find(key)[0].action.route, 'http://localhost')), view);
  assert.ok(!find('血缘').some((h) => h.entry.port === 9992));
  assert.ok(!find('流程').some((h) => h.entry.port === 3000));
  assert.equal(find('删除批次').length, 0);
  assert.deepEqual(legacyCatalog(doc), JSON.parse(readLegacy));
});
const readLegacy = await readFile(new URL('../services.json', import.meta.url), 'utf8');
test('all public order and readiness links serve business documents without operations controls', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const orders = doc.entries.filter((e) => e.port === 9998);
  for (const path of new Set(orders.flatMap((e) => [e.path, ...e.actions.map((a) => a.route)]))) {
    const response = await fetch(f.base + path, { redirect: 'error' });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const page = await response.text();
    assert.doesNotMatch(
      page,
      /开始全量盘点|删除批次|回收主库空间|href=["']\/(ops\/|result-management)/,
      path
    );
    for (const e of orders) if (e.path === path) assert.ok(page.includes(e.pageMarker), path);
  }
  assert.deepEqual(f.calls, []);
});
test('gateway authenticates an operations user, re-signs for the real 9998 guard, rejects replays and wrong origins', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const domain = 'portal.invalid';
  const gateway = createIngress({
    identity,
    domain,
    key: f.signingKey,
    orders: 'isolated-fixture',
    host: '127.0.0.1',
    items: [{ access: 'host', id: 'orders', port: f.server.address().port }],
  });
  const server = await listen(t, { gateway });
  const ops = 'orders-ops.' + domain;
  const admin = token(['data_ops_admin'], 'infomat-ops-gateway');
  function invoke(path, { host = ops, actor = admin, origin = 'https://' + host, body, ticket } = {}) {
    return new Promise((resolve, reject) => {
      const headers = {
        host,
        origin,
        'x-infomat-identity': actor,
        'x-requested-with': 'order-reconciliation',
        'x-role': 'data_ops_admin',
        authorization: 'Bearer forged',
      };
      if (body)
        Object.assign(headers, { 'content-type': 'application/json', 'x-ops-ticket': ticket || 'missing' });
      const req = request(server + path, { headers, method: body ? 'POST' : 'GET' }, (res) => {
        const parts = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString() }));
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  assert.equal((await invoke('/ops/', { actor: '' })).status, 401);
  assert.equal((await invoke('/ops/', { actor: token(['viewer'], 'infomat-ops-gateway') })).status, 403);
  assert.equal((await invoke('/ops/', { host: 'orders.' + domain })).status, 403);
  assert.equal((await invoke('/ops/', { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await invoke('/ops/')).status, 200);
  assert.equal((await invoke('/ops/api/results')).status, 200);
  const grant = await invoke('/ops/api/ticket?action=inventory');
  assert.equal(grant.status, 200);
  const options = { ticket: JSON.parse(grant.body).ticket, body: commands.inventory };
  assert.equal(
    (await invoke('/ops/api/batches', { ...options, origin: 'https://other.invalid' })).status,
    403
  );
  const start = await invoke('/ops/api/batches', options);
  assert.ok([200, 202].includes(start.status), start.body);
  assert.equal((await invoke('/ops/api/batches', options)).status, 403);
  assert.deepEqual(f.calls, ['inventory']);
  const bad = token(['admin']);
  assert.throws(() =>
    verifyAssertion(bad, pair.publicKey, {
      issuer: identity.issuer,
      audience: 'infomat-portal',
      now: Math.floor(Date.now() / 1000) + 600,
    })
  );
});

test('field and material links preserve identity and choose the published action regardless of order', () => {
  const field = 'FIELD-' + 'e'.repeat(64);
  const pair = { material: '示例 / x+&1', pointer: '/data_objects/0/fields/2' };
  for (const origin of ['http://example.invalid:3090', 'https://process-review.qa.invalid']) {
    const direct = origin.startsWith('http:');
    const matrix = direct ? 'http://example.invalid:9992' : 'https://lineage-review.qa.invalid';
    const map = direct ? 'http://example.invalid:9997' : 'https://data-map.qa.invalid';
    const portal = direct ? 'http://example.invalid:8080' : 'https://portal.qa.invalid';
    const review = new URL(responsibilityLink(pair, origin));
    assert.equal(review.origin + review.pathname, matrix + '/matrix');
    assert.deepEqual(Object.fromEntries(review.searchParams), pair);
    const options = { responsibilityOnly: true, dataMapPort: 9997 };
    assert.equal(responsibilityLink({ field }, origin), matrix + '/matrix?field=' + field);
    assert.equal(mapLink(options, '/', null, matrix), map + '/');
    for (const path of ['/architecture', '/trace']) {
      assert.equal(mapLink(options, path, field, matrix), map + path + '?field=' + field);
      assert.equal(mapLink({}, path, field, matrix), matrix + path + '?field=' + field);
    }
    for (const source of [matrix, map]) {
      const back = new URL(snapshotLink({ id: field, system: '勤哲', table: 't', name: 'a+b' }, source));
      assert.equal(back.origin, portal);
      assert.equal(back.searchParams.get('fieldId'), field);
    }
  }
  assert.equal(
    mapLink({ responsibilityOnly: true, dataMapPort: 19997 }, '/trace', null, 'http://[::1]:19992'),
    'http://[::1]:19997/trace'
  );
  const entries = visibleCatalog(validateManifest(doc)).entries;
  for (const [id, route] of [
    ['data-map', '/trace'],
    ['field-responsibility-review', '/matrix'],
  ]) {
    const entry = entries.find((e) => e.id === id);
    entry.actions.reverse();
    assert.equal(fieldAction(entry)?.route, route);
    entry.actions = entry.actions.filter((a) => a.route !== route);
    assert.equal(fieldAction(entry), undefined);
  }
});
test('fixed gateway routes keep review CSRF and host-only sessions, reject untrusted hosts and filter visibility', async (t) => {
  const domain = 'portal.invalid';
  let seen;
  const app = createServer((req, res) => {
    seen = req.headers;
    res.setHeader('X-Infomat-Schema-Digest', 'a'.repeat(64));
    res.setHeader('set-cookie', 'review=fixture; Domain=portal.invalid; HttpOnly; SameSite=Strict');
    res.end('ok');
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    app.close();
    app.closeAllConnections();
  });
  const items = legacyCatalog(doc);
  const gateway = createIngress({
    domain,
    identity,
    host: '127.0.0.1',
    items: [
      ...items,
      { id: 'example', port: app.address().port, access: 'host' },
      { id: 'authoring', port: app.address().port, access: 'host' },
    ],
  });
  const base = await listen(t, { gateway });
  const invoke = (name, path, options = {}) =>
    new Promise((resolve, reject) => {
      const host = name + '.' + domain;
      const req = request(
        base + path,
        { method: options.method || 'GET', headers: { host, ...options.headers } },
        (res) => {
          let body = '';
          res.on('data', (b) => (body += b));
          res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body }));
        }
      );
      req.on('error', reject);
      req.end();
    });
  const menu = await invoke('portal', '/api/catalog');
  assert.equal(menu.code, 200);
  const ordinary = JSON.parse(menu.body);
  assert.equal(ordinary.entries.length, 12);
  for (const item of ordinary.entries)
    if (item.access === 'host') {
      const id = item.legacy_id === 'material-readiness' ? 'orders' : item.legacy_id;
      assert.equal(item.base_url, 'https://' + id + '.' + domain);
      assert.equal(
        new URL(destination(item, item.path, new URL('https://portal.' + domain))).origin,
        item.base_url
      );
    }
  assert.equal((await invoke('code-map', '/')).code, 401);
  assert.equal(
    (await invoke('code-map', '/', { headers: { 'x-infomat-identity': token(['operator']) } })).code,
    403
  );
  assert.equal((await invoke('unregistered', '/api/health')).code, 404);
  const result = await invoke('example', '/review', {
    method: 'POST',
    headers: {
      origin: 'https://example.' + domain,
      'x-review-csrf': 'fixture',
      'x-role': 'admin',
      authorization: 'Bearer invalid',
      cookie: 'review=fixture',
    },
  });
  assert.equal(result.code, 200);
  assert.equal(seen.origin, 'http://127.0.0.1:' + app.address().port);
  assert.equal(seen['x-review-csrf'], 'fixture');
  assert.equal(seen.cookie, 'review=fixture');
  assert.equal(seen['x-role'], undefined);
  assert.equal(seen.authorization, undefined);
  assert.equal(result.headers['x-infomat-schema-digest'], undefined);
  const editor = await invoke('authoring', '/workbench/');
  assert.equal(editor.headers['x-infomat-schema-digest'], 'a'.repeat(64));
  assert.equal(result.headers['set-cookie'][0], 'review=fixture; HttpOnly; SameSite=Strict; Secure');
});
test('a malformed probe response is never served as a successful status', async (t) => {
  const base = await listen(t, {
    statusReader: async () => ({ scope: 'webpage', services: [{ id: 'mdm', state: 'unmapped' }] }),
  });
  assert.equal((await fetch(base + '/api/status')).status, 503);
});

test('private map rejects missing configuration, failed sockets and remapped anonymous access', async (t) => {
  const baseConfig = { PORTAL_CODE_MAP_SOCKET: '/run/infomat/map.sock' };
  const options = { identity, host: '127.0.0.1', items: [{ id: 'code-map', access: 'host', port: 8080 }] };
  await assert.rejects(configuredIngress(baseConfig, options), /requires the gateway/);
  await assert.rejects(
    configuredIngress({ PORTAL_GATEWAY_DOMAIN: 'test.invalid', PORTAL_CODE_MAP_SOCKET: '/invalid' }, options),
    /Invalid code map socket/
  );
  const fallback = createServer((req, res) => res.end('unexpected fallback'));
  fallback.listen(0, '127.0.0.1');
  await once(fallback, 'listening');
  t.after(() => fallback.close());
  const isolatedDoc = structuredClone(doc);
  const map = isolatedDoc.entries.find((e) => e.legacy_id === 'code-map');
  map.port = fallback.address().port;
  map.base_url = 'http://localhost:' + map.port;
  options.items = legacyCatalog(isolatedDoc);
  const catalogFile = join(await mkdtemp(join(tmpdir(), 'private-map-')), 'catalog.json');
  await writeFile(catalogFile, JSON.stringify(isolatedDoc), { flag: 'wx' });
  const gateway = await configuredIngress({ ...baseConfig, PORTAL_GATEWAY_DOMAIN: 'test.invalid' }, options);
  const base = await listen(t, { gateway, catalogFile });
  const get = (roles) =>
    new Promise((resolve, reject) => {
      const headers = { host: 'code-map.test.invalid' };
      if (roles) headers['x-infomat-identity'] = token(roles);
      const req = request(base + '/', { headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  assert.equal(await get(), 401);
  assert.equal(await get(['employee']), 403);
  assert.equal(await get(['developer']), 502);
});
