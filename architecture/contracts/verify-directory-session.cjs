// Loopback only. Use the production HTTP client against an ephemeral synthetic peer.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { directoryStore, subjectId } = require('./verify-organization-store.mjs');
const { createDirectoryApp } = require('../../apps/organization-directory-service/server.cjs');
const { createMdmSessionClient } = require('../../apps/organization-directory-service/mdm-session.cjs');

const header = 'x-infomat-directory-session';
const random = () => randomBytes(32).toString('hex');
const cookie = () => 'infomat.mdm.sid=s%3A' + random() + '.' + random();
const member = cookie(),
  other = cookie(),
  direct = cookie();
const actor = { personId: '1', accountId: '11', authVersion: '1', name: '演练经办', accountStatus: 'active' };
let level = 'read',
  mustChange = false,
  reads = 0,
  revokeAt = -1;

function peer(req, res) {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/org/login') {
    req.resume();
    res.setHeader('Set-Cookie', direct + '; HttpOnly');
    return res.end(JSON.stringify({ mustChangePassword: false }));
  }
  const sid = req.headers.cookie;
  if (![direct, member, other].includes(sid)) return res.end(JSON.stringify({ authenticated: false }));
  if (req.url === '/api/org/me/password-status')
    return res.end(JSON.stringify({ is_default_password: mustChange }));
  if (req.url !== '/api/org/session') return res.writeHead(404).end();
  if (++reads === revokeAt) level = 'none';
  const directoryAccess = sid === direct ? 'maintain' : level;
  res.end(JSON.stringify({ authenticated: true, user: { ...actor, directoryAccess } }));
}

async function checkDesktop(origin) {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1699, height: 828 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(6000);
    let errors = 0;
    page.on('pageerror', () => errors++);
    level = 'read';
    await page.goto(origin + '/employees');
    await page.locator('#workspace').waitFor();
    assert.equal(await page.locator('#login-form,#logout').count(), 0);
    assert.equal(await page.locator('#signed-in-name').textContent(), actor.name);
    assert(await page.locator('#transfer-nav').isHidden());
    assert(
      await page.evaluate(
        () =>
          innerWidth === 1699 &&
          innerHeight === 828 &&
          devicePixelRatio === 1 &&
          document.documentElement.scrollWidth <= innerWidth
      )
    );
    level = 'none';
    await page.reload();
    await page.getByText('当前账号无权访问目录').waitFor();
    assert(await page.locator('#workspace').isHidden());
    assert.equal(await page.locator('#login-form,#logout').count(), 0);
    assert.equal(errors, 0);
    console.log('DIRECTORY_PORTAL_EDGE_PASS');
  } finally {
    await browser.close();
  }
}

async function main() {
  const store = directoryStore(),
    servers = [];
  const listen = async (handler) => {
    const server = createServer(handler).listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  };
  try {
    const mdm = createMdmSessionClient(await listen(peer), 'isolated');
    const options = { pool: store.pool, mdm, secret: random() };
    const disabled = await listen(createDirectoryApp(options).app);
    const { app } = createDirectoryApp({ ...options, portalSession: true });
    const origin = await listen(app);
    const delegated = { [header]: member };
    const request = async (path, status, headers = delegated, body, base = origin) => {
      const response = await fetch(base + path, {
        headers: { origin: base, 'content-type': 'application/json', ...headers },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      });
      store.check();
      assert.equal(response.status, status, path);
      if (headers[header] === member && base === origin) {
        assert.equal(response.headers.get(header), 'portal');
        assert(!response.headers.has('set-cookie'));
      }
      const text = await response.text();
      assert(!text.includes(member) && !text.includes(direct));
      return {
        text,
        json: () => JSON.parse(text),
        cookie: response.headers.get('set-cookie')?.split(';')[0],
      };
    };
    const session = '/api/session',
      preview = '/api/directory/preview',
      contacts = '/api/directory/v1?include_contacts=true';
    await request(session, 403, delegated, null, disabled);
    assert.match((await request('/', 200, {})).text, /id="login-form"/);
    assert.doesNotMatch(
      (await request('/employees', 200)).text,
      /id="login-form"|id="logout"|type="password"/
    );
    const standalone = await request(
      session + '/login',
      200,
      {},
      { loginName: 'TEST01', password: random() }
    );
    const browser = { cookie: standalone.cookie, 'x-infomat-role': 'admin' };
    assert((await request(session, 200, browser)).json().user.canMaintain);
    await request(session, 403, { ...browser, [header]: member + '; dummy=x' });
    await request(session, 401, { ...browser, [header]: cookie() });
    actor.accountStatus = 'disabled';
    await request(session, 401);
    actor.accountStatus = 'active';
    mustChange = true;
    await request(session, 401);
    mustChange = false;
    actor.personId = null;
    await request(session, 403);
    actor.personId = '1';
    actor.permissions = ['directory:read', 'directory:maintain'];
    level = null;
    assert((await request(session, 200)).json().user.canMaintain);
    actor.roleCodes = ['admin'];
    assert.equal((await request(session, 200)).json().user.canMaintain, false);
    actor.roleCodes = ['hr_directory_manager'];
    level = 'none';
    await request(session, 403);
    level = 'read';
    const data = (await request(session, 200, { ...browser, ...delegated })).json();
    assert.equal(data.user.canMaintain, false);
    assert.match(data.csrfToken, /^[a-f0-9]{64}$/);
    const valid = { ...delegated, 'x-csrf-token': data.csrfToken };
    await request('/api/directory/v1', 200);
    await request(contacts, 403);
    await request(session + '/login', 403, valid, {});
    await request(session + '/logout', 403, valid, {});
    assert.equal((await request(preview, 403, valid, {})).json().code, 'DIRECTORY_ACCESS_DENIED');
    level = 'maintain';
    const snapshot = (await request(contacts, 200)).json();
    await request(preview, 403, delegated, {});
    await request(preview, 403, { ...valid, [header]: other }, {});
    await request(preview, 403, { ...valid, origin: 'http://invalid.localhost' }, {});
    await request(preview, 200, valid, {
      entity: 'person',
      operation: 'update',
      id: subjectId,
      reason: '隔离调岗验证',
      values: { current_department_id: '2', job_title: '新岗位' },
      record_transfer: true,
      expected_snapshot_hash: snapshot.snapshot_hash,
    });
    revokeAt = reads + 2;
    await request(contacts, 403);
    await request(session, 403);
    await request('/api/research-attendance/directory', 403);
    assert((await request(session, 200, browser)).json().user.canMaintain);
    console.log('DIRECTORY_PORTAL_SESSION_PASS');
    if (process.argv.includes('--edge'))
      await checkDesktop(
        await listen((req, res) => {
          req.headers[header] = member;
          app(req, res);
        })
      );
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    store.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
