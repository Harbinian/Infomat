import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createAccountClient } from '../account-client.mjs';

const unavailable = { status: 503, code: 'ACCOUNT_UNAVAILABLE', message: 'ACCOUNT_UNAVAILABLE' };
const credentials = () => ({ loginName: '  portal-test  ', password: ' ' + randomUUID() + ' ' });

async function fixture(t) {
  const cookie = 'infomat.mdm.sid=s%3A' + randomUUID() + '.test';
  const csrfToken = randomUUID();
  const input = credentials();
  const state = {
    input,
    cookie,
    paths: [],
    status: 200,
    sessionStatus: 200,
    cookies: ['other=ignore', cookie + '; Path=/; HttpOnly'],
    account: { personId: '9007199254740993', accountId: '32', mustChangePassword: false },
    user: {
      name: '测试员工',
      accountStatus: 'active',
      personId: '9007199254740993',
      accountId: 32,
      authVersion: '9223372036854775807',
      role: 'admin',
      permissions: ['unused'],
    },
  };
  const server = http.createServer(async (req, res) => {
    state.paths.push(req.url);
    if (req.headers.host !== state.host) return res.writeHead(421).end();
    const send = (data, status = 200) =>
      res
        .writeHead(status, { 'Content-Type': 'application/json' })
        .end(typeof data === 'string' ? data : JSON.stringify(data));
    if (req.url === '/api/org/login') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (
        req.method !== 'POST' ||
        req.headers.cookie ||
        req.headers['content-type'] !== 'application/json' ||
        raw !== JSON.stringify({ loginName: input.loginName.trim(), password: input.password })
      )
        return send({}, 400);
      if (state.hang) return;
      if (state.status === 307) res.setHeader('Location', '/unexpected');
      if (state.status !== 200) return send({ error: randomUUID() }, state.status);
      res.setHeader('Set-Cookie', state.cookies);
      return send(state.account);
    }
    if (req.headers.cookie !== cookie) return send({}, 401);
    if (req.url === '/api/org/session' && req.method === 'GET') {
      return send(
        state.session ?? { authenticated: !state.loggedOut, user: state.user },
        state.sessionStatus
      );
    }
    if (req.url === '/api/csrf-token' && req.method === 'GET') return send({ csrfToken });
    if (req.url === '/api/org/logout' && req.method === 'POST' && req.headers['x-csrf-token'] === csrfToken) {
      state.loggedOut = true;
      return send({ success: true });
    }
    return send({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  state.host = '127.0.0.1:' + server.address().port;
  state.origin = 'http://' + state.host;
  state.client = createAccountClient(state.origin);
  return state;
}

test('Account origin accepts only an explicit loopback port or the fixed Docker transport', async (t) => {
  for (const origin of [
    'http://localhost:3000',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:3000/',
    'http://127.0.0.1:3000@example.invalid',
    'http://host.docker.internal:3001',
    'https://127.0.0.1:3000',
    'http://127.0.0.1:3000?query',
    'http://127.0.0.1',
    null,
  ]) {
    assert.throws(() => createAccountClient(origin), /Invalid MDM origin/);
  }
  const f = await fixture(t);
  f.host = '127.0.0.1:3000';
  const transport = http.request;
  t.mock.method(http, 'request', (url, options, callback) => {
    assert.equal(new URL(url).origin, 'http://host.docker.internal:3000');
    return transport(f.origin + new URL(url).pathname, options, callback);
  });
  const client = createAccountClient('http://host.docker.internal:3000');
  assert.equal((await client.login(f.input)).name, f.user.name);
});

test('Login rechecks the exact subject and returns neither MDM roles nor extra cookies', async (t) => {
  const f = await fixture(t);
  const identity = { subject: 'person:32:9007199254740993:9223372036854775807', name: f.user.name };
  assert.deepEqual(await f.client.login(f.input), { cookie: f.cookie, ...identity });
  assert.deepEqual(f.paths, ['/api/org/login', '/api/org/session']);
  assert.deepEqual(await f.client.current(f.cookie), identity);
  f.user.authVersion = 2;
  assert.equal((await f.client.current(f.cookie)).subject, 'person:32:9007199254740993:2');
  await f.client.logout(f.cookie);
  assert.equal(f.loggedOut, true);
  assert.equal(await f.client.current(f.cookie), null);
});

test('A system administrator must have no employee identity', async (t) => {
  const f = await fixture(t);
  const admin = { identityKind: 'system_admin', personId: null };
  Object.assign(f.account, admin);
  Object.assign(f.user, admin, { authVersion: 3, name: '测试管理员' });
  assert.deepEqual(await f.client.login(f.input), {
    cookie: f.cookie,
    name: f.user.name,
    subject: 'system_admin:32:-:3',
  });
  f.user.personId = 32;
  await assert.rejects(f.client.current(f.cookie), unavailable);
});

test('First-password change refuses the login and releases the private MDM session', async (t) => {
  const f = await fixture(t);
  f.account.mustChangePassword = true;
  await assert.rejects(f.client.login(f.input), { status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
  assert.deepEqual(f.paths, ['/api/org/login', '/api/csrf-token', '/api/org/logout']);
  assert.equal(f.loggedOut, true);
});

test('Invalid or mismatched identities cannot start a portal session', async (t) => {
  const f = await fixture(t);
  const active = f.user;
  for (const patch of [
    { personId: '9007199254740992' },
    { accountId: 33 },
    { authVersion: 0 },
    { accountId: Number.MAX_SAFE_INTEGER + 1 },
    { personId: '9223372036854775808' },
    { accountStatus: 'inactive' },
    { identityKind: 'other' },
    { mustChangePassword: true },
  ]) {
    f.loggedOut = false;
    f.user = { ...active, ...patch };
    await assert.rejects(f.client.login(f.input), unavailable);
    assert.equal(f.loggedOut, true);
  }
});

test('Expiry and rejection return null, while malformed and failed responses are unavailable', async (t) => {
  const f = await fixture(t);
  assert.equal(await f.client.current(f.cookie + '; extra=bad'), null);
  assert.equal(f.paths.length, 0);
  for (const status of [401, 403]) {
    f.sessionStatus = status;
    assert.equal(await f.client.current(f.cookie), null);
  }
  f.sessionStatus = 500;
  await assert.rejects(f.client.current(f.cookie), unavailable);
  f.sessionStatus = 200;
  for (const session of ['malformed', {}, { authenticated: true }, 'x'.repeat(513 * 1024)]) {
    f.session = session;
    await assert.rejects(f.client.current(f.cookie), unavailable);
  }
});

test('Invalid login formats fail locally without sending credentials to MDM', async (t) => {
  const f = await fixture(t);
  const invalid = { status: 400, code: 'INVALID_LOGIN_FORMAT', message: 'INVALID_LOGIN_FORMAT' };
  await assert.rejects(f.client.login(null), invalid);
  for (const patch of [
    { loginName: 123 },
    { loginName: ' ' },
    { loginName: 'a'.repeat(129) },
    { password: '' },
    { password: {} },
    { password: 'x'.repeat(257) },
  ]) {
    await assert.rejects(f.client.login({ ...f.input, ...patch }), invalid);
  }
  assert.equal(f.paths.length, 0);
  f.input.loginName = '0'.repeat(128);
  f.input.password = 'x'.repeat(256);
  await f.client.login(f.input);
  assert.deepEqual(f.paths, ['/api/org/login', '/api/org/session']);
});

test('MDM format, credential and rate-limit failures have distinct stable error codes', async (t) => {
  const f = await fixture(t);
  for (const [status, code] of [
    [400, 'INVALID_LOGIN_FORMAT'],
    [401, 'INVALID_CREDENTIALS'],
    [429, 'LOGIN_RATE_LIMITED'],
  ]) {
    f.status = status;
    await assert.rejects(f.client.login(f.input), { status, code, message: code });
  }
  assert.deepEqual(f.paths, Array(3).fill('/api/org/login'));
});

test('Transport failures expose only stable error codes', async (t) => {
  const f = await fixture(t);
  for (const status of [403, 500, 307]) {
    f.status = status;
    await assert.rejects(f.client.login(f.input), unavailable);
  }
  assert.equal(f.paths.includes('/unexpected'), false);
  f.status = 200;
  for (const cookies of [[], ['other=ignore'], [f.cookie, f.cookie], ['infomat.mdm.sid=']]) {
    f.cookies = cookies;
    await assert.rejects(f.client.login(f.input), unavailable);
  }
  f.hang = true;
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 5000);
    return timeout(50);
  });
  await assert.rejects(f.client.login(f.input), unavailable);
});
