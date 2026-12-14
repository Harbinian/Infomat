// Only the Vite build is supplied from the isolated output. Login, sessions,
// all protected reads and downloads use the running isolated MySQL pair.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pages } = require('../mdm-platform/shared/browserProtocol');

const { buffer } = require('node:stream/consumers');
const { Workbook } = require('node:module').createRequire(resolve(__dirname, '../mdm-platform/package.json'))(
  'exceljs'
);

async function rows(bytes) {
  const book = new Workbook();
  await book.xlsx.load(bytes);
  assert.equal(book.worksheets.length, 1);
  return book.worksheets[0]
    .getSheetValues()
    .slice(1)
    .map((row) => row.slice(1));
}
async function checkEdge(runtime, password, revoke, fixtureLogin, viewerPassword) {
  const checks = [];
  async function read(page, url, status = 200) {
    const res = await page.request.get(url, { maxRedirects: 0 });
    assert.equal(res.status(), status, new URL(url).pathname);
    checks.push({ path: new URL(url).pathname, status });
    return res;
  }
  async function contents(file) {
    assert.equal(await file.failure(), null);
    return buffer(await file.createReadStream());
  }

  const root = resolve(__dirname, '../../artifacts');
  mkdirSync(root, { recursive: true });
  const evidence = mkdtempSync(join(root, 'paired-workspace-'));
  const dist = join(evidence, 'mdm-ui');
  const frontend = resolve(__dirname, '../mdm-platform/frontend');
  execFileSync(
    process.execPath,
    [join(frontend, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist],
    { cwd: frontend, windowsHide: true, stdio: 'pipe', timeout: 90000 }
  );
  const instance = await chromium.launchServer({
    channel: 'msedge',
    headless: true,
    host: '127.0.0.1',
    port: 0,
  });
  let browser;
  const dimensions = [],
    errors = [];
  const { master, directory } = runtime;
  console.log('PAIRED_EDGE_EVIDENCE', evidence);
  try {
    browser = await chromium.connect(instance.wsEndpoint());
    async function desktop() {
      const context = await browser.newContext({
        viewport: { width: 1699, height: 828 },
        deviceScaleFactor: 1,
        acceptDownloads: true,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', (error) => errors.push(error.name));
      page.on('response', (res) => {
        if (res.status() >= 500) errors.push(new URL(res.url()).pathname);
      });
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (![master, directory].includes(url.origin)) return route.abort();
        if (url.origin === master && pages.some((v) => v.href === url.pathname))
          return route.fulfill({ path: join(dist, 'index.html') });
        if (url.origin === master && /^\/app\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname))
          return route.fulfill({ path: join(dist, url.pathname.slice(5)) });
        return route.continue();
      });
      return page;
    }
    async function capture(page, name) {
      const metrics = await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        scale: visualViewport.scale,
        excess: document.documentElement.scrollWidth - innerWidth,
        missingTokens: !getComputedStyle(document.documentElement).getPropertyValue('--ui-primary'),
      }));
      assert.deepEqual(metrics, {
        width: 1699,
        height: 828,
        dpr: 1,
        scale: 1,
        excess: 0,
        missingTokens: false,
      });
      dimensions.push({ name, ...metrics });
      await page.screenshot({ path: join(evidence, name + '.png') });
    }
    async function login(page, url, loginName) {
      await page.goto(url);
      await page
        .getByLabel(/工号|登录名/)
        .first()
        .fill(loginName);
      await page.locator('input[type=password]').fill(loginName === fixtureLogin ? password : viewerPassword);
      await page.getByRole('button', { name: '登录', exact: true }).click();
    }
    const hr = await desktop();
    await login(hr, directory + '/org-tree', fixtureLogin);
    const office = hr.locator('[data-entity=office]');
    await office.click();
    assert.equal(await hr.locator('#edit-code').inputValue(), 'ROOM');
    await capture(hr, 'organization');
    await hr.locator('#search').fill('ROOM');
    assert.equal(await hr.locator('#records button').count(), 3);
    await hr.locator('#edit-name').fill('未保存调整');
    hr.once('dialog', (dialog) => dialog.dismiss());
    await hr.locator('#add').click();
    assert.equal(await hr.locator('#edit-name').inputValue(), '未保存调整');
    hr.once('dialog', (dialog) => dialog.accept());
    await hr.locator('#add').click();
    assert.equal(await hr.locator('#editor-title').textContent(), '新增部门');
    await hr.locator('#add-office').click();
    assert.equal(await hr.locator('#editor-title').textContent(), '新增办公室');
    await hr.goto(directory + '/employees/transfer');
    await hr.locator('#records button').filter({ hasText: '合成员工' }).click();
    assert.equal(await hr.locator('#save').textContent(), '保存调岗');
    await hr.locator('#show-transfer-history').click();
    await hr.locator('#transfer-record-rows tr').first().waitFor();
    assert.equal(await hr.locator('#transfer-record-rows tr').count(), 3);
    const transferUrl = directory + '/api/directory/transfers/export';
    const personUrl = transferUrl + '?person_id=9007199254741001';
    const historyUrl = directory + '/api/directory/persons/9007199254741001/transfers';
    const transfers = (await (await read(hr, historyUrl)).json()).rows;
    assert.equal(transfers.length, 3);
    assert.equal(transfers.filter((x) => x.mode === 'historical').length, 1);
    for (const selector of ['#export-person-transfers', '#export-transfers']) {
      const [file] = await Promise.all([hr.waitForEvent('download'), hr.locator(selector).click()]);
      assert.equal(await file.failure(), null);
      assert.match(file.suggestedFilename(), /\.xlsx$/);
      const sheet = await rows(await contents(file));
      const api = await read(hr, selector === '#export-transfers' ? transferUrl : personUrl);
      assert.deepEqual(sheet, await rows(await api.body()));
      const [headers, ...data] = sheet;
      const all = selector === '#export-transfers';
      assert.equal(data.length, all ? 4 : 3);
      const signature = data.map((row) =>
        [
          row[headers.indexOf('工号')],
          row[headers.indexOf('登记方式')],
          row[headers.indexOf('调岗原因')],
        ].join('/')
      );
      const expected = [
        'TEST01/单条办理/隔离调岗核对',
        'TEST01/批量办理/隔离批量调岗',
        'TEST01/历史补录/历史调岗补录',
      ];
      if (all) expected.push('READ01/历史补录/其他员工历史补录');
      assert.deepEqual(signature.sort(), expected.sort());
      checks.push({ selector, rows: data.length, matched: true });
    }
    await capture(hr, 'transfer');
    for (const kind of ['transfer_apply', 'transfer_history']) {
      await hr.locator('#transfer-nav').click();
      await hr.locator('[data-transfer-import=' + kind + ']').click();
      assert.equal(await hr.locator('#batch-kind').inputValue(), kind);
      assert.equal(
        await hr.locator('#batch-template').getAttribute('href'),
        '/api/directory/import/template?kind=' + kind
      );
      await capture(hr, kind);
    }
    await hr.goto(directory + '/audit');
    await hr.locator('#audit-records button').first().click();
    await hr.locator('#audit-detail dl').waitFor();
    await capture(hr, 'audit');
    await hr.goto(directory + '/tools/rd-hours');
    await hr.waitForURL(directory + '/research-attendance/');
    await hr.getByRole('heading', { name: '研发工时统计' }).waitFor();
    await login(hr, master + '/app/inventory', fixtureLogin);
    await hr.getByRole('button', { name: '新建存货' }).waitFor();
    await capture(hr, 'inventory');
    const viewer = await desktop();
    await login(viewer, directory + '/employees/transfer', 'READ01');
    await viewer.locator('#workspace-status[data-error=true]').waitFor();
    assert.equal(await viewer.locator('#transfer-nav').isVisible(), false);
    for (const url of [
      historyUrl,
      personUrl,
      transferUrl,
      directory + '/api/directory/audit?kind=roster',
      directory + '/api/directory/v1?include_contacts=true',
    ])
      await read(viewer, url, 403);
    await viewer.goto(directory + '/org-tree');
    await viewer.locator('[data-entity=office]').click();
    assert.equal(await viewer.locator('#edit-name').isDisabled(), true);
    assert.equal(await viewer.locator('#add-office').isVisible(), false);
    await login(viewer, master + '/app/permissions', 'READ01');
    await viewer.getByRole('heading', { name: '本人当前权限' }).waitFor();
    assert.equal(await viewer.locator('.matrix tbody tr').count(), 10);
    assert.equal(await viewer.locator('nav a[href="/app/permissions"]').count(), 0);
    assert.equal(await viewer.locator('nav a[href="/app/inventory"]').count(), 0);
    await capture(viewer, 'permissions');
    await viewer.goto(master + '/app/workbench');
    await viewer.getByRole('heading', { name: '平台职责矩阵' }).waitFor();
    await capture(viewer, 'workbench');
    await viewer.getByRole('link', { name: '查看已发布版本' }).click();
    await viewer.getByRole('button', { name: '下载完整名录表格' }).waitFor();
    await capture(viewer, 'editions');
    const [download] = await Promise.all([
      viewer.waitForEvent('download'),
      viewer.getByRole('button', { name: '下载完整名录表格' }).click(),
    ]);
    assert.equal(await download.failure(), null);
    assert.match(download.suggestedFilename(), /\.xlsx$/);
    const base = master + '/api/master/editions';
    const current = await (await read(viewer, base + '/employees/current/download?format=json')).json();
    const sheet = await rows(await contents(download));
    assert.deepEqual(sheet, [current.headers, ...current.rows]);
    assert.equal(current.rows.length, 3);
    assert.equal(current.rows.find((r) => r[0] === 'TEST01')[2], '示例技术部');
    const versions = (await (await read(viewer, base + '?category=employees')).json()).rows;
    assert.equal(versions.length, 2);
    const prior = viewer.locator('table[aria-label="已发布记录"] tbody tr').nth(1);
    const [historyFile] = await Promise.all([
      viewer.waitForEvent('download'),
      prior.getByRole('button', { name: '下载数据文件' }).click(),
    ]);
    assert.equal(await historyFile.failure(), null);
    assert.match(historyFile.suggestedFilename(), /\.json$/);
    const historical = JSON.parse((await contents(historyFile)).toString('utf8').replace(/^\uFEFF/, ''));
    assert.deepEqual(
      historical,
      await (await read(viewer, base + '/' + versions[1].id + '/download?format=json')).json()
    );
    assert.equal(historical.rows.length, 1);
    assert.equal(historical.rows[0][2], '示例研发组');
    checks.push({ currentRows: current.rows.length, priorRows: historical.rows.length, matched: true });
    await prior.getByRole('button', { name: '查看' }).click();
    await viewer.locator('table[aria-label="版本内容"]').getByText('示例研发组', { exact: true }).waitFor();
    await capture(viewer, 'edition-history');
    await viewer.goto(master + '/app/inventory');
    await viewer.getByText('当前账号无权访问该页面。', { exact: true }).waitFor();
    await revoke();
    await read(viewer, base + '/employees/current/download?format=xlsx', 403);
    for (const version of versions)
      await read(viewer, base + '/' + version.id + '/download?format=json', 404);
    await read(viewer, directory + '/api/directory/v1');
    await read(hr, transferUrl, 401);
    await read(hr, historyUrl, 401);
    await viewer.goto(master + '/app/editions');
    await viewer.getByText('当前账号尚未获得类别领取权。', { exact: true }).waitFor();
    assert.equal(await viewer.getByRole('button', { name: '下载完整名录表格' }).count(), 0);
    assert.equal(await viewer.getByText('示例研发组', { exact: true }).count(), 0);
    await capture(viewer, 'revoked');
    assert.deepEqual(errors, []);
    writeFileSync(
      join(evidence, 'checks.json'),
      JSON.stringify({ version: browser.version(), dimensions, errors, checks }, null, 2)
    );
    console.log('PAIRED_EDGE_PASS', dimensions.length);
  } finally {
    const worker = instance.process();
    // Some Windows Edge builds keep the isolated profile alive after the
    // last page closes. Only terminate this launch's own child handle.
    const deadline = setTimeout(() => {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    }, 8000);
    try {
      for (const context of browser?.contexts() || []) await context.close().catch(() => {});
      await browser?.close().catch(() => {});
      await instance.close();
    } finally {
      clearTimeout(deadline);
    }
  }
}

module.exports = { checkEdge };
