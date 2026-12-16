// Dedicated loopback ports. No deployed account service, personal data or browser profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPortalServer } from '../../apps/infomat-portal/server.mjs';
import { createAccountClient } from '../../apps/infomat-portal/account-client.mjs';
import { legacyCatalog } from '../../apps/infomat-portal/catalog.mjs';
import { createDirectoryApp } from '../../apps/organization-directory-service/server.cjs';
import { createMdmSessionClient } from '../../apps/organization-directory-service/mdm-session.cjs';
import { directoryStore } from './verify-organization-store.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../../artifacts/infomat-portal/', import.meta.url));
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, 'login-'));
console.log(out);
const servers = [];
async function listen(server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
const random = () => randomBytes(32).toString('hex');
const password = random(),
  formatAccount = 'test-' + random(),
  sid = 'infomat.mdm.sid=s%3A' + random(),
  csrf = random();
let active = false,
  logins = 0,
  access = 'read';
const user = { name: '演练用户', accountId: '11', personId: '1', authVersion: '1', accountStatus: 'active' };
const errors = [];
async function peer(req, res) {
  const send = (data, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.url === '/api/org/login') {
    let input = '';
    for await (const chunk of req) input += chunk;
    const values = JSON.parse(input);
    if (values.loginName === formatAccount) return send({}, 400);
    if (values.password !== password || values.loginName !== '100001') return send({}, 401);
    logins++;
    active = true;
    res.setHeader('Set-Cookie', sid + '; HttpOnly; Path=/');
    return send({ ...user, mustChangePassword: false });
  }
  if (req.headers.cookie !== sid || !active) return send({ authenticated: false });
  if (req.url === '/api/org/session')
    return send({ authenticated: true, user: { ...user, directoryAccess: access } });
  if (req.url === '/api/org/me/password-status') return send({ is_default_password: false });
  if (req.url === '/api/csrf-token') return send({ csrfToken: csrf });
  if (req.url === '/api/org/logout' && req.headers['x-csrf-token'] === csrf) {
    active = false;
    return send({ success: true });
  }
  send({}, 404);
}
let browser;
try {
  const origin = 'http://127.0.0.1:' + (await listen(createServer(peer)));
  const { app } = createDirectoryApp({
    pool: directoryStore().pool,
    mdm: createMdmSessionClient(origin, 'isolated'),
    secret: random(),
    portalSession: true,
  });
  const directoryPort = await listen(createServer(app));
  const doc = JSON.parse(
    await readFile(new URL('../../apps/infomat-portal/portal-catalog.json', import.meta.url), 'utf8')
  );
  const directory = doc.entries.find((e) => e.legacy_id === 'organization-directory');
  directory.port = directoryPort;
  directory.base_url = 'http://localhost:' + directoryPort;
  const board = doc.entries.find((e) => e.legacy_id === 'pmo');
  board.port = await listen(
    createServer((req, res) => {
      if (req.headers.cookie || req.headers['x-infomat-directory-session'])
        errors.push('unexpected credentials');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<main>PMO</main>');
    })
  );
  board.base_url = 'http://localhost:' + board.port;
  const catalogFile = join(out, 'isolated.json');
  await writeFile(catalogFile, JSON.stringify(doc));
  const items = legacyCatalog(doc);
  const local = await listen(
    createPortalServer({
      accounts: createAccountClient(origin),
      catalogFile,
      isolatedRoutes: { items, directoryPort },
      statusReader: async () => ({
        scope: 'webpage',
        checkedAt: new Date().toISOString(),
        services: items.map((e) => ({ id: e.id, state: 'reachable', httpStatus: 200, durationMs: 1 })),
      }),
    })
  );
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1699, height: 828 }, deviceScaleFactor: 1 });
  const watched = new Set([
    'portal.localhost',
    '127.0.0.1',
    'organization-directory.localhost',
    'pmo.localhost',
  ]);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (watched.has(url.hostname) && url.port === String(local)) return route.continue();
    errors.push('unregistered origin');
    return route.abort();
  });
  context.on('page', (page) => {
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.name));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text()))
        errors.push(msg.text().split(':')[0].slice(0, 70));
    });
    page.on('response', (response) => {
      if (response.status() >= 400)
        console.log('response', response.status(), new URL(response.url()).pathname);
    });
  });
  const page = await context.newPage();
  const loginResponses = [];
  let loginRequests = 0;
  const isLogin = (request) =>
    request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/api/session/login');
  page.on('request', (request) => {
    if (isLogin(request)) loginRequests++;
  });
  page.on('response', (response) => {
    if (isLogin(response.request())) loginResponses.push(response.status());
  });
  const save = async (tab, name) => {
    assert(
      await tab.evaluate(
        () =>
          innerWidth === 1699 &&
          innerHeight === 828 &&
          devicePixelRatio === 1 &&
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight
      )
    );
    await tab.screenshot({ path: join(out, name + '.png') });
  };
  await page.goto('http://127.0.0.1:' + local + '/#all');
  await page.locator('#login').waitFor();
  await save(page, 'login');
  await page.keyboard.press('Tab');
  assert(await page.locator('#account').evaluate((el) => el === document.activeElement));
  await page.keyboard.press('Enter');
  await page.getByText('请输入工号或登录名。').waitFor();
  await page.locator('#account').fill('100001');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.getByText('请输入密码。').waitFor();
  assert.equal(loginRequests, 0);
  // Insert the entire value in one edit without reading or replacing the system clipboard.
  async function checkOversize(selector, value, message) {
    const field = page.locator(selector);
    await field.fill('');
    await field.focus();
    await page.keyboard.insertText(value);
    assert.equal((await field.inputValue()).length, value.length);
    await page.locator('#submit').click();
    await page.getByText(message, { exact: true }).waitFor();
    assert(await field.evaluate((el) => el === document.activeElement));
    assert.equal(loginRequests, 0);
  }
  await page.locator('#password').fill(random());
  await checkOversize('#account', '  ' + random() + random() + 'x  ', '工号或登录名不能超过 128 个字符。');
  await page.locator('#account').fill('100001');
  await checkOversize('#password', random().repeat(4) + 'x', '密码不能超过 256 个字符。');
  await page.locator('#account').fill(formatAccount);
  await page.locator('#password').fill(random());
  await page.locator('#submit').click();
  await page.getByText('输入格式有误，请检查账号和密码的长度。', { exact: true }).waitFor();
  assert.deepEqual(loginResponses, [400]);
  await page.locator('#account').fill('100001');
  await page.locator('#password').fill(random());
  await page.locator('#reveal').click();
  assert.equal(await page.locator('#password').getAttribute('type'), 'text');
  await page.locator('#submit').click();
  await page.getByText('账号或密码有误，请重新输入。').waitFor();
  assert.deepEqual(loginResponses, [400, 401]);
  await save(page, 'error');
  await page.locator('#password').fill(password);
  await page.keyboard.press('Enter');
  await page.locator('#logout').waitFor();
  const link = page.locator('a[href^="http://organization-directory.localhost:"]').first();
  await link.waitFor();
  assert.equal(await page.locator('a[href*=":3000"]').count(), 0);
  await save(page, 'home');
  const boardTab = await context.newPage();
  const deepLink = 'http://pmo.localhost:' + local + '/tasks?scope=week#/tasks';
  await boardTab.goto(deepLink);
  await boardTab.locator('main').waitFor();
  assert.equal(boardTab.url(), deepLink);
  await boardTab.close();
  const opened = context.waitForEvent('page');
  await link.click();
  const child = await opened;
  await child.locator('#workspace').waitFor();
  assert.equal(await child.locator('#login-form,#logout').count(), 0);
  assert.equal(await child.locator('#signed-in-name').textContent(), user.name);
  assert(await child.locator('#transfer-nav').isHidden());
  assert.equal(logins, 1);
  assert(!(await context.cookies()).some((c) => c.name.includes('mdm')));
  await child.screenshot({ path: join(out, 'directory.png') });
  access = 'none';
  await child.reload();
  await child.getByText('当前账号无权访问目录').waitFor();
  await page.bringToFront();
  await page.locator('#logout').click();
  await page.locator('#login').waitFor();
  assert(!active);
  await child.reload();
  await child.locator('#login').waitFor();
  assert.equal(new URL(child.url()).hostname, 'portal.localhost');
  assert.deepEqual(errors, []);
  console.log('PORTAL_LOGIN_EDGE_PASS');
} finally {
  if (errors.length) console.log(errors);
  await browser?.close();
  for (const server of servers.reverse()) {
    server.close();
    server.closeAllConnections();
  }
}
