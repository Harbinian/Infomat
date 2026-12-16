import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { mkdtemp, writeFile, readFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createPortalServer, services } from '../server.mjs';
import { transportFor } from '../private-transport.mjs';

test('The Docker transport uses only fixed private destinations and remaps internal web ports', () => {
  assert.deepEqual(transportFor('host.docker.internal', 9992, 'apps'), {
    hostname: 'infomat-field-responsibility-review-1',
    port: 3093,
  });
  assert.deepEqual(transportFor('host.docker.internal', 9999, 'apps'), {
    hostname: 'infomat-department-functions-9999',
    port: 8080,
  });
  assert.equal(transportFor('host.docker.internal', 3130, 'apps').hostname, 'host.docker.internal');
  assert.equal(transportFor('host.docker.internal', 3130, 'all').hostname, 'infomat-mdm-3000');
  assert.throws(() => transportFor('host.docker.internal', 18080, 'apps'));
  assert.throws(() => transportFor('host.docker.internal', 3000, 'all'));
});

test('A LAN login protects every app on the server, including direct assets, downloads and writes', async (t) => {
  const ip = '192.168.222.222';
  let valid = true;
  const person = { name: 'Fixture', subject: 'person:1:1:1' };
  const calls = [];
  const listen = async (s) => {
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    t.after(() => {
      s.close();
      s.closeAllConnections();
    });
    return s.address().port;
  };
  const requests = [];
  const portMap = new Map();
  for (const item of services.filter((e) => e.access === 'host' && e.port !== 18080)) {
    if (portMap.has(item.port)) continue;
    const port = await listen(
      http.createServer((req, res) => {
        calls.push([item.id, req.url, req.method]);
        if (req.headers.cookie || req.headers.authorization || req.headers['x-infomat-directory-session'])
          requests.push(item.id);
        if (req.url === '/go') {
          res.writeHead(303, { Location: '/next?test=1' }).end();
          return;
        }
        if (req.url === '/api/export') {
          res
            .writeHead(200, {
              'content-type': 'text/plain',
              'content-disposition': 'attachment; filename=fixture',
            })
            .end('"/api/export"');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<main>fixture</main>');
      })
    );
    portMap.set(item.port, port);
  }
  const items = services.map((item) => ({ ...item, port: portMap.get(item.port) ?? item.port }));
  const doc = JSON.parse(await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8'));
  for (const e of doc.entries)
    if (portMap.has(e.port)) {
      e.port = portMap.get(e.port);
      e.base_url = 'http://localhost:' + e.port;
    }
  const dir = await mkdtemp(join(tmpdir(), 'portal-private-'));
  const catalogFile = join(dir, 'fixture.json');
  await writeFile(catalogFile, JSON.stringify(doc));
  t.after(async () => {
    await unlink(catalogFile);
    await rmdir(dir);
  });
  const port = await listen(
    createPortalServer({
      catalogFile,
      lanHosts: [ip],
      isolatedRoutes: { items, directoryPort: portMap.get(3130) },
      accounts: {
        async login() {
          return { ...person, cookie: randomUUID() };
        },
        async current() {
          return valid ? person : null;
        },
        async logout() {},
      },
    })
  );
  const origin = 'http://' + ip + ':' + port;
  let cookie;
  const call = async (path, payload, headers = {}) => {
    const response = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/workspace' + path,
          method: payload ? 'POST' : 'GET',
          headers: {
            host: ip + ':' + port,
            ...(cookie ? { cookie } : {}),
            ...(payload ? { origin, 'content-type': 'application/json' } : {}),
            ...headers,
          },
        },
        resolve
      );
      req.on('error', reject);
      req.end(payload ? JSON.stringify(payload) : undefined);
    });
    let text = '';
    response.setEncoding('utf8');
    for await (const c of response) text += c;
    return { status: response.statusCode, headers: response.headers, text };
  };
  const signIn = async () => {
    const r = await call('/api/session/login', { loginName: 'fixture', password: randomUUID() });
    assert.equal(r.status, 200);
    cookie = r.headers['set-cookie'][0].split(';')[0];
  };
  const paths = [
    'authoring',
    'u8-query',
    'process-review',
    'pmo',
    'lineage-review',
    'data-map',
    'orders',
    'functions',
  ].map((id) => '/apps/' + id);
  async function blocked() {
    for (const path of paths) {
      assert.equal((await call(path + '/api/export')).status, 401);
      assert.equal((await call(path + '/app.js')).status, 401);
      assert.equal((await call(path + '/api/data', {})).status, 401);
      assert.equal((await call(path + '/', null, { accept: 'text/html' })).headers.location, '/workspace/');
    }
  }
  await blocked();
  assert.equal(calls.length, 0);
  await signIn();
  for (const path of paths)
    assert.equal((await call(path + '/', null, { authorization: 'Bearer fixture' })).status, 200);
  assert.equal(calls.length, 8);
  assert.deepEqual(requests, []);
  assert.equal(
    (await call('/apps/process-review/go')).headers.location,
    origin + '/workspace/apps/process-review/next?test=1'
  );
  assert.equal((await call('/apps/orders/api/export')).text, '"/api/export"');
  assert.equal((await call('/apps/orders/ops/')).status, 403);
  assert.equal((await call('/apps/pmo/api/data', {}, { origin: 'http://other.invalid' })).status, 403);
  for (const path of ['/apps/unknown/', '/apps/mdm/', '/apps/code-map/'])
    assert.equal((await call(path)).status, 404);
  const count = calls.length;
  assert.equal((await call('/api/session/logout', {})).status, 204);
  await blocked();
  await signIn();
  valid = false;
  await blocked();
  assert.equal(calls.length, count);
});
