import { randomBytes } from 'node:crypto';
import { httpError } from './shared-kernel.mjs';

const token = () => randomBytes(32).toString('base64url');
const publicPaths = new Set([
  '/api/health',
  '/campus.svg',
  '/login.css',
  '/login.js',
  '/favicon.svg',
  '/foundation/components.css',
  '/foundation/tokens.css',
]);
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function post(req, origin, type) {
  if (req.method !== 'POST') throw httpError(405, 'METHOD_NOT_ALLOWED');
  if (req.headers.origin !== origin) throw httpError(403, 'ORIGIN_MISMATCH');
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type)
    throw httpError(415, 'INVALID_CONTENT_TYPE');
}
async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const part of req) {
    size += part.length;
    if (size > 4096) throw httpError(413, 'REQUEST_TOO_LARGE');
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function redirect(res, target) {
  res.writeHead(303, { Location: target });
  res.end();
}

// The browser has an opaque, host-only handle for each origin. Only the
// server holds the account service session and downstream rehearsal cookies.
export function createPortalAccess({ accounts, gateway, directoryClient, cookiePath = '/', now = Date.now }) {
  const portal = gateway.portalOrigin;
  const secure = portal.startsWith('https:');
  const key = secure ? '__Host-infomat.portal' : 'infomat.portal';
  const applications = new Set(gateway.origins.values());
  if (gateway.opsOrigin) applications.add(gateway.opsOrigin);
  const sessions = new Map();
  const grants = new Map();
  const attempts = new Map();
  function setCookie(res, value) {
    res.setHeader(
      'Set-Cookie',
      key +
        '=' +
        value +
        '; Path=' +
        cookiePath +
        '; HttpOnly; SameSite=Lax' +
        (secure ? '; Secure' : '') +
        (value ? '' : '; Max-Age=0')
    );
  }
  function bind(session, origin, res) {
    let handle = session.handles.get(origin);
    if (!handle) {
      handle = token();
      session.handles.set(origin, handle);
      sessions.set(handle, session);
    }
    setCookie(res, handle);
  }
  function remove(session) {
    if (!session || !session.handles.size) return;
    for (const id of session.handles.values()) sessions.delete(id);
    session.handles.clear();
    session.cookies.clear();
    for (const [id, grant] of grants) if (grant.session === session) grants.delete(id);
    return Promise.allSettled([
      accounts.logout(session.cookie),
      ...(session.directory ? [directoryClient.logout(session.directory)] : []),
    ]);
  }
  const sweep = setInterval(() => {
    for (const s of sessions.values()) if (s.expires <= now()) void remove(s);
    for (const [id, g] of grants) if (g.expires <= now()) grants.delete(id);
    for (const [id, a] of attempts) if (a.until <= now()) attempts.delete(id);
  }, 60000);
  sweep.unref();
  function lookup(req, origin) {
    const list = (req.headers.cookie || '')
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.startsWith(key + '='));
    if (list.length !== 1) return;
    const handle = list[0].slice(key.length + 1);
    const session = sessions.get(handle);
    if (session?.handles.get(origin) === handle) return session;
  }
  async function valid(session) {
    if (!session || !session.handles.size) return false;
    const current = session.expires > now() && (await accounts.current(session.cookie));
    if (!current || current.subject !== session.subject || session.expires <= now()) {
      void remove(session);
      return false;
    }
    session.name = current.name;
    return session.handles.size > 0;
  }
  async function login(req, res, previous) {
    post(req, portal, 'application/json');
    let input;
    try {
      input = JSON.parse(await body(req));
    } catch (e) {
      if (e.status) throw e;
      throw httpError(400, 'INVALID_LOGIN_FORMAT');
    }
    const { loginName, password } = input || {};
    if (
      typeof loginName !== 'string' ||
      !loginName.trim() ||
      loginName.trim().length > 128 ||
      typeof password !== 'string' ||
      !password ||
      password.length > 256
    )
      throw httpError(400, 'INVALID_LOGIN_FORMAT');
    const id = loginName.trim().toLowerCase();
    let count = attempts.get(id);
    if (!count || count.until <= now()) {
      if (attempts.size >= 4096) throw httpError(429, 'LOGIN_RATE_LIMITED');
      attempts.set(id, (count = { failures: 0, until: now() + 60000 }));
    }
    if (++count.failures > 8) throw httpError(429, 'LOGIN_RATE_LIMITED');
    const account = await accounts.login({ loginName: loginName.trim(), password });
    attempts.delete(id);
    void remove(previous);
    const session = { ...account, expires: now() + 8 * 3600000, handles: new Map(), cookies: new Map() };
    if (directoryClient) {
      // The deployed directory issues its own revocable cookie. Credentials
      // exist only in this login request and are never retained for retry.
      session.directory = account.subject.startsWith('system_admin:')
        ? null
        : await directoryClient.login({ loginName: loginName.trim(), password }).catch(() => undefined);
      if (res.destroyed) {
        await accounts.logout(session.cookie).catch(() => {});
        if (session.directory) await directoryClient.logout(session.directory).catch(() => {});
        return;
      }
    }
    bind(session, portal, res);
    json(res, 200, { name: session.name });
  }

  // Deliver a single-use code in a POST body. No bearer credentials in links,
  // referrers, browser storage, or the destination application's requests.
  function transfer(res, url, session) {
    const target = url.searchParams.get('target');
    if (!URL.canParse(target)) throw httpError(400, 'INVALID_TARGET');
    const next = new URL(target);
    if (
      next.protocol !== gateway.scheme + ':' ||
      !applications.has(next.origin) ||
      next.username ||
      next.password ||
      next.pathname === '/_portal/accept'
    )
      throw httpError(400, 'INVALID_TARGET');
    if (grants.size >= 4096) throw httpError(429, 'BUSY');
    const code = token();
    const nonce = token();
    grants.set(code, { session, next, expires: now() + 30000 });
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'origin',
      'Content-Security-Policy':
        "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'nonce-" +
        nonce +
        "'; form-action " +
        next.origin,
    });
    res.end(
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>正在进入应用</title>' +
        '<form method="post" action="' +
        next.origin +
        '/_portal/accept"><input type="hidden" name="code" value="' +
        code +
        '"><noscript><button>进入应用</button></noscript></form><script nonce="' +
        nonce +
        '">const f=document.forms[0];f.action+=location.hash;f.submit()</script></html>'
    );
  }
  async function authorize(req, res) {
    const origin = gateway.scheme + '://' + req.headers.host?.toLowerCase();
    const home = origin === portal;
    if (!home && !applications.has(origin)) throw httpError(404, 'UNKNOWN_HOST');
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\'))
      throw httpError(400, 'INVALID_PATH');
    const url = new URL(req.url, origin);
    const path = url.pathname;
    const read = ['GET', 'HEAD'].includes(req.method);
    if (home && read && publicPaths.has(path)) return { path };
    if (!home && path === '/_portal/accept') {
      post(req, portal, 'application/x-www-form-urlencoded');
      const code = new URLSearchParams(await body(req)).get('code');
      const grant = grants.get(code);
      grants.delete(code);
      if (!grant || grant.next.origin !== origin || grant.expires <= now() || !(await valid(grant.session)))
        throw httpError(401, 'INVALID_GRANT');
      bind(grant.session, origin, res);
      return redirect(res, grant.next.href);
    }
    const session = lookup(req, origin);
    if (home && path === '/api/session/login') return login(req, res, session);
    if (home && path === '/api/session/logout') {
      post(req, portal, 'application/json');
      setCookie(res, '');
      await remove(session);
      res.writeHead(204);
      res.end();
      return;
    }
    if (!(await valid(session))) {
      if (session) setCookie(res, '');
      if (
        read &&
        home &&
        cookiePath !== '/' &&
        (path.startsWith('/organization-directory/') || path.startsWith('/apps/')) &&
        (req.headers['sec-fetch-dest'] === 'document' ||
          (!req.headers['sec-fetch-dest'] && req.headers.accept?.includes('text/html')))
      )
        return redirect(res, cookiePath);
      if (read && home && ['/', '/reference-data/', '/changes/', '/_portal/continue'].includes(path))
        return { path: '/login.html' };
      if (!home && req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document')
        return redirect(res, portal + '/_portal/continue?target=' + encodeURIComponent(url.href));
      throw httpError(401, 'LOGIN_REQUIRED');
    }
    if (home && read && path === '/_portal/continue') return transfer(res, url, session);
    if (home && read && path === '/api/session') return json(res, 200, { name: session.name });
    if (home && path === '/login.html') return redirect(res, '/');
    return { path, session };
  }
  return {
    authorize,
    close() {
      clearInterval(sweep);
      for (const s of sessions.values()) void remove(s);
    },
  };
}
