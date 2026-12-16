// Synthetic identities and ephemeral loopback listeners only. No browser, database or live service.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { createIngress } from '../ingress.mjs';
import { createPortalServer } from '../server.mjs';
import { httpError } from '../shared-kernel.mjs';

const json = 'application/json';
const loginPath = '/api/session/login';
const logoutPath = '/api/session/logout';
const domain = 'qa.invalid';
const review = 'https://process-review.' + domain;
const directory = 'https://organization-directory.' + domain;
const pmo = 'https://pmo.' + domain;
const engineering = 'https://code-map.' + domain;
const continuation = (target) => '/_portal/continue?target=' + encodeURIComponent(target);

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}

async function fixture(t, { apps = false } = {}) {
  const password = randomUUID();
  const active = new Map();
  const state = { calls: 0, seen: [], enabled: true, time: Date.now(), active };
  t.mock.method(Date, 'now', () => state.time);
  const accounts = {
    async login(input) {
      state.calls++;
      if (state.loginError) throw state.loginError;
      const { loginName } = input;
      if (input.password !== password || Object.keys(input).length !== 2)
        throw httpError(401, 'INVALID_CREDENTIALS');
      const cookie = 'infomat.mdm.sid=' + randomUUID();
      const profile = { subject: 'person:' + loginName + ':1:1', name: '<' + loginName + '>&' };
      active.set(cookie, profile);
      return { cookie, ...profile };
    },
    async current(cookie) {
      if (state.down) throw new Error('synthetic account timeout');
      return active.get(cookie) ?? null;
    },
    async logout(cookie) {
      active.delete(cookie);
    },
  };
  let gateway;
  if (apps) {
    const items = [];
    for (const id of ['organization-directory', 'process-review', 'pmo', 'code-map']) {
      const app = http.createServer((req, res) => {
        state.seen.push({ id, path: req.url, headers: req.headers });
        if (id === 'organization-directory' && state.enabled) {
          res.setHeader('x-infomat-directory-session', 'portal');
          if (req.url === '/denied') res.statusCode = 403;
        }
        if (id === 'process-review' && req.url === '/choose') {
          res.setHeader('set-cookie', ['review_session=synthetic; Path=/', 'unexpected=ignored']);
        }
        res.end('synthetic');
      });
      items.push({ id, access: 'host', port: await listen(t, app) });
    }
    gateway = createIngress({
      domain,
      host: '127.0.0.1',
      identity: { key: generateKeyPairSync('ed25519').publicKey, issuer: 'fixture' },
      items,
      directoryPort: items[0].port,
    });
  }
  const port = await listen(
    t,
    createPortalServer({
      accounts,
      gateway,
      statusReader: async () => ({ scope: 'webpage', services: [] }),
    })
  );
  const portal = gateway?.portalOrigin ?? 'http://portal.localhost:' + port;
  async function call(path, { site = portal, cookie, headers = {}, method = 'GET', body } = {}) {
    const response = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          method,
          path,
          headers: { host: new URL(site).host, ...(cookie ? { cookie } : {}), ...headers },
          signal: AbortSignal.timeout(5000),
        },
        resolve
      );
      req.on('error', reject);
      req.end(body);
    });
    response.setEncoding('utf8');
    let text = '';
    for await (const chunk of response) text += chunk;
    return {
      status: response.statusCode,
      headers: response.headers,
      cookie: response.headers['set-cookie']?.[0]?.split(';')[0],
      text,
    };
  }
  const post = (path, body, cookie, source = portal, type = json, site = portal) =>
    call(path, { method: 'POST', site, cookie, headers: { origin: source, 'content-type': type }, body });
  async function login(loginName = '101', previous) {
    const result = await post(loginPath, JSON.stringify({ loginName, password, roles: ['admin'] }), previous);
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text), { name: '<' + loginName + '>&' });
    const [cookie] = result.headers['set-cookie'];
    assert.match(cookie, apps ? /^__Host-infomat\.portal=/ : /^infomat\.portal=/);
    assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Lax/);
    assert.equal(cookie.includes('; Secure'), apps);
    assert.doesNotMatch(cookie, /domain=|mdm/i);
    return result.cookie;
  }
  async function grant(cookie, target = review + '/') {
    const result = await call(continuation(target), { cookie });
    assert.equal(result.status, 200);
    assert.ok(result.headers['content-security-policy'].includes('form-action ' + new URL(target).origin));
    assert.ok(!result.text.includes(cookie));
    const code = result.text.match(/name="code" value="([\w-]+)"/)?.[1];
    assert.ok(code);
    return 'code=' + code;
  }
  const accept = (body, site = review, source = portal) =>
    post('/_portal/accept', body, undefined, source, 'application/x-www-form-urlencoded', site);
  async function enter(cookie, target) {
    const result = await accept(await grant(cookie, target), new URL(target).origin);
    assert.equal(result.status, 303);
    assert.equal(result.headers.location, target);
    assert.ok(result.cookie && result.cookie !== cookie);
    return result.cookie;
  }
  return Object.assign(state, { call, post, login, grant, accept, enter, portal, port });
}

test('Anonymous desktop navigation shows only login and guards directory, changes and snapshot resources', async (t) => {
  const f = await fixture(t);
  const bare = 'http://127.0.0.1:' + f.port;
  const initial = await f.call('/?entry=work', { site: bare });
  assert.equal(initial.status, 303);
  assert.equal(initial.headers.location, f.portal + '/?entry=work');
  assert.equal((await f.call('/api/health', { site: bare })).status, 200);
  const alias = 'http://localhost:' + f.port;
  assert.equal((await f.call('/api/health', { site: alias })).status, 200);
  assert.equal(
    (await f.call('/api/health', { site: 'http://unregistered.localhost:' + f.port })).status,
    404
  );
  assert.equal((await f.call('/api/services', { site: alias })).status, 303);
  for (const path of ['/', '/changes/', '/reference-data/']) {
    const page = await f.call(path);
    assert.equal(page.status, 200);
    assert.match(page.text, /id="login"/);
    assert.doesNotMatch(page.text, /id="navigation"/);
    assert.equal(page.headers['cache-control'], 'no-store');
  }
  for (const path of [
    '/api/catalog',
    '/api/services',
    '/api/status',
    '/api/session',
    '/api/changes/test',
    '/reference-data/snapshot.json',
    '/app.js',
  ]) {
    const result = await f.call(path, { cookie: 'infomat.mdm.sid=synthetic' });
    assert.equal(result.status, 401);
    assert.deepEqual(JSON.parse(result.text), { error: 'LOGIN_REQUIRED' });
  }
  assert.equal((await f.call('/api/catalog', { method: 'HEAD' })).status, 401);
  assert.equal((await f.call('/', { site: 'http://mdm.localhost:' + f.port })).status, 404);
  assert.equal((await f.call('//unregistered.invalid')).status, 400);
  assert.equal(f.calls, 0);
});

test('Origins, content type, input shape and throttling are enforced before login', async (t) => {
  const f = await fixture(t);
  const body = JSON.stringify({ loginName: 'a', password: randomUUID() });
  assert.equal((await f.call(loginPath)).status, 405);
  assert.equal(
    (await f.call(loginPath, { method: 'POST', body, headers: { 'content-type': json } })).status,
    403
  );
  assert.equal((await f.post(loginPath, body, undefined, 'https://outside.invalid')).status, 403);
  assert.equal((await f.post(loginPath, body, undefined, f.portal, 'text/plain')).status, 415);
  assert.equal((await f.post(loginPath, 'x'.repeat(4097))).status, 413);
  for (const bad of [
    '{',
    '{}',
    'null',
    JSON.stringify({ loginName: 123, password: randomUUID() }),
    JSON.stringify({ loginName: ' ', password: randomUUID() }),
    JSON.stringify({ loginName: 'a'.repeat(129), password: randomUUID() }),
    JSON.stringify({ loginName: 'a', password: '' }),
    JSON.stringify({ loginName: 'a', password: {} }),
    JSON.stringify({ loginName: 'a', password: 'x'.repeat(257) }),
  ]) {
    const result = await f.post(loginPath, bad);
    assert.equal(result.status, 400);
    assert.deepEqual(JSON.parse(result.text), { error: 'INVALID_LOGIN_FORMAT' });
    assert.equal(result.cookie, undefined);
  }
  assert.equal(f.calls, 0);
  for (let i = 0; i < 8; i++) {
    const result = await f.post(loginPath, body);
    assert.equal(result.status, 401);
    assert.deepEqual(JSON.parse(result.text), { error: 'INVALID_CREDENTIALS' });
    assert.equal(result.cookie, undefined);
  }
  assert.equal((await f.post(loginPath, body.replace('"a"', '" A "'))).status, 429);
  assert.equal(f.calls, 8);
  f.time += 60001;
  assert.equal((await f.post(loginPath, body)).status, 401);
});

test('Password changes, login rejection and account timeouts fail closed without diagnostics', async (t) => {
  const f = await fixture(t);
  for (const [status, code] of [
    [400, 'INVALID_LOGIN_FORMAT'],
    [401, 'INVALID_CREDENTIALS'],
    [403, 'PASSWORD_CHANGE_REQUIRED'],
    [429, 'LOGIN_RATE_LIMITED'],
    [503, 'ACCOUNT_UNAVAILABLE'],
  ]) {
    f.loginError = status === 503 ? new Error('synthetic account timeout') : httpError(status, code);
    const result = await f.post(loginPath, JSON.stringify({ loginName: 'a', password: randomUUID() }));
    assert.equal(result.status, status);
    assert.deepEqual(JSON.parse(result.text), { error: code });
    assert.equal(result.cookie, undefined);
  }
  f.loginError = null;
  const cookie = await f.login();
  f.down = true;
  const unavailable = await f.call('/api/catalog', { cookie });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(JSON.parse(unavailable.text), { error: 'ACCOUNT_UNAVAILABLE' });
  f.down = false;
  assert.equal((await f.call('/api/catalog', { cookie })).status, 200);
});

test('Signed-in users see a filtered local catalog, escaped names and private snapshot pages', async (t) => {
  // The deployment snapshot is private and absent from clean checkouts.
  const snapshot = new URL('../public/reference-data/snapshot.json', import.meta.url);
  const read = fs.readFile;
  const mock = t.mock.method(fs, 'readFile', async (url, ...options) =>
    url.href === snapshot.href ? Buffer.from('{"datasets":[]}') : read(url, ...options)
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const f = await fixture(t);
  const cookie = await f.login();
  const page = await f.call('/', { cookie });
  assert.match(page.text, /&lt;101&gt;&amp;/);
  assert.match(page.text, /id="logout"/);
  const menu = await f.call('/api/catalog', { cookie });
  assert.equal(menu.status, 200);
  const { entries } = JSON.parse(menu.text);
  assert.equal(entries.length, 11);
  assert.ok(entries.every((entry) => ![3000, 18080].includes(entry.port)));
  assert.ok(entries.every((entry) => new URL(entry.base_url).host.endsWith('.localhost:' + f.port)));
  const { services } = JSON.parse((await f.call('/api/services', { cookie })).text);
  assert.ok(!services.some((item) => item.id === 'mdm' || item.port === 3000));
  const snapshotResponse = await f.call('/reference-data/snapshot.json', { cookie });
  assert.equal(snapshotResponse.status, 200);
  assert.deepEqual(JSON.parse(snapshotResponse.text), { datasets: [] });
  for (const path of ['/reference-data/', '/reference-data/snapshot.json', '/api/status']) {
    const resource = await f.call(path, { method: 'HEAD', cookie });
    assert.equal(resource.status, 200);
    assert.equal(resource.headers['cache-control'], 'no-store');
  }
  assert.equal((await f.call('/api/session', { cookie: cookie + '; ' + cookie })).status, 401);
  assert.equal((await f.post(logoutPath, '{}', cookie, 'https://outside.invalid')).status, 403);
  assert.equal(f.active.size, 1);
  const replacement = await f.login('102', cookie);
  assert.equal(f.active.size, 1);
  assert.equal((await f.call('/api/session', { cookie })).status, 401);
  const logout = await f.post(logoutPath, '{}', replacement);
  assert.equal(logout.status, 204);
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal(f.active.size, 0);
  assert.equal((await f.call('/api/catalog', { cookie: replacement })).status, 401);
});

test('Revocation, identity changes and eight-hour expiry invalidate the portal session', async (t) => {
  const f = await fixture(t);
  for (const invalidate of [
    () => f.active.clear(),
    () => {
      [...f.active.values()][0].subject += ':2';
    },
    () => {
      f.time += 8 * 3600000;
    },
  ]) {
    const cookie = await f.login();
    invalidate();
    assert.equal((await f.call('/api/session', { cookie })).status, 401);
    assert.equal(f.active.size, 0);
    assert.equal((await f.call('/reference-data/snapshot.json', { cookie })).status, 401);
  }
});

test('Transfers reject invalid targets, require the portal origin and bind one code to one application', async (t) => {
  const f = await fixture(t, { apps: true });
  const target = review + '/review-home?tab=test';
  const redirect = await f.call('/review-home?tab=test', {
    site: review,
    headers: { 'sec-fetch-dest': 'document' },
  });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.location, f.portal + continuation(target));
  assert.equal((await f.call('/api/session', { site: review })).status, 401);
  const cookie = await f.login();
  for (const bad of [
    f.portal,
    'https://mdm.' + domain,
    'https://outside.invalid',
    '//outside.invalid',
    'https://test@pmo.' + domain,
    'blob:' + pmo + '/test',
    pmo + '/_portal/accept',
  ]) {
    assert.equal((await f.call(continuation(bad), { cookie })).status, 400);
  }
  const code = await f.grant(cookie, target);
  assert.equal((await f.accept(code, review, pmo)).status, 403);
  const accepted = await f.accept(code);
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.location, target);
  assert.equal((await f.accept(code)).status, 401);
  assert.equal((await f.accept(await f.grant(cookie), pmo)).status, 401);
  const stale = await f.grant(cookie);
  f.time += 30001;
  assert.equal((await f.accept(stale)).status, 401);
  assert.equal((await f.call('/', { site: review, cookie })).status, 401);
  assert.equal((await f.call('/', { site: pmo, cookie: accepted.cookie })).status, 401);
  assert.equal((await f.call('/api/session', { cookie: accepted.cookie })).status, 401);
  assert.equal(f.seen.length, 0);
});

test('Application handles are isolated, rehearsal cookies stay server-side and logout revokes every grant', async (t) => {
  const f = await fixture(t, { apps: true });
  const cookie = await f.login();
  const reviewCookie = await f.enter(cookie, review + '/');
  const boardCookie = await f.enter(cookie, pmo + '/');
  assert.equal((await f.post('/choose', '{}', reviewCookie, pmo, json, review)).status, 403);
  const result = await f.call('/choose', {
    site: review,
    method: 'POST',
    cookie: reviewCookie + '; review_session=ignored',
    headers: {
      origin: review,
      'x-infomat-directory-session': 'ignored',
      authorization: 'ignored',
      'x-infomat-identity': 'ignored',
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers['set-cookie'], undefined);
  assert.equal(result.headers['cache-control'], 'no-store');
  for (const key of ['cookie', 'authorization', 'x-infomat-directory-session', 'x-infomat-identity']) {
    assert.ok(!f.seen[0].headers[key]);
  }
  await f.call('/work', { site: review, cookie: reviewCookie });
  assert.equal(f.seen[1].headers.cookie, 'review_session=synthetic');
  await f.call('/', { site: pmo, cookie: boardCookie });
  assert.ok(!f.seen[2].headers.cookie);
  const restricted = await f.enter(cookie, engineering + '/');
  assert.equal((await f.call('/', { site: engineering, cookie: restricted })).status, 401);
  const unused = await f.grant(cookie);
  assert.equal((await f.post(logoutPath, '{}', cookie)).status, 204);
  assert.equal((await f.accept(unused)).status, 401);
  assert.equal((await f.call('/', { site: review, cookie: reviewCookie })).status, 401);
  assert.equal((await f.call('/', { site: pmo, cookie: boardCookie })).status, 401);
  assert.equal(f.seen.length, 3);
});

test('Only the directory peer receives the internal session, checks access and refuses direct login', async (t) => {
  const f = await fixture(t, { apps: true });
  const portalCookie = await f.login();
  const cookie = await f.enter(portalCookie, directory + '/');
  const request = { site: directory, cookie, headers: { 'x-infomat-directory-session': 'ignored' } };
  const result = await f.call('/api/session', request);
  assert.equal(result.status, 200);
  assert.ok(!result.headers['x-infomat-directory-session']);
  assert.ok(!f.seen[0].headers.cookie);
  assert.ok(f.active.has(f.seen[0].headers['x-infomat-directory-session']));
  assert.equal((await f.call('/denied', request)).status, 403);
  for (const path of [loginPath, logoutPath]) {
    assert.equal((await f.post(path, '{}', cookie, directory, json, directory)).status, 403);
  }
  f.enabled = false;
  assert.equal((await f.call('/api/session', request)).status, 503);
  await f.login('102', portalCookie);
  assert.equal((await f.call('/api/session', request)).status, 401);
  assert.equal(f.seen.length, 3);
});
