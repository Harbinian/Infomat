import http from 'node:http';
import { transportFor } from './private-transport.mjs';
import { httpError } from './shared-kernel.mjs';

const unavailable = () => httpError(503, 'DIRECTORY_UNAVAILABLE');
const dockerOrigin = 'http://host.docker.internal:3130';
const validSession = (cookie, csrfToken) =>
  typeof cookie === 'string' &&
  /^infomat\.directory\.sid=[A-Za-z0-9%._~+/=-]{1,4096}$/.test(cookie) &&
  typeof csrfToken === 'string' &&
  /^[a-f0-9]{64}$/.test(csrfToken);

// The 2026-12-09 directory service requires its own server-side session.
// Only the transport host changes in Docker. Both Host and Origin stay local.
export function createDirectoryClient(origin = dockerOrigin) {
  const port =
    origin === dockerOrigin
      ? '3130'
      : typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin)?.[1];
  if (!port || Number(port) > 65535) throw Error('Invalid directory origin');
  const host = '127.0.0.1:' + port;
  const transport = origin === dockerOrigin ? transportFor('host.docker.internal', 3130) : null;

  async function post(path, headers, body) {
    try {
      const response = await new Promise((resolve, reject) => {
        const req = http.request(
          (transport ? 'http://' + transport.hostname + ':' + transport.port : origin) + path,
          {
            method: 'POST',
            agent: false,
            headers: { host, origin: 'http://' + host, ...headers },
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
        if (size > 16 * 1024) throw unavailable();
        chunks.push(chunk);
      }
      return {
        status: response.statusCode,
        cookies: response.headers['set-cookie'] || [],
        data: response.statusCode === 204 ? null : JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
    } catch {
      // Discard upstream headers, response text, request details and parser errors.
      throw unavailable();
    }
  }

  async function login(input) {
    const { loginName, password } = input ?? {};
    if (
      typeof loginName !== 'string' ||
      !loginName.trim() ||
      loginName.trim().length > 128 ||
      typeof password !== 'string' ||
      !password ||
      password.length > 256
    )
      throw unavailable();
    const { status, cookies, data } = await post(
      '/api/session/login',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ loginName: loginName.trim(), password })
    );
    if (status === 403 && data?.code === 'DIRECTORY_ACCESS_DENIED') return null;
    const matches = cookies.filter((item) => item.startsWith('infomat.directory.sid='));
    const cookie = matches[0]?.split(';', 1)[0];
    if (status !== 200 || matches.length !== 1 || !validSession(cookie, data?.csrfToken)) throw unavailable();
    return { cookie, csrfToken: data.csrfToken };
  }

  async function logout(session) {
    const { cookie, csrfToken } = session ?? {};
    if (!validSession(cookie, csrfToken)) throw unavailable();
    const { status } = await post('/api/session/logout', { cookie, 'X-CSRF-Token': csrfToken });
    if (status !== 204) throw unavailable();
  }

  return { login, logout };
}
