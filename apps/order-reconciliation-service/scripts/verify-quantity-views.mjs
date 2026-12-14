import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Hold one real, already parsed response. Cancelling the network request at this
// point cannot conceal a stale response overwriting the newer selection.
async function holdResponse(page, path, trigger) {
  await page.evaluate((path) => {
    const original = Response.prototype.json;
    const latch = { ready: false };
    (window.fixtureLatches ??= {})[path] = latch;
    const released = new Promise((resolve) => {
      latch.release = resolve;
    });
    Response.prototype.json = async function () {
      if (new URL(this.url).pathname !== path) return original.call(this);
      Response.prototype.json = original;
      const value = await original.call(this);
      latch.ready = true;
      await released;
      return value;
    };
  }, path);
  await trigger();
  await page.waitForFunction((key) => window.fixtureLatches[key].ready, path);
  return () =>
    page.evaluate(async (key) => {
      window.fixtureLatches[key].release();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      delete window.fixtureLatches[key];
    }, path);
}

async function csv(page, link, filename, rows) {
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  assert.equal(download.suggestedFilename(), filename);
  const bytes = await readFile(await download.path(), 'utf8');
  assert.deepEqual(
    bytes
      .replace(/^\uFEFF/, '')
      .trimEnd()
      .split(/\r?\n/),
    rows,
    filename
  );
  return { filename, rows: rows.length - 1 };
}

export async function verifyQuantityViews(page, f, capture) {
  const exportsVerified = [],
    rejected = [],
    delayed = [];
  async function pause(path, trigger) {
    const resume = await holdResponse(page, path, trigger);
    return async () => {
      await resume();
      delayed.push(path);
    };
  }
  const url = () => new URL(page.url());
  const batch = (id) => page.selectOption('#batch-select', id);
  const rows = page.locator('#rows');
  const link = page.locator('#export');
  const ready = () => page.waitForSelector('#export[aria-disabled="false"][href]');
  async function disabled() {
    assert.equal(await link.getAttribute('aria-disabled'), 'true');
    assert.equal(await link.getAttribute('href'), null);
  }
  async function orders(batchId, ids) {
    await ready();
    const applied = new URL(await link.getAttribute('href'), f.base);
    assert.equal(url().pathname, '/quantity-review');
    assert.equal(url().searchParams.get('view'), 'orders');
    assert.equal(url().searchParams.get('batch'), batchId);
    assert.equal(await page.inputValue('#batch-select'), batchId);
    const params = url().searchParams;
    params.delete('view');
    assert.equal(applied.searchParams.toString(), params.toString());
    exportsVerified.push(
      await csv(page, link, 'order-checks-' + batchId + '.csv', [
        '"销售订单","生产订单","核查物料"',
        ...ids.map((id) => `"SO-${id}","MO-${id}","测试物料"`),
      ])
    );
  }
  async function summary(batchId, code, kind) {
    await page.waitForSelector('#review-rows a');
    assert.equal(url().searchParams.get('batch'), batchId);
    assert.equal(await page.inputValue('#batch-select'), batchId);
    assert.match(await page.innerText('#sample-list'), new RegExp('SO-' + code));
    const anchor = page.locator('#review-rows a[href*="kind=' + kind + '&"]');
    const target = new URL(await anchor.getAttribute('href'), f.base);
    assert.equal(target.searchParams.get('batch'), batchId);
    exportsVerified.push(
      await csv(page, anchor, `quantity-review-${batchId === 'legacy' ? '' : batchId + '-'}${kind}.csv`, [
        '销售订单,生产订单,类型',
        `SO-${code},MO-${code},${kind}`,
      ])
    );
  }

  await page.goto(f.base + '/order-checks?batch=fixtureA&salesOrder=SO-A');
  await orders('fixtureA', ['A']);
  for (const [selector, draft, original] of [
    ['#sales-order', 'SO-B', 'SO-A'],
    ['#production-order', 'MO-A', ''],
    ['#classification', 'pending_evidence', 'all'],
  ]) {
    const change = (value) =>
      selector === '#classification' ? page.selectOption(selector, value) : page.fill(selector, value);
    await change(draft);
    await disabled();
    assert.match(await page.innerText('#result-count'), /条件已修改/);
    await change(original);
    await ready();
    assert.doesNotMatch(await page.innerText('#result-count'), /条件已修改/);
  }
  const pendingRows = await pause('/api/order-checks', () => page.click('#retry'));
  await page.fill('#sales-order', 'SO-B');
  await pendingRows();
  await disabled();
  assert.match(await rows.innerText(), /SO-A/);
  assert.match(await page.innerText('#result-count'), /条件已修改/);
  await page.fill('#sales-order', 'SO-A');
  await ready();
  const oldDetail = await pause('/api/order-checks/detail', () => page.click('#rows button'));
  await page.keyboard.press('Escape');
  const oldRows = await pause('/api/order-checks', () => page.click('#retry'));
  await disabled();
  await page.fill('#sales-order', 'SO-B');
  await page.click('#search');
  await ready();
  await oldRows();
  assert.equal(await rows.locator('button').count(), 1);
  assert.match(await rows.innerText(), /SO-B/);
  await page.click('#rows button');
  await page.waitForSelector('.check-detail-block');
  await oldDetail();
  assert.match(await page.innerText('#detail-content'), /MO-B/);
  assert.doesNotMatch(await page.innerText('#detail-content'), /MO-A/);
  await page.keyboard.press('Escape');
  await orders('fixtureA', ['B']);
  await page.fill('#production-order', 'MO-A');
  await page.click('#search');
  await orders('fixtureA', []);
  assert.equal(await rows.locator('button').count(), 0);
  await page.click('#clear');
  await ready();

  const oldReview = await pause('/api/order-checks/review', () => batch('fixtureB'));
  await disabled();
  assert.equal(await rows.locator('button').count(), 0);
  assert.match(await page.innerText('#read-window'), /正在读取/);
  await batch('archived');
  await page.waitForSelector('#unavailable');
  await oldReview();
  await disabled();
  assert.equal(await page.isVisible('#metrics'), false);
  assert.equal(await rows.locator('button').count(), 0);
  assert.match(await page.innerText('#result-count'), /未开展/);
  await batch('fixtureA');
  await orders('fixtureA', ['A', 'B']);
  await page.goto(
    f.base +
      '/quantity-review?view=orders&batch=fixtureB&classification=pending_evidence&salesOrder=SO-X&productionOrder=MO-X&pageSize=20&page=2'
  );
  await ready();
  assert.equal(await rows.locator('button').count(), 1);
  assert.match(await rows.innerText(), /SO-X21/);
  const all = Array.from({ length: 21 }, (_, i) => 'X' + String(i + 1).padStart(2, '0'));
  await orders('fixtureB', all);
  const applied = url().href;
  await capture('orders-last-page');
  await page.click('#summary-link');
  await summary('fixtureB', 'X00', 'bom');
  await page.click('#checks-link');
  await ready();
  assert.equal(url().href, applied);
  await page.click('#prev');
  await ready();
  assert.equal(await rows.locator('button').count(), 20);
  await orders('fixtureB', all);

  await page.goto(f.base + '/quantity-review?batch=fixtureA');
  await summary('fixtureA', 'A', 'sales');
  const oldSummary = await pause('/api/quantity-review', () => page.click('#retry'));
  assert.equal(await page.locator('#review-rows a').count(), 0);
  await batch('fixtureB');
  await page.waitForSelector('#review-rows a');
  await oldSummary();
  await summary('fixtureB', 'X00', 'sales');
  await batch('archived');
  await page.waitForFunction(() => document.getElementById('read-window').textContent.includes('未采集'));
  assert.equal(await page.locator('#review-rows a,#sample-list a').count(), 0);
  assert.equal(await page.isVisible('#review-content'), false);
  await batch('legacy');
  await summary('legacy', 'HIST', 'sales');
  assert.equal(await page.getAttribute('#checks-link', 'href'), null);
  assert.equal(await page.locator('#sample-list a').count(), 0);
  assert.equal(await page.isVisible('#order-drilldown'), false);
  await capture('standalone-history');
  for (const path of [
    '/api/order-checks/export?batch=archived',
    '/api/quantity-review/export?kind=bom&batch=archived',
  ]) {
    const reply = await page.request.get(f.base + path);
    assert.equal(reply.status(), 409, path);
    rejected.push({ path, status: reply.status() });
  }
  for (const path of ['/ops/', '/ops/api/results', '/api/result-maintenance', '/result-management']) {
    const denied = await page.request.get(f.base + path, {
      headers: { authorization: f.authorization({ roles: ['viewer'] }) },
    });
    assert.equal(denied.status(), 403, path);
    rejected.push({ path, status: denied.status() });
  }
  assert.deepEqual(f.calls, []);
  return { exportsVerified, delayed, rejected, operations: [...f.calls] };
}
