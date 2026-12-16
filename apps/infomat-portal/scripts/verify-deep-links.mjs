// Run from repository root: node apps/infomat-portal/scripts/verify-deep-links.mjs
// Requires local Microsoft Edge, Playwright (or PLAYWRIGHT_MODULE as an absolute
// entry file), and dependencies in apps/mdm-platform, apps/process-review-service
// and pmo/gantt-react, plus the research-attendance-tool static assets.
// Both catalogs point to the same local candidate UIs. No deployed system is read.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPortalServer } from '../server.mjs';
import { createApp } from '../../process-review-service/server.mjs';
import { createDirectoryApp } from '../../organization-directory-service/server.cjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const board = join(root, 'pmo/gantt-react');
const runtime = createRequire(join(board, 'package.json'));
const { build } = runtime('vite');
const react = runtime('@vitejs/plugin-react').default;
let playwright = process.env.PLAYWRIGHT_MODULE;
if (!playwright) {
  try {
    playwright = require.resolve('playwright');
  } catch {
    playwright = require.resolve(
      join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')
    );
  }
}
const plugin = await import(pathToFileURL(playwright).href);
const { chromium } = plugin.default ?? plugin;
const evidence = join(root, 'artifacts/infomat-portal');
await mkdir(evidence, { recursive: true });
const work = await mkdtemp(join(evidence, 'deep-links-'));
const catalog = JSON.parse(await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8'));
const hosts = new Set(),
  servers = [],
  visited = [],
  failures = [];
const start = Date.now();
let edge, browser, context, review, stage;
async function bind(server) {
  const ready = once(server, 'listening');
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await ready;
  const origin = 'http://127.0.0.1:' + server.address().port;
  hosts.add(origin);
  return origin;
}
async function portal(upgraded) {
  const doc = structuredClone(catalog);
  if (upgraded)
    for (const entry of doc.entries) for (const action of entry.actions) delete action.compatibility;
  const catalogFile = join(work, upgraded ? 'upgraded.json' : 'compatibility.json');
  await writeFile(catalogFile, JSON.stringify(doc), { flag: 'wx' });
  return bind(
    createPortalServer({
      directoryOnly: true,
      catalogFile,
      statusReader: async () => ({
        scope: 'webpage',
        checkedAt: new Date().toISOString(),
        services: doc.entries.map((e) => ({
          id: e.legacy_id,
          state: 'reachable',
          httpStatus: 200,
          durationMs: 1,
        })),
      }),
    })
  );
}
async function directoryServer() {
  const identities = { maintain: '1', read: '2' };
  const { app } = createDirectoryApp({
    pool: {
      async getConnection() {
        throw Error('Database access forbidden in link test');
      },
    },
    mdm: {
      login: async ({ loginName }) => {
        assert(Object.hasOwn(identities, loginName));
        return loginName;
      },
      current: async (loginName) => ({
        name: '合成用户',
        accountId: identities[loginName],
        personId: identities[loginName],
        authVersion: '1',
        directoryAccess: loginName,
      }),
      logout: async () => {},
    },
    formal: null,
    secret: randomUUID(),
  });
  return bind(createServer(app));
}
async function reviewServer() {
  const files = ['此前稿', '当前稿'].map((name, i) => ({
    sourcePath: 'fixture/财务部/' + i + '.json',
    content: JSON.stringify({
      schema_version: 'process-governance-v8',
      process: { process_ref: 'S' + i, process_name: name, owning_department: '财务部' },
      behaviors: [
        { behavior_ref: 'node-1', behavior_name: '填写' },
        { behavior_ref: 'node-2', behavior_name: '检查' },
      ],
      flow_relations: [{ relation_ref: 'edge', from_behavior_ref: 'node-1', to_behavior_ref: 'node-2' }],
      data_objects: [],
      forms: [],
      terms: [],
    }),
  }));
  const options = { dataDir: join(work, 'review'), frontendRoot: null, reviewContext: null };
  review = createApp({ ...options, reviewRound: null });
  const seed = createServer(review.handler);
  const origin = await bind(seed);
  let cookie = '',
    csrf = '';
  async function post(path, body) {
    const res = await fetch(origin + '/api/' + path, {
      method: 'POST',
      redirect: 'error',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'X-Review-CSRF': csrf },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, 'Seed ' + path);
    const data = await res.json();
    if (path === 'session') {
      cookie = res.headers.get('set-cookie').split(';')[0];
      csrf = data.csrfToken;
    }
    return data.state;
  }
  await post('session', { userId: 'local-pmo' });
  const state = await post('import', { expectedRevision: 0, files });
  const [prior, current] = state.materials;
  const linked = await post('commands', {
    expectedRevision: state.revision,
    type: 'material.link_version',
    payload: { materialId: current.id, predecessorId: prior.id, changeNote: '合成版本' },
  });
  await post('commands', {
    expectedRevision: linked.revision,
    type: 'opinion.save',
    payload: { materialId: current.id, text: 'private-link-fixture', submit: false },
  });
  seed.closeAllConnections();
  await new Promise((resolve) => seed.close(resolve));
  servers.pop();
  hosts.delete(origin);
  await review.close();
  review = createApp({
    ...options,
    reviewRound: {
      label: '隔离',
      sourceRoot: 'fixture',
      capturedAt: '2026-01-01T00:00:00Z',
      files: [
        {
          sourcePath: files[1].sourcePath,
          relativePath: '财务部/1.json',
          department: '财务部',
          sha256: createHash('sha256').update(files[1].content).digest('hex'),
        },
      ],
    },
  });
  return { origin: await bind(createServer(review.handler)), files };
}
const markdown = '# 合成交付物\n\nD-101 仅供回归。\n';
const weeklyTitle = '核对合成周会议题';
async function pmoServer() {
  const date = new Date().toLocaleDateString('sv-SE');
  const controlled = [
    {
      fileName: 'DLV-001-demo.md',
      frontmatter: {
        title: '合成交付物',
        deliverableId: 'DLV-001',
        department: '合成部门',
        plannedFinish: date,
        status: '未提交',
        deliverableLevel: 'C',
        evidence: { fileName: 'demo.md', fileSize: Buffer.byteLength(markdown) },
      },
    },
    {
      fileName: 'DLV-002-late.md',
      frontmatter: {
        title: '合成延期交付物',
        deliverableId: 'DLV-002',
        department: '合成部门',
        plannedFinish: new Date(Date.now() - 21 * 86400000).toLocaleDateString('sv-SE'),
        status: '未提交',
        deliverableLevel: 'C',
      },
    },
  ];
  const data = {
    '/tasks.json': [
      {
        id: 1,
        wbs: '1',
        name: '合成任务',
        start: date,
        finish: date,
        duration: '1工作日',
        department: '合成部门',
        deliverable: '计划成果',
      },
    ],
    '/project-governance-weekly-report.json': {},
    '/task-amendments.json': { schemaVersion: 'pmo-task-amendments-v1', batches: [] },
    '/pmo-source-manifest.json': { planScopeNote: '合成计划' },
    '/api/pmo/deliverables/roster': { ok: true, data: [] },
    '/api/pmo/deliverables/ledger': {
      ok: true,
      data: { controlled, errors: [], suggestedNextId: 'DLV-003' },
    },
    '/api/pmo/weekly-issues': {
      ok: true,
      data: {
        items: [
          { id: 'F-101', type: 'action', status: 'open', owner: 'PMO', title: weeklyTitle, dueDate: date },
        ],
        mtime: 1,
      },
    },
  };
  const { output } = await build({
    root: board,
    configFile: false,
    envFile: false,
    cacheDir: join(work, 'cache'),
    plugins: [react()],
    publicDir: false,
    // Only 5173 dev mode exposes the file API. No filesystem plugin is installed.
    define: { 'import.meta.env.DEV': 'true' },
    build: { write: false, minify: false },
    logLevel: 'error',
  });
  const assets = new Map(
    output.map((entry) => ['/' + entry.fileName, entry.type === 'chunk' ? entry.code : entry.source])
  );
  const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
  return bind(
    createServer(async (req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method !== 'GET') {
        failures.push('Unexpected PMO write');
        return res.writeHead(405).end();
      }
      if (Object.hasOwn(data, path))
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data[path]));
      if (path === '/api/pmo/deliverables/DLV-001/raw')
        return res.writeHead(200, { 'Content-Type': 'text/markdown' }).end(markdown);
      if (/^\/foundation\/(?:tokens|components)\.css$/.test(path))
        return res
          .writeHead(200, { 'Content-Type': 'text/css' })
          .end(await readFile(join(board, 'public', path)));
      if (path.startsWith('/api/') || path.endsWith('.json')) return res.writeHead(404).end();
      const file = ['/', '/tasks', '/weekly-meeting', '/deliverables'].includes(path) ? '/index.html' : path;
      if (!assets.has(file)) return res.writeHead(404).end();
      return res
        .writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' })
        .end(assets.get(file));
    })
  );
}

try {
  const directory = await directoryServer(),
    { origin: reviews, files } = await reviewServer(),
    pmo = await pmoServer();
  const targets = { 'org-directory': directory, 'process-joint-review': reviews, 'pmo-board': pmo };
  for (const entry of catalog.entries) {
    if (!Object.hasOwn(targets, entry.id)) continue;
    entry.port = Number(new URL(targets[entry.id]).port);
    entry.base_url = 'http://localhost:' + entry.port;
  }
  const current = await portal(false),
    next = await portal(true);
  edge = await chromium.launchServer({
    host: '127.0.0.1',
    port: 0,
    channel: 'msedge',
    headless: true,
    args: ['--disable-background-networking', '--disable-component-update'],
  });
  browser = await chromium.connect(edge.wsEndpoint());
  context = await browser.newContext({
    viewport: { width: 1699, height: 828 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(9000);
  context.on('page', (page) => {
    page.on('pageerror', (err) => failures.push(err.name + ': ' + err.message.slice(0, 160)));
    page.on('response', (res) => {
      if (res.status() >= 500) failures.push('HTTP ' + res.status() + ' ' + new URL(res.url()).pathname);
    });
  });
  let directoryActor;
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!hosts.has(url.origin)) {
      failures.push('Unexpected origin');
      return route.abort();
    }
    // 3130 verifies real login and export access. No staff source is connected.
    if (url.origin === directory && directoryActor === 'maintain' && url.pathname === '/api/directory/audit')
      return route.fulfill({
        json: { rows: [{ id: '1', title: '合成变更记录', published_at: '2026-01-02T01:02:03Z' }] },
      });
    if (
      url.origin === directory &&
      directoryActor &&
      ['/api/directory/v1', '/api/research-attendance/directory'].includes(url.pathname)
    )
      return route.fulfill({
        json: {
          persons: [
            {
              person_id: '7',
              employee_no: 'F007',
              person_name: '演练员工',
              current_department_id: '1',
              job_title: '合成岗位',
              office_ids: [],
              status: 'active',
              employment_status: 'active',
            },
          ],
          departments: [{ id: '1', name: '合成部门', code: 'F', status: 'active' }],
          offices: [{ id: '1', name: '合成办公室', code: 'O', department_id: '1', status: 'active' }],
          snapshot_hash: 'a'.repeat(64),
        },
      });
    return route.continue();
  });
  const home = await context.newPage();
  async function open(keyword, target, route, hint = '') {
    await home.locator('#search').fill(keyword);
    const result = home.locator('#results a').first();
    await result.waitFor();
    const expected = target + route;
    assert.equal(await result.getAttribute('href'), expected, keyword);
    if (hint) assert((await result.innerText()).includes(hint), keyword + ' hint');
    const [page] = await Promise.all([context.waitForEvent('page'), result.click()]);
    await page.waitForURL(expected);
    return page;
  }
  async function capture(page, name) {
    const metrics = await page.evaluate(() => [
      innerWidth,
      innerHeight,
      devicePixelRatio,
      visualViewport.scale,
      document.documentElement.scrollWidth - innerWidth,
    ]);
    assert.deepEqual(metrics, [1699, 828, 1, 1, 0], name);
    visited.push(name);
    await page.screenshot({ path: join(work, name + '.png') });
  }
  async function download(page, selector, filename) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
    assert.equal(await file.failure(), null);
    const output = join(work, filename);
    await file.saveAs(output);
    return readFile(output, 'utf8');
  }
  // Keep the expected routes independent of the catalog so missing, added, and
  // retargeted actions are detected before a browser success can be reported.
  const directoryCases = [
    [
      'transfer',
      '调岗',
      '/employees/transfer',
      'transfer',
      '保存调岗',
      '/',
      '登记调岗',
      '/api/directory/transfers/export',
    ],
    ['organization', '部门', '/org-tree', 'department', '合成办公室', '/', '部门'],
    ['attendance', '研发工时', '/tools/rd-hours', 'attendance', '研发工时统计', '/research-attendance/', ''],
    ['employees', '员工', '/employees', 'person', '演练员工', '/', '员工'],
    [
      'imports',
      '目录导入',
      '/imports',
      'batch',
      '员工目录导入',
      '/',
      '批量导入',
      '/api/directory/import/template?kind=roster',
    ],
    [
      'audit',
      '变更审计',
      '/audit',
      'audit',
      '合成变更记录',
      '/',
      '变更记录',
      '/api/directory/audit?kind=roster',
    ],
  ];
  const reviewCases = [
    ['overview', '联合评审', '/review-home', '评审总览', '按业务主题进入', '/', '评审总览'],
    ['materials', '流程版本', '/materials', '本轮材料', '当前稿', '/', '材料与版本'],
    ['history', '历史快照', '/materials?view=history', '历史快照', '此前稿', '/', '历史快照'],
    [
      'opinions',
      '评审意见',
      '/review-home?view=opinions',
      '我的意见',
      'private-link-fixture',
      '/',
      '我的意见',
    ],
    ['pending', '评审待办', '/review-home?view=feedback', '待办事项', '待办事项', '/', '待办事项'],
  ];
  const boardCases = [
    ['weekly', '周会', '/weekly-meeting', '周会事项', weeklyTitle, '/#/pmo', '周会事项'],
    ['gantt', '甘特图', '/tasks', '甘特图', '合成任务', '/#/gantt', '甘特图'],
    ['thisweek', '本周交付', '/deliverables', '本周交付物', '合成交付物', '/#/pmo', '本周交付物'],
    ['tasks', '任务清单', '/tasks#/tasks', '任务清单', '合成任务', '/#/pmo', '任务清单'],
    [
      'overdue',
      '延期交付物',
      '/deliverables#/overdue',
      '延期交付物',
      '合成延期交付物',
      '/#/pmo',
      '延期交付物',
    ],
    [
      'ledger',
      '交付物台账',
      '/deliverables#/deliverables',
      '交付物台账',
      '合成交付物',
      '/#/pmo',
      '交付物台账',
    ],
  ];
  const cases = [];
  for (const [id, rows] of [
    ['org-directory', directoryCases],
    ['process-joint-review', reviewCases],
    ['pmo-board', boardCases],
  ]) {
    const entry = catalog.entries.find((item) => item.id === id);
    assert.deepEqual(entry.actions.map((a) => a.route).sort(), rows.map((row) => row[2]).sort(), id);
    for (const [key, keyword, route, view, content, legacy, hint, restricted] of rows) {
      const action = entry.actions.find((a) => a.route === route);
      assert(action.keywords.includes(keyword), keyword);
      assert.equal(action.compatibility.route, legacy, key);
      assert(action.compatibility.hint.includes(hint), key);
      cases.push({
        id,
        key,
        keyword,
        route,
        view,
        content,
        legacy,
        hint: action.compatibility.hint,
        label: action.label,
        restricted,
      });
    }
  }
  assert.equal(cases.length, 17);
  const records = [],
    permissions = [];
  const pathOf = (page) => {
    const { pathname, search, hash } = new URL(page.url());
    return pathname + search + hash;
  };
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
  const textIn = (page, selector, text) =>
    page.locator(selector).getByText(text, { exact: true }).first().waitFor();
  const selected = (page, name) => page.getByRole('button', { name, exact: true, pressed: true }).waitFor();
  async function login(page, actor) {
    await page.locator('[name=loginName]').fill(actor);
    await page.locator('input[type=password]').fill(randomUUID());
    directoryActor = actor;
    await page.locator('#login-form button').click();
  }
  async function enterDirectory(page, item, compatible) {
    const steps = [];
    if (compatible && item.key === 'attendance') {
      await page.locator('#directory-link').click();
      steps.push('前往组织人员服务登录');
    }
    await login(page, 'maintain');
    if (compatible) {
      await page.locator('[data-view=person][aria-current=page]').waitFor();
      if (item.key === 'transfer') {
        await page.locator('#records button').first().click();
        await click(page, '登记调岗');
        steps.push('选中员工', '登记调岗');
      } else if (item.key === 'attendance') {
        await page.locator('a[href="/research-attendance/"]').click();
        steps.push('研发工时统计');
      } else if (item.key !== 'employees') {
        const nav = page.locator('[data-view=' + item.view + ']');
        steps.push(await nav.textContent());
        await nav.click();
      }
    }
    return steps;
  }
  const transferFields = (page) =>
    page.locator('#editor-fields [id^="edit-"]').evaluateAll((fields) => fields.map((field) => field.id));
  let legacyFields;
  async function checkDirectory(page, item, compatible = false) {
    if (item.key === 'attendance') {
      await page.locator('#organization-control').waitFor();
      assert.equal(await page.locator('h1').textContent(), item.content);
      assert(await page.locator('#input').isEnabled());
      assert((await page.locator('#organization').textContent()).includes('合成部门'));
      assert.equal(pathOf(page), '/research-attendance/');
      return;
    }
    await page.locator('[data-view=' + item.view + '][aria-current=page]').waitFor();
    switch (item.key) {
      case 'transfer':
        if (!(await page.locator('#editor-form').isVisible()))
          await page.locator('#records button').first().click();
        assert.equal(await page.locator('#save').textContent(), item.content);
        assert(await page.locator('#save').isVisible());
        assert(await page.locator('#edit-current_department_id').isEditable());
        if (compatible && !legacyFields) legacyFields = await transferFields(page);
        assert(legacyFields.includes('edit-current_department_id'));
        assert.deepEqual(await transferFields(page), legacyFields);
        break;
      case 'organization':
      case 'employees':
        await page.locator('#records').filter({ hasText: item.content }).waitFor();
        break;
      case 'imports':
        await page.locator('#batch-view #batch-file').waitFor();
        assert.equal(await page.locator('#batch-title').inputValue(), item.content);
        break;
      case 'audit':
        await textIn(page, '#audit-view', item.content);
        break;
    }
  }
  const reviewGroup = (item) => (item.route.startsWith('/materials') ? 'materials' : 'overview');
  async function enterReview(page, item, compatible) {
    const steps = [];
    const actor = ['history', 'materials', 'pending'].includes(item.key) ? 'local-dept-01' : 'local-pmo';
    await page.locator('#identity-select').selectOption(actor);
    await page.locator('#navigation [data-route=materials]').waitFor();
    if (compatible) {
      if (reviewGroup(item) === 'materials') {
        await page.locator('#navigation [data-route=materials]').click();
        steps.push('材料与版本');
      }
      if (!['overview', 'materials'].includes(item.key)) {
        await click(page, item.view);
        steps.push(item.view);
      }
    }
    return steps;
  }
  async function checkReview(page, item) {
    await page.locator('#navigation [aria-current=page][data-route=' + reviewGroup(item) + ']').waitFor();
    await selected(page, item.view);
    if (['history', 'materials'].includes(item.key)) {
      await page.locator('.material-title').getByText(item.content).waitFor();
      assert.deepEqual(await page.locator('.material-title').allTextContents(), [item.content]);
      assert.equal(await page.getByRole('button', { name: '关联版本' }).count(), 0);
    } else if (item.key === 'pending') {
      await page.locator('#feedback-tasks-title').filter({ hasText: item.content }).waitFor();
      await page.locator('#feedback-panels [data-id=pending][aria-pressed=true]').waitFor();
      await page.getByText('暂无待处理反馈', { exact: true }).waitFor();
    } else await page.getByText(item.content, { exact: true }).first().waitFor();
  }
  async function checkExports(page) {
    const own = JSON.parse(await download(page, '#export-button', 'owner.json'));
    assert.deepEqual(
      own.materials.map((item) => item.rawText),
      files.map((f) => f.content)
    );
    assert.equal(own.opinions[0].text, 'private-link-fixture');
    await page.locator('#identity-select').selectOption('local-dept-01');
    await page.getByText('还没有保存的意见').waitFor();
    await selected(page, '我的意见');
    const other = await download(page, '#export-button', 'department.json');
    assert(!other.includes('private-link-fixture'));
    assert.deepEqual(JSON.parse(other).opinions, []);
    await capture(page, 'opinions-other');
  }
  async function enterBoard(page, item) {
    const steps = {
      weekly: ['周会事项'],
      gantt: [],
      tasks: ['任务工作区', '任务清单'],
      thisweek: ['交付跟踪', '本周交付物'],
      overdue: ['交付跟踪', '延期交付物'],
      ledger: ['交付跟踪', '交付物台账'],
    }[item.key];
    await selected(page, item.key === 'gantt' ? '甘特图' : 'PMO 周会');
    for (const title of steps) await click(page, title);
    return steps;
  }
  async function checkBoard(page, item) {
    await selected(page, item.route.startsWith('/tasks') ? '任务工作区' : 'PMO 项目看板');
    if (item.route.startsWith('/deliverables')) await selected(page, '交付跟踪');
    await selected(page, item.view);
    const region = {
      gantt: '.main-container',
      tasks: '.task-ledger-view',
      weekly: '.weekly-issue-view',
      thisweek: '.thisweek-view',
      overdue: '.overdue-view',
      ledger: '.dlv-row',
    }[item.key];
    await page.locator(region).filter({ hasText: item.content }).first().waitFor();
    if (item.key === 'gantt') await page.locator('canvas.gantt-canvas[role=img]').waitFor();
    if (item.key === 'ledger') await page.locator('.dlv-download-btn').waitFor();
  }
  for (const compatible of [true, false]) {
    const mode = compatible ? 'compatibility' : 'direct';
    await home.goto(compatible ? current : next);
    for (const item of cases) {
      stage = mode + ' / ' + item.key;
      await context.clearCookies();
      directoryActor = null;
      const target = targets[item.id];
      const route = compatible ? item.legacy : item.route;
      const page = await open(item.keyword, target, route, compatible ? item.hint : '');
      const steps =
        target === directory
          ? await enterDirectory(page, item, compatible)
          : target === reviews
            ? await enterReview(page, item, compatible)
            : compatible
              ? await enterBoard(page, item)
              : [];
      const verify = () =>
        target === directory
          ? checkDirectory(page, item, compatible)
          : target === reviews
            ? checkReview(page, item)
            : checkBoard(page, item);
      await verify();
      const landed = pathOf(page);
      const expected = item.key === 'attendance' ? '/research-attendance/' : item.route;
      if (!compatible || (target !== pmo && !['employees', 'overview'].includes(item.key)))
        assert.equal(landed, expected, stage);
      assert.equal(new URL(page.url()).origin, target);
      const evidenceName = mode + '-' + item.key;
      await capture(page, evidenceName);
      stage += ' reload';
      await page.reload();
      await verify();
      const afterReload = pathOf(page);
      assert.equal(afterReload, compatible ? landed : expected, stage);
      assert.equal(new URL(page.url()).origin, target);
      const changedEntry =
        compatible && ['transfer', 'materials', 'history', 'opinions', 'pending'].includes(item.key);
      if (changedEntry) await capture(page, evidenceName + '-reload');
      if (!compatible) {
        if (item.key === 'opinions') await checkExports(page);
        if (item.key === 'ledger')
          assert.equal(await download(page, '.dlv-download-btn', 'delivery.md'), markdown);
      }
      const record = {
        app: item.id,
        label: item.label,
        keyword: item.keyword,
        mode,
        route,
        landed,
        target: item.route,
        view: item.view,
        content: item.content,
        steps,
        reload: 'target-restored',
        afterReload,
        screenshot: evidenceName + '.png',
        reloadScreenshot: changedEntry ? evidenceName + '-reload.png' : null,
      };
      records.push(record);
      await page.close();
    }
    console.log('PASS', mode, records.filter((record) => record.mode === mode).length);
  }
  for (const item of cases.filter((item) => item.restricted)) {
    stage = 'read-only / ' + item.key;
    await context.clearCookies();
    const page = await open(item.keyword, directory, item.route);
    await login(page, 'read');
    await page.locator('#workspace-status[data-error=true]').waitFor();
    assert.equal(pathOf(page), '/employees');
    for (const selector of ['#transfer-nav', '#batch-nav', '#audit-nav', '#export-transfers'])
      assert(!(await page.locator(selector).isVisible()));
    const status = await page.evaluate(async (path) => (await fetch(path)).status, item.restricted);
    assert.equal(status, 403);
    permissions.push({
      route: item.route,
      landing: pathOf(page),
      endpoint: item.restricted,
      status,
      screenshot: item.key + '-denied.png',
    });
    await capture(page, item.key + '-denied');
    await page.close();
  }
  assert.equal(permissions.length, 3);
  assert.equal(records.length, 34);
  const historyChecks = [];
  async function navFixture(origin) {
    await context.clearCookies();
    directoryActor = null;
    const page = await context.newPage();
    await page.goto(current);
    await page.goto(origin + '/?from=fixture&tag=one&tag=two#marker');
    const size = await page.evaluate(() => {
      history.replaceState({ fixture: true }, '', location.href);
      return history.length;
    });
    async function locationIs(path) {
      const url = new URL(page.url());
      assert.equal(url.origin, origin);
      assert.equal(url.pathname, path.split('?')[0]);
      assert.equal(url.searchParams.get('view'), new URL(path, origin).searchParams.get('view'));
      assert.deepEqual(url.searchParams.getAll('tag'), ['one', 'two']);
      assert.equal(url.searchParams.get('from'), 'fixture');
      assert.equal(url.hash, '#marker');
      assert.deepEqual(await page.evaluate(() => [history.state, history.length]), [{ fixture: true }, size]);
    }
    async function backAndForward(expected) {
      await page.goBack();
      assert.equal(page.url(), current + '/');
      await page.goForward();
      await locationIs(expected);
    }
    return { page, locationIs, backAndForward };
  }
  async function unloadBlocked(page) {
    assert(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))));
  }
  async function confirmToggle(page, accept) {
    let seen;
    page.once('dialog', (dialog) => {
      seen = dialog.type();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await page.locator('#register-transfer').click();
    assert.equal(seen, 'confirm');
  }
  stage = 'directory unsaved form and history';
  {
    const { page, locationIs, backAndForward } = await navFixture(directory);
    await page.locator('#login-form').waitFor();
    await locationIs('/');
    await login(page, 'maintain');
    await page.locator('#records button').first().click();
    await page.locator('#search').fill('演练员工');
    await page.locator('#edit-reason').fill('未保存修改');
    await confirmToggle(page, false);
    await locationIs('/');
    assert.equal(await page.locator('#edit-reason').inputValue(), '未保存修改');
    await unloadBlocked(page);
    await confirmToggle(page, true);
    await locationIs('/employees/transfer');
    assert.equal(await page.locator('#search').inputValue(), '演练员工');
    await page.locator('#transfer-nav[aria-current=page]').waitFor();
    await page.locator('#edit-reason').fill('未保存调岗');
    await confirmToggle(page, false);
    await locationIs('/employees/transfer');
    assert.equal(await page.locator('#edit-reason').inputValue(), '未保存调岗');
    await confirmToggle(page, true);
    await locationIs('/employees');
    await page.locator('[data-view=person][aria-current=page]').waitFor();
    await click(page, '登记调岗');
    await backAndForward('/employees/transfer');
    await page.locator('#transfer-nav[aria-current=page]').waitFor();
    historyChecks.push(
      'directory-cancel-both-directions',
      'directory-unload-guard',
      'directory-back-forward'
    );
    await page.close();
  }
  stage = 'review draft and history';
  {
    const { page, locationIs, backAndForward } = await navFixture(reviews);
    await page.locator('#identity-select').waitFor();
    await locationIs('/');
    await page.locator('#identity-select').selectOption('local-pmo');
    await selected(page, '评审总览');
    await page.locator('#navigation [data-route=materials]').click();
    await locationIs('/materials');
    await click(page, '历史快照');
    await locationIs('/materials?view=history');
    await backAndForward('/materials?view=history');
    await selected(page, '历史快照');
    await page.locator('#navigation [data-route=overview]').click();
    await locationIs('/review-home');
    await click(page, '我的意见');
    await locationIs('/review-home?view=opinions');
    await click(page, '继续编辑');
    const draft = page.locator('#opinion-text');
    await draft.fill('synthetic-unsaved-input');
    await page.locator('#navigation [data-route=overview]').click();
    await click(page, '待办事项');
    await locationIs('/review-home?view=feedback');
    await page.locator('#draft-status').filter({ hasText: '未提交输入' }).waitFor();
    await unloadBlocked(page);
    await click(page, '我的意见');
    await click(page, '继续编辑');
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'synthetic-unsaved-input');
    historyChecks.push(
      'review-back-forward',
      'review-view-parameters',
      'review-unload-guard',
      'review-draft-preserved'
    );
    await page.close();
  }
  assert.deepEqual(failures, []);
  const result = {
    scope: 'loopback-synthetic-candidate',
    coverage: Object.fromEntries(
      ['compatibility', 'direct'].map((mode) => {
        const reached = records.filter((item) => item.mode === mode);
        return [
          mode,
          {
            reached: reached.length,
            restored: reached.filter((item) => item.reload === 'target-restored').length,
          },
        ];
      })
    ),
    downloads: ['owner.json', 'department.json', 'delivery.md'],
    readOnlyTransferExport: permissions.find((item) => item.route === '/employees/transfer').status,
    historyChecks,
    records,
    permissions,
    browser: browser.version(),
    viewport: [1699, 828],
    scale: 1,
    visited,
    elapsedMs: Date.now() - start,
  };
  await writeFile(join(work, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('PASS isolated portal links', work, result.browser, result.elapsedMs, 'ms');
} catch (err) {
  console.error('Link regression', work, stage, failures, err.message.slice(0, 310));
  throw err;
} finally {
  await context?.close();
  await browser?.close();
  await edge?.kill();
  for (const server of servers.reverse()) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await review?.close();
}
