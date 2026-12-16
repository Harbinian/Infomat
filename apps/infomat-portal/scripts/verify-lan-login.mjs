// Edge sends all traffic to loopback via an isolated route. No LAN requests.
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createPortalServer } from '../server.mjs';
import { legacyCatalog } from '../catalog.mjs';
import { createDirectoryClient } from '../directory-client.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = join(import.meta.dirname, '../../../artifacts/infomat-portal');
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, 'lan-'));
console.log(out);
const old = join(root, '../enterprise-mdm-cutover-20261209/context/directory/public');
const servers = [];
async function listen(server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
const token = () => randomBytes(32).toString('hex');
const pass = token(),
  cookie = 'infomat.directory.sid=' + token(),
  csrfToken = token();
let closed = 0,
  logins = 0;
const errors = [];
async function directory(req, res) {
  if (req.headers['x-infomat-directory-session'] || req.headers.authorization)
    errors.push('unexpected identity');
  const json = (data, status = 200) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (req.url === '/api/session/login') {
    let body = '';
    for await (const part of req) body += part;
    if (JSON.parse(body).password !== pass) return json({}, 401);
    logins++;
    res.setHeader('Set-Cookie', cookie + '; Path=/; HttpOnly');
    return json({ user: { name: '测试', canMaintain: false }, csrfToken });
  }
  if (req.headers.cookie !== cookie) return json({}, 401);
  if (req.url === '/api/session/logout' && req.headers['x-csrf-token'] === csrfToken) {
    closed++;
    return res.writeHead(204).end();
  }
  if (req.url === '/api/session') return json({ user: { name: '测试', canMaintain: false }, csrfToken });
  if (req.url === '/api/directory/v1')
    return json({ persons: [], departments: [], offices: [], snapshot_hash: 'a'.repeat(64) });
  const path = req.url === '/' ? 'index.html' : req.url.slice(1);
  if (!['app.js', 'batch-import.js', 'style.css', 'index.html'].includes(path)) return json({}, 404);
  res.writeHead(200, {
    'Content-Type': path.endsWith('.js')
      ? 'text/javascript'
      : path.endsWith('css')
        ? 'text/css'
        : 'text/html; charset=utf-8',
  });
  res.end(await readFile(join(old, path)));
}
let browser;
try {
  const directoryPort = await listen(http.createServer(directory));
  const doc = JSON.parse(await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8'));
  const entry = doc.entries.find((e) => e.legacy_id === 'organization-directory');
  entry.port = directoryPort;
  entry.base_url = 'http://localhost:' + directoryPort;
  const catalogFile = join(out, 'isolated.json');
  await writeFile(catalogFile, JSON.stringify(doc));
  const items = legacyCatalog(doc);
  const ip = '192.168.222.222';
  const profile = { subject: 'person:1:1:1', name: '测试' };
  const port = await listen(
    createPortalServer({
      catalogFile,
      isolatedRoutes: { items, directoryPort },
      lanHosts: [ip],
      accounts: {
        async login({ password }) {
          assert(password === pass);
          return { ...profile, cookie: token() };
        },
        async current() {
          return profile;
        },
        async logout() {},
      },
      directoryClient: createDirectoryClient('http://127.0.0.1:' + directoryPort),
      statusReader: async () => ({
        scope: 'webpage',
        checkedAt: new Date().toISOString(),
        services: items.map((e) => ({ id: e.id, state: 'reachable', httpStatus: 200, durationMs: 1 })),
      }),
    })
  );
  const proxyPort = await listen(
    http.createServer((req, res) => {
      const url = new URL(req.url, 'http://' + req.headers.host);
      if (
        ![ip, 'portal.localhost', 'organization-directory.localhost'].includes(url.hostname) ||
        url.port !== String(port)
      )
        return res.writeHead(404).end();
      const forward = http.request(
        {
          host: '127.0.0.1',
          port,
          method: req.method,
          path: url.pathname + url.search,
          headers: { ...req.headers, host: url.host },
        },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        }
      );
      forward.on('error', () => res.destroy());
      req.pipe(forward);
    })
  );
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    proxy: { server: 'http://127.0.0.1:' + proxyPort },
  });
  for (const lan of [true, false]) {
    const context = await browser.newContext({
      viewport: { width: 1699, height: 828 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    });
    const origin = 'http://' + (lan ? ip : 'portal.localhost') + ':' + port;
    const base = origin + (lan ? '/workspace' : '');
    context.setDefaultTimeout(7500);
    context.on('page', (p) => {
      p.on('pageerror', (e) => errors.push(e.name));
      p.on('response', (r) => {
        if (r.status() >= 400 && !r.url().endsWith('/favicon.ico'))
          errors.push([r.status(), new URL(r.url()).pathname]);
      });
    });
    const page = await context.newPage();
    await page.goto(origin + '/');
    await page.locator('#account').fill('100001');
    await page.locator('#password').fill(pass);
    await page.locator('#submit').click();
    await page.locator('#logout').waitFor();
    const href = lan
      ? base + '/organization-directory/'
      : 'http://organization-directory.localhost:' + port + '/';
    const link = page.locator('a[href="' + href + '"]').first();
    await link.waitFor();
    if (lan) {
      assert(
        !(await context.cookies('http://' + ip + ':3000/app/')).some((c) => c.name === 'infomat.portal')
      );
      const menu = await page.evaluate(() => fetch('/workspace/api/catalog').then((r) => r.json()));
      assert.equal(menu.entries.length, 11);
      assert(menu.entries.every((e) => !e.base_url.includes('localhost') && e.port !== 3000));
      assert(menu.entries.every((e) => new URL(e.base_url).origin === origin));
      assert.equal(menu.entries.find((e) => e.legacy_id === 'pmo').base_url, base + '/apps/pmo');
    }
    await page.screenshot({ path: join(out, lan ? 'lan.png' : 'local.png') });
    const open = context.waitForEvent('page');
    await link.click();
    const child = await open;
    await child.locator('#workspace').waitFor();
    assert.equal(await child.locator('input[type=password],button#logout,form#login-form').count(), 0);
    assert.equal(await child.locator('#signed-in-name').innerText(), '测试');
    assert.equal(
      await child.locator('#export-transfers').getAttribute('href'),
      (lan ? '/workspace/organization-directory' : '') + '/api/directory/transfers/export'
    );
    await page.locator('#logout').click();
    await page.locator('#account').waitFor();
    await child.reload();
    await child.locator('#account').waitFor();
    await context.close();
    console.log('PAIRED_DIRECTORY_PASS', lan ? 'lan' : 'local');
  }
  assert.equal(closed, 2);
  assert.equal(logins, 2);
  assert.deepEqual(errors, []);
} finally {
  if (errors.length) console.log(errors);
  await browser?.close();
  for (const s of servers) {
    s.close();
    s.closeAllConnections();
  }
}
