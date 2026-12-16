import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createDirectoryClient } from '../directory-client.mjs';

const unavailable = { status: 503, code: 'DIRECTORY_UNAVAILABLE', message: 'DIRECTORY_UNAVAILABLE' };
const loginPath = '/api/session/login';
const logoutPath = '/api/session/logout';

async function fixture(t) {
  const input = { loginName: '  PORTAL-TEST  ', password: ' ' + randomUUID() + ' ', role: 'ignored' };
  const cookie = 'infomat.directory.sid=s%3A' + randomUUID() + '.test';
  const csrfToken = randomBytes(32).toString('hex');
  const state = {
    input,
    cookie,
    csrfToken,
    paths: [],
    status: 200,
    logoutStatus: 204,
    cookies: ['other=ignore', cookie + '; Path=/; HttpOnly; SameSite=Strict'],
    data: { user: { name: '演练账号', canMaintain: false }, csrfToken },
  };
  const server = http.createServer(async (req, res) => {
    state.paths.push(req.url);
    if (
      req.method !== 'POST' ||
      req.headers.host !== state.host ||
      req.headers.origin !== 'http://' + state.host
    )
      return res.writeHead(421).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === loginPath) {
      if (
        req.headers.cookie ||
        req.headers['content-type'] !== 'application/json' ||
        body !== JSON.stringify({ loginName: input.loginName.trim(), password: input.password })
      )
        return res.writeHead(400).end();
      if (state.hang) return;
      if (state.status === 307) res.setHeader('Location', '/unexpected');
      res.setHeader('Set-Cookie', state.cookies);
      return res
        .writeHead(state.status, { 'Content-Type': 'application/json' })
        .end(state.raw ?? JSON.stringify(state.data));
    }
    if (
      req.url === logoutPath &&
      !body &&
      req.headers.cookie === cookie &&
      req.headers['x-csrf-token'] === csrfToken
    )
      return res.writeHead(state.logoutStatus).end();
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  state.host = '127.0.0.1:' + server.address().port;
  state.origin = 'http://' + state.host;
  state.client = createDirectoryClient(state.origin);
  return state;
}

test('Directory restricts transport and fixes Host and Origin for the Docker peer', async (t) => {
  for (const origin of [
    'http://host.docker.internal:3000',
    'https://host.docker.internal:3130',
    'http://localhost:3130',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:3130/',
    'http://127.0.0.1:3130@example.invalid',
    'http://127.0.0.1:3130?query',
    'http://127.0.0.1',
    null,
  ])
    assert.throws(() => createDirectoryClient(origin), /Invalid directory origin/);
  const f = await fixture(t);
  f.host = '127.0.0.1:3130';
  const transport = http.request;
  t.mock.method(http, 'request', (url, options, callback) => {
    assert.equal(new URL(url).origin, 'http://host.docker.internal:3130');
    return transport(f.origin + new URL(url).pathname, options, callback);
  });
  const client = createDirectoryClient();
  await client.logout(await client.login(f.input));
  assert.deepEqual(f.paths, [loginPath, logoutPath]);
});

test('Directory only returns its server cookie and CSRF token, then destroys that session', async (t) => {
  const f = await fixture(t);
  const session = await f.client.login(f.input);
  assert.deepEqual(Object.keys(session).sort(), ['cookie', 'csrfToken']);
  assert(session.cookie === f.cookie && session.csrfToken === f.csrfToken);
  await f.client.logout(session);
  assert.deepEqual(f.paths, [loginPath, logoutPath]);
  f.logoutStatus = 503;
  await assert.rejects(f.client.logout(session), unavailable);
});

test('Only explicit access denial is a normal refusal, all other failures are redacted', async (t) => {
  const f = await fixture(t);
  f.data = { code: 'DIRECTORY_ACCESS_DENIED' };
  f.status = 403;
  f.cookies = [];
  assert.equal(await f.client.login(f.input), null);
  f.data = { code: 'DIRECTORY_PASSWORD_CHANGE_REQUIRED', error: f.input.password };
  for (const status of [400, 401, 403, 429, 503, 307]) {
    f.status = status;
    await assert.rejects(f.client.login(f.input), unavailable);
  }
  assert(f.paths.every((path) => path === loginPath));
  f.status = 200;
  for (const raw of [f.input.password, 'x'.repeat(17000), 'null']) {
    f.raw = raw;
    await assert.rejects(f.client.login(f.input), unavailable);
  }
});

test('Reject ambiguous cookies, invalid CSRF tokens and malformed inputs before forwarding', async (t) => {
  const f = await fixture(t);
  for (const cookies of [
    [],
    ['infomat.mdm.sid=ignored'],
    [f.cookie, f.cookie],
    ['infomat.directory.sid=bad value'],
  ]) {
    f.cookies = cookies;
    await assert.rejects(f.client.login(f.input), unavailable);
  }
  f.cookies = [f.cookie];
  f.data.csrfToken = 'bad';
  await assert.rejects(f.client.login(f.input), unavailable);
  const before = f.paths.length;
  await assert.rejects(f.client.login({ loginName: ' ', password: randomUUID() }), unavailable);
  await assert.rejects(
    f.client.logout({ cookie: f.cookie + '; extra=x', csrfToken: f.csrfToken }),
    unavailable
  );
  await assert.rejects(f.client.logout({ cookie: f.cookie, csrfToken: 'bad' }), unavailable);
  assert.equal(f.paths.length, before);
});

test('A stalled directory times out without retrying credentials', { timeout: 8500 }, async (t) => {
  const f = await fixture(t);
  f.hang = true;
  await assert.rejects(f.client.login(f.input), unavailable);
  assert.deepEqual(f.paths, [loginPath]);
});
