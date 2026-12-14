// Edge regression for the standalone, read-only workbench. No snapshot loader or gateway.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, createHub } from './catalog.mjs';
import { createServer, openWorkbench } from './server.mjs';

function sample() {
  const common = { system: '合成目录', sourceId: 'fixture', table: 'demo', excluded: false };
  const nodes = [
    ['header', 'object', '演练单据'],
    ['result', 'object', '演练结果'],
    ['number', 'attribute', '单据编号', { parent: 'header' }],
    ['code', 'physical', '演练编码'],
    ['mirror', 'physical', '副本编码'],
    ['empty', 'physical', '已排除列', { usage: 'all_empty', excluded: true }],
    ['form', 'offline', '线下登记'],
    ['json', 'json', '合成表单'],
  ].map(([id, layer, label, extra]) => ({ ...common, id, name: id, layer, label, ...extra }));
  const edges = [
    ['header', 'result', 'object_flow', 'mapped'],
    ['code', 'mirror', 'structural_projection', 'direct'],
    ['code', 'json', 'value_flow', 'candidate'],
  ].map(([source, target, nature, status]) => ({
    source,
    target,
    nature,
    status,
    id: source + '-' + target,
    kind: nature,
    direction: 'forward',
    sourceId: 'fixture',
    evidence: '合成关系，仅用于验证界面',
  }));
  const data = buildCatalog({
    sources: [{ id: 'fixture', label: '离线合成样本', digest: 'b'.repeat(64) }],
    nodes,
    edges,
    gaps: [{ nodeId: 'code', sourceId: 'fixture', reason: '演练核对项' }],
  });
  const product = {
    id: 'demo',
    name: '合成输出',
    accepted: 1,
    rejected: 0,
    revision: 'a'.repeat(64),
    columns: [{ name: 'code', type: 'string', nullable: false, fieldId: 'code' }],
    rows: [{ code: 'F-101' }],
    issues: [],
    lineage: {
      inputs: [{ id: 'sample', fieldIds: ['code'], keyFieldIds: ['code'] }],
      rows: [{ row: 1, sources: { sample: 1 } }],
      columns: [{ name: 'code', input: 'sample' }],
      joins: [],
    },
  };
  const directory = () => ({
    version: data.version,
    revision: product.revision,
    available: true,
    tags: [],
    metrics: [
      { id: 'code', name: '样例指标', definition: '合成列', version: 1, status: 'synthetic', unit: '项' },
    ],
    views: [
      {
        id: 'v1',
        name: '演练视图',
        metricIds: ['code'],
        columns: [
          {
            name: 'code',
            type: 'string',
            fieldIds: ['code'],
            steps: [
              { id: 'sample', layer: 'ods', source: ['demo'] },
              { id: 'v1', layer: 'ads' },
            ],
          },
        ],
      },
    ],
    alerts: [{ level: 'warning', code: 'SAMPLE', message: '演练告警' }],
  });
  return [createHub(data, [product]), directory];
}

async function checkStatic(origin) {
  for (const [file, type] of [
    ['tokens.css', 'text/css'],
    ['components.css', 'text/css'],
    ['ui.js', 'text/javascript'],
  ]) {
    const resource = origin + '/foundation/' + file;
    const response = await fetch(resource, { redirect: 'error' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type').split(';')[0], type);
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    const expected = await readFile(new URL('../../packages/foundation/' + file, import.meta.url), 'utf8');
    assert.equal((await response.text()).replaceAll('\r\n', '\n'), expected.replaceAll('\r\n', '\n'));
    assert.equal((await fetch(resource, { method: 'HEAD' })).status, 200);
  }
  for (const path of [
    'foundation/shared-kernel.mjs',
    'foundation/list-view.ts',
    'foundation/',
    'api/v1/query',
  ]) {
    assert.equal((await fetch(origin + '/' + path)).status, 404);
  }
  assert.equal((await fetch(origin + '/foundation/ui.js', { method: 'POST' })).status, 405);
  assert.equal(
    (await fetch(origin + '/foundation/ui.js', { headers: { Origin: 'http://other.invalid' } })).status,
    403
  );
}

async function exercise(page, folder, origin) {
  const issues = [],
    views = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', (err) => issues.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') issues.push(msg.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) issues.push(new URL(response.url()).pathname);
  });
  await page.route('**/*', (route) => {
    const req = route.request();
    if (new URL(req.url()).origin !== origin || req.method() !== 'GET') {
      issues.push('Unexpected request');
      return route.abort();
    }
    return route.fallback();
  });
  const at = (selector) => page.locator(selector);
  async function capture(name) {
    const metrics = await page.evaluate(() => {
      const missing = [
        ...document.querySelectorAll(
          'body:not(.ui-shell),button:not(.ui-button),input:not(.ui-input),select:not(.ui-input),table:not(.ui-list),form:not(.ui-form),nav:not(.ui-nav,.ui-breadcrumb),dialog:not(.ui-dialog)'
        ),
      ].map((node) => node.tagName);
      const overflow = [
        ...document.querySelectorAll('html,body,main,#list,#detail,#content,dialog[open],#dialog-body'),
      ]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.id || node.tagName);
      return {
        missing,
        overflow,
        viewport: [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale],
      };
    });
    assert.deepEqual(metrics, { missing: [], overflow: [], viewport: [1699, 828, 1, 1] }, name);
    await page.screenshot({ path: join(folder, name + '.png') });
    views.push(name);
  }
  await page.goto(origin);
  await at('#detail .relations tbody tr').waitFor();
  assert(
    await page.evaluate(() => {
      const styles = getComputedStyle(document.body);
      return (
        styles.getPropertyValue('--ui-primary').trim() !== '' &&
        getComputedStyle(document.querySelector('#detail .ui-list')).borderCollapse === 'collapse'
      );
    }),
    'Foundation styles must be applied'
  );
  await capture('catalog');
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
  await at('#search').fill('不匹配的演练名称');
  await at('#search').press('Enter');
  await at('#list .ui-empty').filter({ hasText: '没有匹配项' }).waitFor();
  await at('#reset').click();
  await at('[data-layer=physical]').click();
  await at('#list [data-id=code]').click();
  assert.equal(await at('#list [data-id=empty]').count(), 0);
  await at('#excluded').check();
  await at('#list [data-id=empty]').waitFor();
  await at('#list [data-id=code]').click();
  await page.getByRole('button', { name: '影响分析' }).click();
  await at('#content .relations tbody tr').waitFor();
  assert.equal(await at('#content .relations tbody tr').count(), 1);
  await at('#content input[type=checkbox]').check();
  await at('#content .pending').waitFor();
  assert.equal(await at('#content .relations tbody tr').count(), 2);
  await capture('trace');
  await at('#services').click();
  await at('#inspector .lookup').fill('样例');
  await at('#inspector .view-link').click();
  await at('.model-path').waitFor();
  await capture('services');
  await page.getByRole('button', { name: /质量告警/ }).click();
  await at('#dialog-body').getByText('演练告警', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'API 使用说明' }).click();
  await at('#dialog-body .endpoint').first().waitFor();
  await page.keyboard.press('Escape');
  await at('#inspector').waitFor({ state: 'hidden' });
  await at('#sources').click();
  await at('#dialog-body').getByText('来源摘要', { exact: true }).waitFor();
  await capture('sources');
  await at('#dismiss').click();
  await at('#products').click();
  await at('#inspector').getByText('F-101', { exact: true }).waitFor();
  await capture('product');
  await at('#inspector .id-link').first().click();
  await at('#inspector').waitFor({ state: 'hidden' });
  await at('#detail h2').filter({ hasText: '演练编码' }).waitFor();
  // An incomplete summary exercises the existing retry path without a backend fault.
  await page.route('**/api/summary', (route) => route.fulfill({ json: {} }), { times: 1 });
  await at('#refresh').click();
  await at('#boot .ui-error[role=alert]').waitFor();
  await capture('retry');
  await page.getByRole('button', { name: '重新加载' }).click();
  await at('#detail .relations tbody tr').first().waitFor();
  assert.deepEqual(issues, []);
  return views;
}

const fixture = sample();
const server = createServer(...fixture);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  await checkStatic('http://127.0.0.1:' + server.address().port);
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

if (process.argv.includes('--static')) {
  console.log('PASS workbench static resources');
} else {
  const base = fileURLToPath(new URL('../../artifacts/data-platform/', import.meta.url));
  await mkdir(base, { recursive: true });
  const folder = await mkdtemp(join(base, 'workbench-'));
  const { browser, page, origin, close } = await openWorkbench(...fixture, {
    headless: true,
    standalone: import.meta.main,
  });
  try {
    const views = await exercise(page, folder, origin);
    await page.unrouteAll();
    const status = await page.evaluate(async () => {
      const request = async (path, method) => (await fetch(path, { method })).status;
      return Promise.all([
        request('/api/health', 'HEAD'),
        request('/api/summary', 'POST'),
        request('/api/asset?id=code&version=bad', 'GET'),
        request('/server.mjs', 'GET'),
      ]);
    });
    assert.deepEqual(status, [200, 405, 409, 404]);
    const result = {
      mode: 'desktop-synthetic',
      edge: browser.version(),
      viewport: [1699, 828],
      scale: 1,
      views,
      status,
    };
    await writeFile(join(folder, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log('PASS', folder, JSON.stringify(result));
  } finally {
    await close();
  }
}
