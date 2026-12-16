import http from 'node:http';
import { httpError } from './shared-kernel.mjs';

const unavailable = () => httpError(503, 'ACCOUNT_UNAVAILABLE');
const validCookie = (value) =>
  typeof value === 'string' && /^infomat\.mdm\.sid=[A-Za-z0-9%._~+/=-]{1,4096}$/.test(value);

// MDM serializes large signed BIGINT values as decimal strings. Never round an identity.
function exactId(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[0-9]{1,19}$/.test(value)) {
    const id = BigInt(value);
    if (id > 0n && id <= 9223372036854775807n) return String(id);
  }
  throw unavailable();
}

function principal({ identityKind = 'person', accountId, personId }) {
  if (identityKind === 'system_admin' && personId === null) return `system_admin:${exactId(accountId)}:-`;
  if (identityKind === 'person') return `person:${exactId(accountId)}:${exactId(personId)}`;
  throw unavailable();
}

function payload(response) {
  if (response.status !== 200) throw unavailable();
  try {
    const data = JSON.parse(response.body);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    // Never expose an upstream response, cookie or parser diagnostic to the browser.
  }
  throw unavailable();
}

export function createAccountClient(origin = 'http://127.0.0.1:3000') {
  const docker = origin === 'http://host.docker.internal:3000';
  const port = typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin)?.[1];
  if (!docker && (!port || Number(port) > 65535)) throw Error('Invalid MDM origin');

  async function request(path, { method = 'GET', headers = {}, body } = {}) {
    try {
      // Node HTTP does not follow redirects. The Docker host is only the transport address.
      const response = await new Promise((resolve, reject) => {
        const req = http.request(
          origin + path,
          {
            method,
            headers: { ...headers, host: '127.0.0.1:' + (docker ? '3000' : port) },
            signal: AbortSignal.timeout(5000),
          },
          resolve
        );
        req.on('error', reject);
        req.on('upgrade', (_response, socket) => {
          socket.destroy();
          reject(unavailable());
        });
        req.end(body);
      });
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 512 * 1024) throw unavailable();
        chunks.push(chunk);
      }
      return {
        status: response.statusCode,
        cookies: response.headers['set-cookie'] || [],
        body: Buffer.concat(chunks).toString('utf8'),
      };
    } catch {
      throw unavailable();
    }
  }

  async function logout(cookie) {
    if (!validCookie(cookie)) throw unavailable();
    const { csrfToken } = payload(await request('/api/csrf-token', { headers: { cookie } }));
    if (typeof csrfToken !== 'string' || !csrfToken) throw unavailable();
    const response = await request('/api/org/logout', {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrfToken },
    });
    if (payload(response).success !== true) throw unavailable();
  }

  async function current(cookie) {
    if (!validCookie(cookie)) return null;
    const response = await request('/api/org/session', { headers: { cookie } });
    if ([401, 403].includes(response.status)) return null;
    const { authenticated, user } = payload(response);
    if (authenticated === false) return null;
    if (authenticated !== true || !user || typeof user.accountStatus !== 'string') throw unavailable();
    if (user.accountStatus !== 'active' || user.mustChangePassword) return null;
    if (typeof user.name !== 'string' || !user.name.trim()) throw unavailable();
    return { subject: `${principal(user)}:${exactId(user.authVersion)}`, name: user.name.trim() };
  }

  async function login(credentials) {
    const { loginName, password } = credentials ?? {};
    if (
      typeof loginName !== 'string' ||
      !loginName.trim() ||
      loginName.trim().length > 128 ||
      typeof password !== 'string' ||
      !password ||
      password.length > 256
    ) {
      throw httpError(400, 'INVALID_LOGIN_FORMAT');
    }
    const response = await request('/api/org/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginName: loginName.trim(), password }),
    });
    if (response.status === 400) throw httpError(400, 'INVALID_LOGIN_FORMAT');
    if (response.status === 401) throw httpError(401, 'INVALID_CREDENTIALS');
    if (response.status === 429) throw httpError(429, 'LOGIN_RATE_LIMITED');
    const cookies = response.cookies.filter((value) => value.startsWith('infomat.mdm.sid='));
    const cookie = cookies[0]?.split(';', 1)[0];
    if (response.status !== 200 || cookies.length !== 1 || !validCookie(cookie)) throw unavailable();
    try {
      const account = payload(response);
      if (account.mustChangePassword === true) throw httpError(403, 'PASSWORD_CHANGE_REQUIRED');
      if (account.mustChangePassword !== false) throw unavailable();
      const expected = principal(account);
      const identity = await current(cookie);
      if (!identity || !identity.subject.startsWith(expected + ':')) throw unavailable();
      return { cookie, ...identity };
    } catch (error) {
      // A failed second check must not leave an unused authenticated session behind.
      await logout(cookie).catch(() => {});
      throw error;
    }
  }

  return { login, current, logout };
}
