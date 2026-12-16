// Supplied on standard input by verify-gateway.mjs, within the disposable portal only.
import assert from 'node:assert/strict';
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { issueAssertion } from './shared-kernel.mjs';
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(process.env.PORTAL_GATEWAY_DOMAIN, 'qa.invalid');
const phase = process.argv[2];
assert.ok(['missing', 'ready'].includes(phase));
const sign = readFileSync('/tmp/identity.sign');
const actor = (roles, aud = 'infomat-ops-gateway') =>
  issueAssertion({ sub: 'qa', aud, iss: 'portal-fixture', roles }, sign);
const manager = () => actor(['data_ops_admin']);
const regular = 'orders.qa.invalid',
  ops = 'orders-ops.qa.invalid',
  home = 'portal.qa.invalid';
const call = (host, path, { identity, body, ticket, origin = 'https://' + host, port = 8080 } = {}) =>
  new Promise((resolve, reject) => {
    const headers = { host, origin, 'x-requested-with': 'order-reconciliation' };
    if (identity) headers['x-infomat-identity'] = identity;
    if (ticket) headers['x-ops-ticket'] = ticket;
    if (body) headers['content-type'] = 'application/json';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        headers,
        method: body ? 'POST' : 'GET',
        signal: AbortSignal.timeout(20000),
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            text,
            json: () => JSON.parse(text),
            revision: res.headers['x-portal-catalog'],
          })
        );
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
const rejections = [];
const expect = async (host, path, status, opts) => {
  const response = await call(host, path, opts);
  assert.equal(response.status, status, host + path + ' got ' + response.status + ' expected ' + status);
  if (status >= 400) rejections.push({ host, path, method: opts?.body ? 'POST' : 'GET', status });
  return response;
};
for (let i = 0; i < 100; i++) {
  const h = await call(regular, '/api/health').catch(() => null);
  if (h?.status === 200) break;
  await delay(100);
}
const info = (await expect(regular, '/api/health', 200)).json();
assert.equal(info.service, 'order-reconciliation');
assert.equal(info.latestSuccessfulBatch, null);
assert.equal(info.activeBatch, null);
const write = { action: 'compact', confirmation: '回收空间' };
const result = '/ops/api/results';
const issue = async () =>
  (await expect(ops, '/ops/api/ticket?action=compact', 200, { identity: manager() })).json().ticket;
const attempt = (ticket, extra = {}) => ({ body: write, identity: manager(), ticket, ...extra });
if (phase === 'missing') {
  const denied = await expect(ops, result, 412, attempt(await issue()));
  assert.equal(denied.json().ok, false);
  console.log(JSON.stringify({ rejected: denied.status }));
} else {
  const live = await expect(home, '/api/catalog', 200);
  const entries = live.json().entries;
  assert.equal(entries.length, 11);
  assert.ok(entries.every((e) => e.port !== 18080));
  const dev = (
    await expect(home, '/api/catalog', 200, { identity: actor(['developer'], 'infomat-portal') })
  ).json();
  assert.equal(dev.entries.length, 12);
  const v1 = (await expect(home, '/api/services', 200)).json();
  assert.equal(v1.services.length, 12);
  assert.ok(v1.services.every((e) => e.port !== 3000));
  await expect('mdm.qa.invalid', '/', 404);
  const orders = entries.filter((e) => e.port === 9998);
  assert.equal(orders.length, 2);
  assert.ok(orders.every((e) => e.base_url === 'https://' + regular));
  const routes = [...new Set(orders.flatMap((e) => [e.path, ...e.actions.map((a) => a.route)]))];
  for (const path of routes) {
    const content = (await expect(regular, path, 200)).text;
    assert.match(content, /<html\b/i);
    assert.doesNotMatch(content, /开始全量盘点|删除批次|回收主库空间|href=["']\/(ops\/|result-management)/);
  }
  const allStatus = (await expect(home, '/api/status', 200)).json().services;
  const snapshotStatus = allStatus.find((s) => s.id === 'reference-data');
  const snapshot = await expect(home, '/reference-data/', 200);
  assert.equal(entries.find((e) => e.legacy_id === 'reference-data')?.base_url, 'https://' + home);
  assert.match(snapshot.text, /字段有值分析/);
  assert.equal(
    snapshotStatus?.state,
    'reachable',
    'Expected reachable embedded snapshot, status ' + snapshotStatus?.httpStatus
  );
  const status = allStatus.filter((s) => orders.some((e) => s.id === e.legacy_id));
  assert.equal(status.length, 2);
  assert.ok(status.every((s) => s.state === 'reachable'));
  await expect(ops, '/ops/', 401);
  await expect(ops, '/ops/', 403, { identity: actor(['viewer']) });
  await expect(ops, '/ops/', 401, { identity: actor(['data_ops_admin'], 'infomat-portal') });
  await expect(regular, '/ops/', 403, { identity: manager() });
  await expect(regular, '/api/batches', 403, { body: write });
  await expect(regular, '/api/result-maintenance', 403, { body: write });
  await expect('127.0.0.1:9998', '/api/result-maintenance', 403, { port: 9998, body: write });
  await expect('127.0.0.1:9998', '/api/batches', 403, { port: 9998, body: write });
  await expect('127.0.0.1:9998', '/ops/', 403, { port: 9998 });
  const page = (await expect(ops, '/ops/', 200, { identity: manager() })).text;
  const assets = [...page.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(assets.includes('/result-management.js'));
  for (const path of [...assets, '/ops-contract.js', result])
    await expect(ops, path, 200, { identity: manager() });
  await expect(ops, result, 403, attempt(undefined));
  const ticket = await issue();
  await expect(ops, result, 403, attempt(ticket, { origin: 'https://' + regular }));
  const record = (await expect(ops, result, 202, attempt(ticket))).json().operation;
  assert.ok(record.recoveryId);
  await expect(ops, result, 403, attempt(ticket));
  let final;
  for (let i = 0; i < 50; i++) {
    final = (await expect(ops, result, 200, { identity: manager() })).json().operation;
    if (final?.status !== 'running') break;
    await delay(100);
  }
  assert.equal(final.status, 'succeeded');
  console.log(
    JSON.stringify({
      revision: live.revision,
      ordinary: entries.length,
      developer: dev.entries.length,
      legacy: v1.services.length,
      routes,
      snapshotStatus,
      status,
      assets,
      denials: rejections.length,
      rejections,
      compact: final.status,
      recoveryId: record.recoveryId,
    })
  );
}
