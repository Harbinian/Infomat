import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fixture, readinessRows } from './isolated-orders.mjs';
import { verifyQuantityViews } from './verify-quantity-views.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.ORDER_PLAYWRIGHT_PACKAGE || 'playwright');
const quantityOnly = process.argv.includes('--quantity-only');
const baseOutput = fileURLToPath(new URL('../../../artifacts/orders-ops-isolated/', import.meta.url));
await mkdir(baseOutput, { recursive: true });
const output = quantityOnly ? await mkdtemp(join(baseOutput, 'quantity-')) : baseOutput;
const unexpected = () => assert.fail('Unexpected source read');
const f = await fixture({
  quantityHistory: true,
  sourceReaders: quantityOnly
    ? {
        dataset: unexpected,
        work: unexpected,
        readiness: ({ codes }) => readinessRows(codes),
      }
    : undefined,
});

async function verifyReadiness(page, capture) {
  await page.goto(f.base + '/material-readiness');
  await page.fill('#codes', 'A\nA');
  const [response] = await Promise.all([
    page.waitForResponse(f.base + '/api/material-readiness/check'),
    page.click('#check'),
  ]);
  assert.equal(response.status(), 200);
  const result = await response.json();
  assert.deepEqual([result.inputCount, result.rows.length, result.rows[0].shortage], [2, 1, '0.0000000001']);
  await page.click('#material-view');
  await page.waitForSelector('#table-body tr, #result-table tbody tr');
  assert.match(await page.innerText('#result-table'), /MO-A/);
  await capture('readiness');
  async function download(selector) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
    return buffer(await file.createReadStream());
  }
  const csv = (await download('#export')).toString('utf8').trim().split(/\r?\n/);
  assert.equal(csv.length, 2);
  const cells = csv[1].slice(1, -1).split('","');
  assert.equal(cells.length, 19);
  assert.deepEqual(
    [cells[1], cells[4], ...cells.slice(10, 14)],
    ['A', 'MO-A', '5.0000000001', '5', '5', '0.0000000001']
  );
  const { Workbook } = createRequire(new URL('../../mdm-platform/package.json', import.meta.url))('exceljs');
  const book = new Workbook();
  await book.xlsx.load(await download('#export-xlsx'));
  const sheet = book.getWorksheet('物料明细');
  assert.deepEqual([sheet.rowCount, sheet.columnCount], [2, 19]);
  for (let i = 0; i < 18; i++) {
    const value = sheet.getCell(2, i + 1).value;
    if (typeof value === 'number') assert.equal(value, Number(cells[i]));
    else assert.equal(value ?? '', cells[i]);
  }
  await page.click('#clear');
  for (const selector of ['#export', '#export-xlsx']) assert.ok(await page.isDisabled(selector));
  console.log('PASS readiness detail CSV and Excel, duplicate input, decimal shortage and clear');
}
let browser, context, edge, quantity;
const metrics = [],
  errors = [];
try {
  const profile = join(f.root, '..', 'isolated-edge');
  const app = join(
    process.env['ProgramFiles(x86)'] || process.env.ProgramFiles,
    'Microsoft',
    'Edge',
    'Application',
    'msedge.exe'
  );
  edge = spawn(
    app,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' }
  );
  let port;
  for (let i = 0; i < 120 && !port; i++) {
    await delay(125);
    const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    port = Number(active.split('\n')[0]);
  }
  assert.ok(port > 0);
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 12000 });
  context = await browser.newContext({
    viewport: { width: 1699, height: 828 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error') errors.push(entry.text());
  });
  let admin = false;
  await page.route('**/*', (route) => {
    const request = route.request();
    if (!request.url().startsWith(f.base + '/')) return route.abort();
    const check = request.method() === 'POST' && request.url() === f.base + '/api/material-readiness/check';
    if (!admin && !check && request.method() !== 'GET') throw new Error('Unexpected business mutation');
    return admin
      ? route.continue({ headers: { ...request.headers(), authorization: f.authorization() } })
      : route.continue();
  });
  const capture = async (name) => {
    const data = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      scale: devicePixelRatio,
      zoom: visualViewport.scale,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clipped: [...document.querySelectorAll('nav a,button')]
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.width && (rect.left < 0 || rect.right > innerWidth || el.scrollWidth > el.clientWidth + 1)
          );
        })
        .map((el) => el.textContent.trim()),
    }));
    metrics.push({ name, ...data });
    await page.screenshot({ path: join(output, name + '.png') });
    assert.deepEqual(
      [data.width, data.height, data.scale, data.zoom, data.overflow],
      [1699, 828, 1, 1, 0],
      name
    );
    assert.deepEqual(data.clipped, [], name);
  };
  await page.goto(f.base + '/?batch=fixtureA');
  await page.waitForSelector('#batch-select option[value="fixtureA"]', { state: 'attached' });
  assert.equal(await page.locator('#start-batch,[href*="result-management"],[href*="/ops/"]').count(), 0);
  await capture('orders');
  await page.click('#quantity-link');
  await page.waitForSelector('#review-rows tr');
  await capture('quantity');
  const [summary] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#review-rows a').first().click(),
  ]);
  assert.match(summary.suggestedFilename(), /fixtureA-sales\.csv$/);
  await page.click('#confirmed-link');
  await page.waitForSelector('#rows button');
  assert.match(page.url(), /view=orders/);
  assert.equal(await page.inputValue('#batch-select'), 'fixtureA');
  assert.equal(await page.inputValue('#classification'), 'confirmed_numeric_difference');
  assert.equal(await page.locator('#rows tr').count(), 1);
  await capture('order-detail');
  await page.click('#rows button');
  await page.waitForSelector('.check-detail-block');
  await page.keyboard.press('Escape');
  await page.fill('#sales-order', 'SO-A');
  assert.equal(await page.getAttribute('#export', 'aria-disabled'), 'true');
  await page.click('#search');
  await page.waitForSelector('#export[aria-disabled="false"]');
  const [exported] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.equal(exported.suggestedFilename(), 'order-checks-fixtureA.csv');
  await page.click('#summary-link');
  await page.waitForSelector('#review-rows tr');
  assert.equal(await page.inputValue('#batch-select'), 'fixtureA');
  await page.click('#checks-link');
  await page.waitForSelector('#rows button');
  assert.equal(await page.inputValue('#sales-order'), 'SO-A');
  assert.equal(await page.inputValue('#classification'), 'confirmed_numeric_difference');
  await page.click('#summary-link');
  await page.waitForSelector('#review-rows tr');
  await page.click('#sample-list a');
  await page.waitForSelector('#rows button');
  assert.equal(await page.inputValue('#production-order'), 'MO-A');
  await page.goto(f.base + '/order-checks?batch=fixtureA&salesOrder=SO-B');
  await page.waitForSelector('#rows button');
  assert.match(await page.innerText('#rows'), /SO-B/);
  await page.selectOption('#batch-select', 'archived');
  await page.waitForSelector('#unavailable');
  assert.equal(await page.getAttribute('#export', 'aria-disabled'), 'true');
  await capture('history');
  quantity = await verifyQuantityViews(page, f, capture);
  assert.deepEqual(f.calls, []);
  if (quantityOnly) await verifyReadiness(page, capture);
  if (!quantityOnly) {
    admin = true;
    await page.goto(f.base + '/ops/');
    await page.waitForSelector('#batches button');
    await capture('operations');
    await page.click('#start-batch');
    await page.fill('#confirmation', '错误');
    assert.ok(await page.isDisabled('#confirm-action'));
    await page.fill('#confirmation', '全量盘点');
    await capture('confirmation');
    const [started] = await Promise.all([
      page.waitForResponse((r) => r.url() === f.base + '/ops/api/batches'),
      page.click('#confirm-action'),
    ]);
    assert.equal(started.status(), 202);
    assert.deepEqual(f.calls, ['inventory']);
    await page.waitForSelector('#confirm-dialog', { state: 'hidden' });
    await page.waitForSelector('#start-batch:enabled');
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: browser.version(), captures: metrics.length, output, errors }));
} finally {
  await writeFile(
    join(output, 'verification.json'),
    JSON.stringify({ browser: browser?.version(), metrics, errors, quantity }, null, 2)
  );
  await context?.close();
  await browser?.close();
  if (edge && edge.exitCode === null) {
    edge.kill();
    for (let i = 0; i < 100 && edge.exitCode === null && !edge.signalCode; i++) await delay(100);
    assert.ok(edge.exitCode !== null || edge.signalCode, 'Edge process did not close');
  }
  await f.close();
}
