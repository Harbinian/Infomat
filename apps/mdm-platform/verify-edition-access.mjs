// Isolated UI + real account/edition GET handlers. Everything behind authentication
// and the database connection boundary is synthetic. No application startup.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Excel from 'exceljs';
import frontend from './server/frontend.js';
import accounts from './server/routes/enterpriseAccounts.js';
import editions from './server/routes/enterpriseEditions.js';

const require = createRequire(import.meta.url);
const client = fileURLToPath(new URL('./frontend/', import.meta.url));
const frontendRequire = createRequire(join(client, 'package.json'));
const root = fileURLToPath(new URL('../../artifacts/mdm-platform/', import.meta.url));
await mkdir(root, { recursive: true });
const work = await mkdtemp(join(root, 'edition-access-'));
const dist = join(work, 'dist');
const { build } = frontendRequire('vite');
await build({
  root: client,
  base: '/app/',
  configFile: false,
  envFile: false,
  publicDir: false,
  cacheDir: join(work, 'cache'),
  plugins: [frontendRequire('@vitejs/plugin-react').default()],
  build: { outDir: dist, emptyOutDir: false, minify: false },
  logLevel: 'error',
});
function playwright() {
  if (process.env.PLAYWRIGHT_MODULE) return require(process.env.PLAYWRIGHT_MODULE);
  try {
    return require('playwright');
  } catch {
    if (!process.env.APPDATA) throw Error('Set PLAYWRIGHT_MODULE to the installed Playwright entry.');
    return require(join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
  }
}
const { chromium } = playwright();
const failures = [],
  screenshots = [],
  checks = [],
  downloads = [],
  focusEvents = [];
const account = { personId: '51', accountId: '71', authVersion: '1' };
const env = { ENTERPRISE_SUPERVISOR_PERSON_ID: account.personId };
const objectId = '00000000-0000-4000-8000-000000000099',
  fileKey = 'file_' + objectId;
const grants = new Set(['employees', fileKey]);
const currentEmployee = ['F-001', '合成员工', '合成部门', '在职'];
const history = [];
function publish(id, category, objectKey, title, version, label) {
  history.unshift({
    id,
    category,
    objectKey,
    title,
    version,
    publishedAt: '2026-01-02T00:00:00Z',
    rowCount: 1,
    content_json: { headers: ['合成值'], rows: [[label]] },
  });
}
publish('emp-old', 'employees', 'directory', '原整版', 1, '合成历史整版');
publish('emp-change', 'employees', 'change:event', '员工变更记录', 1, '合成变更记录');
publish('file-one', fileKey, objectId, '停用来源演练', 1, '合成文件存档');
publish('stock-one', 'inventory', 'M-001', '合成存货', 1, '首版内容');
publish('stock-two', 'inventory', 'M-001', '合成存货', 2, '次版内容');
let sourceEnabled = false;
const db = {
  async beginTransaction() {},
  async commit() {},
  async rollback() {},
  release() {},
  async query(sql) {
    if (sql === 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED') return [];
    throw Error('Unexpected connection operation');
  },
  async execute(sql, params = []) {
    if (!sql.startsWith('SELECT ')) throw Error('Read-only fixture');
    if (sql.includes('FROM user_accounts a JOIN')) {
      assert.deepEqual(params, [account.accountId, account.personId]);
      return [
        [
          {
            account_status: 'active',
            person_status: 'active',
            must_change_password: false,
            auth_version: '1',
            employment_status: 'active',
          },
        ],
      ];
    }
    if (sql.includes('FROM enterprise_category_grants')) {
      assert.deepEqual(params, [account.accountId]);
      return [[...grants].map((category_key) => ({ category_key }))];
    }
    if (sql.includes('FROM enterprise_file_categories')) {
      return [
        sourceEnabled
          ? [
              {
                objectId,
                label: '停用来源演练',
                keyHeader: '合成值',
                sourceBasis: '隔离演练',
                publisherPersonIds: [account.personId],
              },
            ]
          : [],
      ];
    }
    if (sql.includes('FROM enterprise_registry r WHERE r.record_id IN')) {
      return [params.includes(objectId) ? [{ record_id: objectId, label: '停用来源演练' }] : []];
    }
    if (sql.includes('FROM enterprise_employee_sync')) return [[{ syncedAt: '2026-01-01T00:00:00Z' }]];
    if (sql.includes('FROM enterprise_employee_current')) return [[{ values_json: currentEmployee }]];
    if (sql.startsWith('SELECT id FROM enterprise_editions')) {
      const [category, key, version] = params;
      return [
        history
          .filter((row) => row.category === category && row.objectKey === key && row.version === version)
          .map(({ id }) => ({ id })),
      ];
    }
    if (sql.includes('FROM enterprise_editions') && sql.includes('WHERE id=? AND category_key IN')) {
      return [history.filter((row) => row.id === params[0] && params.slice(1).includes(row.category))];
    }
    if (sql.includes('FROM enterprise_editions WHERE category_key IN')) {
      return [
        history
          .filter((row) => params.includes(row.category))
          .map(({ content_json: _content, ...row }) => row),
      ];
    }
    throw Error('Unexpected read');
  },
};
const settings = {
  env,
  pool: {
    async getConnection() {
      return db;
    },
  },
  authenticate(req, res, next) {
    req.session = { ...account };
    next();
  },
};
const app = express();
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    failures.push('Unexpected write');
    return res.sendStatus(405);
  }
  res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/org/session', (_req, res) => res.json({ authenticated: true }));
app.get('/api/org/me', (_req, res) => res.json({ personName: '合成账号', personId: account.personId }));
app.get('/api/org/me/password-status', (_req, res) => res.json({ is_default_password: false }));
app.use('/api/master/accounts', accounts.createEnterpriseAccountsRouter(settings));
app.use('/api/master/editions', editions.createEditionRouter(settings));
app.use('/app', frontend.frontendRouter(dist));
app.use(frontend.publicEntryRouter());
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let edge, browser, page, stage;
try {
  edge = await chromium.launchServer({
    host: '127.0.0.1',
    port: 0,
    channel: 'msedge',
    headless: true,
    args: ['--disable-background-networking', '--disable-component-update'],
  });
  browser = await chromium.connect(edge.wsEndpoint());
  const context = await browser.newContext({
    viewport: { width: 1699, height: 828 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(5000);
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      failures.push('Unexpected origin');
      return route.abort();
    }
    return route.continue();
  });
  const background = await context.newPage();
  page = await context.newPage();
  // Playwright normally forces every tab to report itself focused.
  const controls = await context.newCDPSession(page);
  await controls.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 500) failures.push(response.status() + ' ' + new URL(response.url()).pathname);
  });
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const text = (name) => page.getByText(name, { exact: true }).first();
  const table = page.getByRole('table', { name: '已发布记录' });
  const detail = page.getByRole('table', { name: '版本内容' });
  const rows = table.locator('tbody tr');
  const row = (label) => rows.filter({ hasText: label }).first();
  const select = page.getByRole('combobox', { name: '主数据类别' });
  const published = '/api/master/editions';
  async function capture(name) {
    assert.deepEqual(
      await page.evaluate(() => [
        innerWidth,
        innerHeight,
        devicePixelRatio,
        visualViewport.scale,
        document.documentElement.scrollWidth - innerWidth,
      ]),
      [1699, 828, 1, 1, 0]
    );
    await page.screenshot({ path: join(work, name + '.png') });
    screenshots.push(name);
  }
  async function focus() {
    await background.bringToFront();
    await page.waitForFunction(() => !document.hasFocus(), null, { polling: 100 });
    const ready = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/master/accounts/me' && res.status() === 200
    );
    await page.bringToFront();
    await ready;
    assert(await page.evaluate(() => document.hasFocus()));
    focusEvents.push('edge');
  }
  async function save(control, name) {
    const [file] = await Promise.all([page.waitForEvent('download'), control.click()]);
    assert.equal(await file.failure(), null);
    const out = join(work, name);
    await file.saveAs(out);
    return readFile(out);
  }
  async function rejected(path, status) {
    const code = await page.evaluate(async (url) => (await fetch(url)).status, published + path);
    assert.equal(code, status, path);
    checks.push({ path, status });
  }
  stage = 'workbench aliases';
  for (const path of ['/app/', '/app/workbench', '/app/permissions']) {
    await page.goto(origin + path);
    await text('本人当前权限').waitFor();
    await page.getByRole('table', { name: '平台职责矩阵' }).waitFor();
    assert.equal(await page.locator('nav [aria-current=page]').textContent(), '工作台与权限');
    assert.match(await page.locator('.facts').innerText(), /主数据类别领取授权/);
    assert.match(await page.locator('.facts').innerText(), /员工名录、停用来源演练/);
    assert.equal(page.url(), origin + path);
    checks.push(path);
  }
  await capture('permissions');
  await page.getByRole('link', { name: '查看已发布版本' }).click();
  await row('员工变更记录').waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await row('合成存货').count(), 0);
  stage = 'current and historic downloads';
  const current = JSON.parse(await save(button('下载完整名录数据文件'), 'current.json'));
  assert.deepEqual(current.rows, [currentEmployee]);
  const old = JSON.parse(await save(button('下载数据文件', row('历史整版')), 'old.json'));
  assert.deepEqual(old.rows, [['合成历史整版']]);
  const file = JSON.parse(await save(button('下载数据文件', row('停用来源演练')), 'retired.json'));
  assert.equal(file.category, fileKey);
  await rejected('/stock-one/download?format=json', 404);
  await rejected('?category=inventory', 403);
  stage = 'new grants and changed duties';
  env.ENTERPRISE_SUPERVISOR_PERSON_ID = '';
  env.ENTERPRISE_ERP_MAPPING_PERSON_IDS = account.personId;
  grants.add('inventory');
  await focus();
  await page.locator('nav a[href="/app/inventory"]').waitFor();
  assert.equal(await page.locator('nav a[href="/app/accounts"]').count(), 0);
  await row('合成存货').waitFor();
  assert.equal(await rows.count(), 5);
  await button('查看', row('合成存货')).click();
  await detail.getByText('次版内容').waitFor();
  await button('查看上一版本').click();
  await detail.getByText('首版内容').waitFor();
  const book = new Excel.Workbook();
  await book.xlsx.load(await save(button('下载表格', row('合成存货')), 'stock.xlsx'));
  assert.equal(book.worksheets[0].getCell('A2').value, '次版内容');
  await capture('history');
  stage = 'revoke only inventory';
  const authorized = Promise.withResolvers(),
    release = Promise.withResolvers();
  await page.route(
    '**/stock-two/download?format=json',
    async (route) => {
      const response = await route.fetch();
      authorized.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 }
  );
  try {
    await button('下载数据文件', row('合成存货')).click();
    assert.equal(
      await Promise.race([
        authorized.promise,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]),
      200
    );
    grants.delete('inventory');
    await focus();
    await row('合成存货').waitFor({ state: 'detached' });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some(
        (node) => node.textContent === '下载完整名录数据文件' && !node.disabled
      )
    );
  } finally {
    release.resolve();
  }
  checks.push('authorized-download-cancelled-on-revocation');
  assert.equal(await detail.count(), 0);
  assert.equal(await rows.count(), 3);
  await rejected('/stock-one', 404);
  await rejected('/stock-two/download?format=xlsx', 404);
  stage = 'regrant with a newer edition';
  publish('stock-three', 'inventory', 'M-001', '合成存货', 3, '第三版内容');
  grants.add('inventory');
  await focus();
  await row('第 3 版').waitFor();
  assert.equal(await detail.count(), 0);
  assert.equal(await rows.count(), 6);
  await button('查看', row('第 3 版')).click();
  await detail.getByText('第三版内容').waitFor();
  for (const earlier of ['次版内容', '首版内容']) {
    await button('查看上一版本').click();
    await detail.getByText(earlier).waitFor();
  }
  assert.equal(await button('查看上一版本').count(), 0);
  checks.push('history-3-2-1-after-regrant');
  await select.selectOption('employees');
  await row('历史整版').waitFor();
  assert.equal(await rows.count(), 2);
  await button('查看', row('历史整版')).click();
  await detail.getByText('合成历史整版').waitFor();
  env.ENTERPRISE_ERP_MAPPING_PERSON_IDS = '';
  await focus();
  await page.locator('nav a[href="/app/inventory"]').waitFor({ state: 'detached' });
  assert.equal(await select.inputValue(), 'employees');
  assert(await detail.getByText('合成历史整版').isVisible());
  checks.push('unrelated-role-preserves-filter-and-detail');
  stage = 'revoke selected category';
  grants.delete('employees');
  await focus();
  await row('停用来源演练').waitFor();
  assert.equal(await select.inputValue(), '');
  assert.equal(await detail.count(), 0);
  assert.equal(await button('下载完整名录数据文件').count(), 0);
  assert.equal(await row('员工变更记录').count(), 0);
  await rejected('/employees/current/download?format=json', 403);
  await rejected('/emp-old/download?format=xlsx', 404);
  await capture('revoked');
  stage = 'duties alone do not grant download rights';
  grants.clear();
  env.ENTERPRISE_SUPERVISOR_PERSON_ID = account.personId;
  await focus();
  await text('当前账号尚未获得类别领取权。').waitFor();
  assert.equal(await page.getByRole('button', { name: /下载/ }).count(), 0);
  await rejected('/file-one/download?format=json', 404);
  await capture('no-grants');
  assert.equal(downloads.length, 4);
  stage = 'independent file publisher duty';
  sourceEnabled = true;
  await focus();
  await text('从文件发布主数据').waitFor();
  assert.equal(await page.getByRole('button', { name: /下载/ }).count(), 0);
  const upload = page.locator('input[type=file]');
  const publishButton = button('核对标识与差异');
  await page.getByRole('combobox', { name: '发布类别' }).selectOption(fileKey);
  await upload.setInputFiles({
    name: 'fixture.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('合成值\nF-1\n'),
  });
  assert(await publishButton.isEnabled());
  sourceEnabled = false;
  await focus();
  await button('放弃所选文件').waitFor();
  assert(await publishButton.isDisabled());
  assert.equal(await upload.evaluate((node) => node.files[0].name), 'fixture.csv');
  await capture('publisher-paused');
  sourceEnabled = true;
  await focus();
  await button('放弃所选文件').waitFor({ state: 'detached' });
  assert(await publishButton.isEnabled());
  assert.equal(await upload.evaluate((node) => node.files[0].name), 'fixture.csv');
  sourceEnabled = false;
  await button('刷新').click();
  await button('放弃所选文件').click();
  await text('从文件发布主数据').waitFor({ state: 'detached' });
  checks.push('publisher-without-download-access');
  checks.push('unsubmitted-file-kept-until-discarded');
  await page.goBack();
  await text('本人当前权限').waitFor();
  assert.match(await page.locator('.facts').innerText(), /尚未获得类别领取权/);
  assert.equal(new URL(page.url()).pathname, '/app/permissions');
  stage = 'workbench focus and protected direct entries';
  env.ENTERPRISE_SUPERVISOR_PERSON_ID = '';
  env.ENTERPRISE_ERP_MAPPING_PERSON_IDS = '';
  grants.add('employees');
  await focus();
  await page.locator('.facts').filter({ hasText: '暂无专项办理权限' }).waitFor();
  assert.match(await page.locator('.facts').innerText(), /员工名录/);
  for (const key of ['inventory', 'accounts']) {
    assert.equal(await page.locator('nav a[href="/app/' + key + '"]').count(), 0);
  }
  await capture('workbench-current');
  for (const key of ['inventory', 'accounts']) {
    await page.goto(origin + '/app/' + key);
    await text('当前账号无权访问该页面。').waitFor();
    checks.push('denied-/app/' + key);
  }
  assert.equal(downloads.length, 4);
  assert.deepEqual(failures, []);
  const result = {
    edge: browser.version(),
    viewport: [1699, 828],
    scale: 1,
    scope: 'loopback-synthetic',
    screenshots,
    checks,
    downloads,
    focusEvents,
  };
  await writeFile(join(work, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('PASS', work, JSON.stringify(result));
} catch (error) {
  console.error(work, stage, failures, page ? (await page.locator('main').innerText()).slice(0, 150) : '');
  throw error;
} finally {
  await browser?.close();
  await edge?.kill();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
