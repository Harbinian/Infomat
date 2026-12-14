// Local proof using the two synthetic departments. No credentials are written or returned.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { basename } from 'node:path';
import { createGateway, createJournal, verifyJournal } from './gateway.mjs';
import { connectProducts } from './consumer.mjs';
import { digest, HubError } from './catalog.mjs';
import assert from 'node:assert/strict';

export async function exercise(release, directory) {
  const { revision, ...record } = release;
  if (digest(JSON.stringify(record)) !== revision) throw new HubError('无法复核演练批次。');
  const journal = createJournal(directory);
  const sessions = new Map();
  function session(app, department, role) {
    const value = 'Bearer ' + randomBytes(32).toString('hex');
    sessions.set(value, { app, subject: 'demo-' + department, department, role });
    return { authorization: () => value };
  }
  const list = session('directory', 'A', 'reader');
  const report = session('scoreboard', 'B', 'analyst');
  const id = 'inventory-directory';
  const columns = ['masterId', 'itemName', 'className'];
  const policies = {
    reader: { apps: ['directory'], views: { [id]: columns } },
    analyst: {
      apps: ['scoreboard'],
      views: { [id]: columns, 'inventory-summary': ['className', 'itemCount'] },
      clear: [id + '.itemName'],
    },
  };
  const server = createGateway({
    release: { ...release, mode: 'synthetic' },
    policies,
    authenticate: (key) => sessions.get(key),
    audit: journal.audit,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const [a, b] = await Promise.all([connectProducts(origin, list), connectProducts(origin, report)]);
    const concurrency = 10,
      requests = 120,
      latencies = [];
    for (let i = 0; i < requests; i += concurrency) {
      await Promise.all(
        Array.from({ length: concurrency }, async (_, j) => {
          const start = performance.now();
          const page = await (j % 2 ? b : a).read(id, columns);
          latencies.push(performance.now() - start);
          assert.equal(page.revision, revision);
          assert.equal(page.total, 1);
          assert.equal(page.rows[0].masterId, j % 2 ? 'DEMO-M02' : 'DEMO-M01');
          assert.equal(page.rows[0].itemName === '***', j % 2 === 0);
        })
      );
    }
    assert.equal((await b.read('inventory-summary', ['itemCount'])).rows[0].itemCount, 1);
    const query = origin + '/api/v1/query?id=' + id + '&revision=' + revision + '&columns=';
    const headers = { authorization: list.authorization() };
    assert.equal((await fetch(query + 'itemCode', { headers })).status, 403);
    assert.equal((await fetch(query + 'masterId&department=B', { headers })).status, 400);
    sessions.delete(list.authorization());
    assert.equal((await fetch(query + 'masterId', { headers })).status, 401);
    latencies.sort((a, b) => a - b);
    const log = verifyJournal(journal.file, journal.head());
    assert.equal(log.length, requests + 6);
    const apps = ['directory', 'scoreboard'].map((app) => {
      const entries = log.filter((r) => r.app === app && r.status === 200);
      return {
        app,
        calls: entries.length,
        rows: entries.reduce((a, r) => a + r.rows, 0),
        bytes: entries.reduce((a, r) => a + r.bytes, 0),
      };
    });
    const success = log.filter((r) => r.status === 200).length;
    return {
      version: release.version,
      revision,
      mode: 'synthetic',
      sharedView: id,
      concurrency,
      requests,
      p95Ms: Number(latencies[Math.ceil(requests * 0.95) - 1].toFixed(2)),
      success,
      denied: log.length - success,
      cacheHits: log.filter((r) => r.cacheHit).length,
      apps,
      journal: basename(journal.file),
      head: journal.head(),
    };
  } finally {
    sessions.clear();
    server.close();
    server.closeAllConnections();
  }
}
