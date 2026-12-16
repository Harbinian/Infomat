// Disposable Edge instance; no real application, identity, or database is contacted.
import { createPortalServer } from '../server.mjs';
import { visibleCatalog } from '../catalog.mjs';
import { generateKeyPairSync } from 'node:crypto';
import { issueAssertion } from '../shared-kernel.mjs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const root = fileURLToPath(new URL('../../../artifacts/infomat-portal/', import.meta.url));
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, 'desktop-'));
console.log('Evidence', output);
const catalog = JSON.parse(await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8'));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
let unexpected = false;
const server = createPortalServer({
  directoryOnly: true,
  identity: { issuer: 'portal-isolation', key: publicKey },
  statusReader: async () => ({
    scope: 'webpage',
    checkedAt: new Date().toISOString(),
    services: catalog.entries.map((e) => ({
      id: e.legacy_id,
      state: unexpected && e.legacy_id === 'organization-directory' ? 'unexpected' : 'reachable',
      httpStatus: 200,
      durationMs: 1,
    })),
  }),
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const blocked = [],
  issues = [];
let browser, edge;
try {
  const profile = await mkdtemp(join(tmpdir(), 'portal-review-'));
  const executable = join(
    process.env['ProgramFiles(x86)'] || process.env.ProgramFiles,
    'Microsoft',
    'Edge',
    'Application',
    'msedge.exe'
  );
  edge = spawn(
    executable,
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
    port = Number(
      (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]
    );
  }
  assert.ok(port > 0);
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 12000 });
  const ctx = await browser.newContext({ viewport: { width: 1699, height: 828 }, deviceScaleFactor: 1 });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin === origin) return route.continue();
    blocked.push(u.origin);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') issues.push(m.text());
  });
  await page.goto(origin);
  console.log('Loaded isolated portal');
  await page.waitForSelector('[data-service="organization-directory"]');
  assert.equal(await page.locator('[data-service="mdm"],a[href*=":3000/"]').count(), 0);
  await page.evaluate(() => localStorage.setItem('infomat-portal.favorites.v1', JSON.stringify(['mdm'])));
  await page.reload();
  await page.waitForSelector('[data-service="organization-directory"]');
  assert.equal(await page.locator('#favorites').innerText(), '我的收藏 · 0');
  const measure = await page.evaluate(() => {
    const dim = (node) => {
      const { x, y, width, height, bottom, right } = node.getBoundingClientRect();
      return { x, y, width, height, bottom, right };
    };
    const controls = Array.from(
      document.querySelectorAll('body,nav,button,input,textarea,select,table,dialog,form')
    );
    return {
      controls: controls.length,
      standard: controls.filter((n) =>
        n.matches('.ui-shell,.ui-button,.ui-input,.ui-breadcrumb,.ui-nav,.ui-form,.ui-list,.ui-dialog')
      ).length,
      viewport: [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale],
      width: document.documentElement.scrollWidth,
      top: dim(document.querySelector('.topbar')),
      first: dim(document.querySelector('article')),
      daily: Array.from(document.querySelectorAll('details.tier:first-child article'), (a) => ({
        id: a.dataset.service,
        card: dim(a),
        button: dim(a.querySelector('.card-tools a')),
      })),
      tiers: Array.from(document.querySelectorAll('.tier'), (d) => [
        d.querySelectorAll('article').length,
        d.open,
      ]),
    };
  });
  await page.screenshot({ path: join(output, 'daily.png') });
  assert.deepEqual(measure.viewport, [1699, 828, 1, 1]);
  assert.equal(measure.width, 1699);
  assert.ok(measure.controls > 25 && measure.standard * 10 >= measure.controls * 9);
  assert.ok(measure.top.height <= 64 && measure.first.y <= 120);
  assert.deepEqual(measure.tiers, [
    [6, true],
    [3, true],
    [2, false],
  ]);
  assert.equal(measure.daily.length, 6);
  for (const e of measure.daily)
    for (const r of [e.card, e.button])
      assert.ok(r.x >= 0 && r.y >= 0 && r.right <= 1699 && r.bottom <= 828 && r.width && r.height);
  const expected = {
    调岗: '3130/',
    在制品: '9998/work-in-progress',
    字段职责: '9992/matrix',
    周会: '5173/#/pmo',
    流程: '3001/workbench/',
    血缘: '9997/trace',
    齐套: '9998/material-readiness',
    延期交付: '5173/#/pmo',
    历史快照: '3090/',
  };
  const hits = {};
  const input = page.locator('#search');
  for (const [query, end] of Object.entries(expected)) {
    await input.fill(query);
    const first = page.locator('#results a').first();
    hits[query] = await first.innerText();
    assert.equal(await first.getAttribute('href'), 'http://127.0.0.1:' + end);
  }
  await input.fill('调岗');
  await page.screenshot({ path: join(output, 'search.png') });
  console.log('Checked action routing');
  await input.press('Escape');
  assert.equal(await page.locator('#alerts').isVisible(), false);
  unexpected = true;
  await page.locator('#refresh-status').click();
  await page.locator('#alerts').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#alerts').innerText(), '1 个入口待核对');
  unexpected = false;
  await page.locator('#refresh-status').click();
  await page.locator('#alerts').waitFor({ state: 'hidden' });
  for (const query of ['代码地图', 'MDM', '3000', '版本领取', '存货维护']) {
    await input.fill(query);
    assert.equal(await page.locator('#results a').count(), 0, query);
  }
  await input.press('Escape');
  await page.locator('[data-service="organization-directory"] .favorite-button').click();
  await page.reload();
  await page.locator('#favorites').click();
  assert.equal(await page.locator('article').count(), 1);
  await page.locator('[data-service="organization-directory"] .favorite-button').click();
  assert.equal(await page.locator('article').count(), 0);
  await page.getByText('数据治理专题', { exact: true }).click();
  console.log('Checked local favorites');
  assert.equal(await page.locator('article').count(), 3);
  await page.locator('[data-service="data-map"] .card-tools button').click();
  assert.equal(await page.locator('dialog .action-links:last-child a').count(), 2);
  await page.keyboard.press('Escape');
  await page.setExtraHTTPHeaders({
    Authorization:
      'Bearer ' +
      issueAssertion(
        { sub: 'demo', roles: ['developer'], iss: 'portal-isolation', aud: 'infomat-portal' },
        privateKey
      ),
  });
  await page.goto(origin + '/?review=developer#engineering_ops');
  await page.waitForSelector('[data-service="code-map"]');
  console.log('Checked developer scope');
  await page.goto(origin + '/');
  await page.waitForSelector('[data-service="organization-directory"]');
  const counts = await page
    .locator('.tier')
    .evaluateAll((ds) => ds.map((d) => d.querySelectorAll('article').length));
  assert.deepEqual(counts, [6, 3, 2, 1]);
  await page.screenshot({ path: join(output, 'developer.png') });
  // Exercise the rendered controls without opening an external site or sending an assertion to it.
  const audit = await page.evaluate(
    (entries) => {
      const field = document.querySelector('#search');
      const panel = document.querySelector('#results');
      const observed = [];
      const record = (e) => {
        e.preventDefault();
        observed.push(e.target.closest('a').href);
      };
      panel.addEventListener('click', record, true);
      let actions = 0;
      const words = new Set();
      for (const entry of entries) {
        for (const action of entry.actions) {
          actions++;
          const label = action.label + ' → ' + entry.name + ' (' + entry.port + ')';
          const address = new URL(
            action.route,
            entry.access === 'portal' ? location.origin : 'http://127.0.0.1:' + entry.port
          ).href;
          for (const word of action.keywords) {
            words.add(word);
            field.value = word;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            const found = [...panel.querySelectorAll('a')].find((a) => a.textContent === label);
            if (
              !found ||
              panel.hidden ||
              found.href !== address ||
              found.target !== '_blank' ||
              !found.relList.contains('noopener')
            )
              throw Error('Wrong destination: ' + word + ' ' + label);
            found.click();
            if (!panel.hidden || observed.at(-1) !== address) throw Error('Click failed: ' + word);
          }
        }
      }
      panel.removeEventListener('click', record, true);
      return { entries: entries.length, actions, keywords: words.size, clicks: observed.length };
    },
    visibleCatalog(catalog, ['developer']).entries
  );
  assert.equal(audit.entries, 12);
  assert.ok(audit.actions >= 38 && audit.keywords >= 103 && audit.clicks >= audit.keywords);
  console.log('Rendered action links', audit);
  await input.fill('调岗');
  const composition = await input.evaluate((field) => {
    const e = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(e);
    return !e.defaultPrevented && !document.querySelector('#results').hidden;
  });
  assert.equal(composition, true);
  await input.press('Escape');
  await page.setExtraHTTPHeaders({});
  await page.locator('#refresh-status').click();
  await page.waitForSelector('[data-service="code-map"]', { state: 'detached' });
  assert.equal(await page.locator('article').count(), 11);
  const snapshot = JSON.parse(
    await readFile(new URL('../public/reference-data/snapshot.json', import.meta.url), 'utf8')
  );
  const dataset = snapshot.datasets.find((d) => d.fields.some((f) => !f.excluded) && d.rows);
  const field = dataset.fields.filter((f) => !f.excluded).at(-1).name;
  const fieldId = 'FIELD-' + 'a'.repeat(64);
  await page.goto(origin + '/reference-data/?' + new URLSearchParams({ object: dataset.id, field, fieldId }));
  await page.waitForSelector('#related a');
  assert.equal(await page.locator('#object-control').inputValue(), dataset.id);
  assert.ok((await page.locator('#field-context').innerText()).includes(field));
  assert.equal(await page.locator('#related a').count(), 2);
  const links = await page
    .locator('#related a')
    .evaluateAll((anchors) => anchors.map((a) => new URL(a.href).searchParams.get('field')));
  assert.deepEqual(links, [fieldId, fieldId]);
  await page.locator('#object-control').dispatchEvent('change');
  assert.equal(await page.locator('#related a[href*="field="]').count(), 0);
  // The optional directory can finish after a user has already changed the object.
  const pending = Promise.withResolvers();
  await page.route(origin + '/api/catalog', (route) => pending.resolve(route), { times: 1 });
  await page.reload({ waitUntil: 'commit' });
  await page.waitForSelector('#field-context:not([hidden])');
  const delayedCatalog = await Promise.race([pending.promise, delay(5000, null, { ref: false })]);
  assert.ok(delayedCatalog);
  const other = snapshot.datasets.find((item) => item.id !== dataset.id && item.rows);
  await page.locator('#object-control').selectOption(other.id);
  await delayedCatalog.continue();
  await page.waitForSelector('#related a');
  assert.equal(await page.locator('#related a').count(), 2);
  assert.equal(await page.locator('#related a[href*="field="]').count(), 0, 'stale field after delayed menu');
  assert.deepEqual(
    await page.evaluate(() => [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ]),
    [1699, 828, 0]
  );
  assert.deepEqual(blocked, []);
  assert.deepEqual(issues, []);
  await writeFile(
    join(output, 'desktop.json'),
    JSON.stringify(
      { browser: browser.version(), measure, hits, counts, audit, composition, issues, blocked },
      null,
      2
    )
  );
  console.log(
    'Edge',
    browser.version(),
    measure.first.y,
    measure.top.height,
    measure.daily.length,
    counts,
    'action checks',
    Object.keys(hits).length
  );
  await ctx.close();
} catch (error) {
  console.error(error.message, issues);
  throw error;
} finally {
  server.close();
  server.closeAllConnections();
  await browser?.close();
  if (edge && edge.exitCode === null) edge.kill();
}
