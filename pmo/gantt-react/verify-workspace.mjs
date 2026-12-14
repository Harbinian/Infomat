// Run with node pmo/gantt-react/verify-workspace.mjs [--contracts].
// Exercise both Vite plugins on loopback. Only synthetic ledgers under artifacts are writable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { pmoDeliverablesPlugin } from './plugins/pmoDeliverablesPlugin.js';
import { pmoWeeklyIssuesPlugin } from './plugins/pmoWeeklyIssuesPlugin.js';
import { taskViews, deliveryViews, boardViews, workspaceView } from './src/utils/workspaceRoutes.js';
import { buildDeliverableIndex } from './src/utils/deliverableIndex.js';
import { applyFilters, buildTaskTree, normalizeTasks, visibleGanttRows } from './src/utils/dateUtils.js';
import { buildAmendmentIndex, filterAmendedTasks } from './src/utils/taskAmendments.js';
import { isExecutionStandardGap } from './src/utils/deliverableWorkflow.js';

const view = (link) => workspaceView(new URL(link, 'http://localhost'));
for (const [link, key] of [
  ['/tasks', 'gantt'],
  ['/weekly-meeting', 'weekly-issues'],
  ['/deliverables', 'thisweek'],
  ['/#/procedure-dashboard', 'procedure'],
  ['/#/pmo', 'pmo'],
])
  assert.equal(view(link), key);
for (const { key } of [...taskViews, ...deliveryViews, ...boardViews]) {
  assert.equal(view('/weekly-meeting#/' + key), key);
  assert.equal(view('/#/' + key), key);
}
for (const [path, hash] of [
  ['/tasks', 'gantt'],
  ['/weekly-meeting', 'weekly-issues'],
  ['/deliverables', 'thisweek'],
]) {
  assert.equal(view(path), view('/#/' + hash));
}

async function verifyTaskRows() {
  const { default: TaskTree } = await import('./src/components/TaskTree.jsx');
  const { default: GanttChart } = await import('./src/components/GanttChart.jsx');
  const { default: TaskLedger } = await import('./src/components/TaskLedger.jsx');
  const all = normalizeTasks(
    [
      [1, '1', '摘要'],
      [2, '1.1', '测试', '必须补'],
      [3, '1.2', '测试'],
      [4, '1.3', '里程碑'],
      [5, '2', '摘要'],
      [6, '2.1', '测试'],
      [7, '1.1', '测试'],
    ].map(([id, wbs, type, standardsGapBucket = '合理暂缓']) => ({
      id,
      wbs,
      type,
      standardsGapBucket,
      name: 'row-' + id,
    }))
  );
  const tree = buildTaskTree(all);
  const filters = {
    year: 'all',
    mainline: 'all',
    department: 'all',
    vendor: 'all',
    risk: 'all',
    type: 'all',
    search: '',
    taskKind: 'normal',
  };
  const ordinary = applyFilters(all, filters, 'all');
  const gaps = ordinary.filter(isExecutionStandardGap);
  const batch = { date: '2026-01-01', records: [{ taskId: 2, wbs: '1.1', isSummary: false }] };
  const amendmentIndex = buildAmendmentIndex(all, batch);
  const amended = filterAmendedTasks(ordinary, amendmentIndex);
  const check = (matches, ledgerIds, treeIds) => {
    const rows = visibleGanttRows(matches, tree.roots);
    assert.deepEqual(
      rows.map((row) => row.id),
      treeIds
    );
    const props = { amendmentIndex, amendmentBatch: batch };
    const render = (View, tasks) => renderToStaticMarkup(createElement(View, { ...props, tasks }));
    const ids = (markup) => Array.from(markup.matchAll(/title="row-(\d+)"/g), ([, id]) => Number(id));
    assert.deepEqual(ids(render(TaskTree, rows)), treeIds);
    assert(render(GanttChart, rows).includes('甘特图，' + treeIds.length + '条任务'));
    const ledger = render(TaskLedger, matches);
    assert(ledger.includes('任务清单 (' + ledgerIds.length + ')'));
    assert.deepEqual(ids(ledger), ledgerIds);
  };
  check(ordinary, [2, 7, 3, 6], [1, 2, 7, 3, 5, 6]);
  check(gaps, [2], [1, 2]);
  check(amended, [2], [1, 2]);
  tree.roots[0]._expanded = false;
  check(ordinary, [2, 7, 3, 6], [1, 5, 6]);
  check(amended, [2], [1]);
  tree.roots[0]._expanded = true;
  check(amended, [2], [1, 2]);
  check([], [], []);
  const virtual = normalizeTasks([{ id: 8, name: 'orphan', type: '测试', wbs: '3.1' }]);
  assert.deepEqual(
    visibleGanttRows(virtual.slice(0, 1), buildTaskTree(virtual).roots).map((row) => row.wbs),
    ['3', '3.1']
  );
  const deep = normalizeTasks(
    ['4', '4.1', '4.1.1', '4.1.1.1'].map((wbs, id) => ({
      id,
      wbs,
      name: 'deep-' + id,
      type: id === 3 ? '测试' : '摘要',
    }))
  );
  const nested = buildTaskTree(deep);
  const visibleIds = () => visibleGanttRows([deep[3]], nested.roots).map((row) => row.id);
  assert.deepEqual(visibleIds(), [0, 1, 2]);
  nested.map[deep[2].nodeKey]._expanded = true;
  assert.deepEqual(visibleIds(), [0, 1, 2, 3]);
  nested.roots[0]._expanded = false;
  assert.deepEqual(visibleIds(), [0]);
  nested.roots[0]._expanded = true;
  assert.deepEqual(visibleIds(), [0, 1, 2, 3]);
}

// Render the production components with a synthetic index. Import only their
// JSX and utility modules, without the browser app's loaders or project files.
async function verifyDeliverySlices(controlled) {
  const app = ts.createSourceFile(
    'App.jsx',
    fs.readFileSync(new URL('src/App.jsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JSX
  );
  const bindings = new Map();
  function collect(node) {
    if (ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText();
      if (['TaskTree', 'GanttChart', 'TaskLedger'].includes(name)) {
        const attr = node.attributes.properties.find((item) => item.name?.text === 'tasks');
        bindings.set(name, attr?.initializer?.expression?.getText());
      }
    }
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) {
      const element = node.statements.find(ts.isReturnStatement)?.expression;
      if (element && ts.isJsxSelfClosingElement(element)) {
        const source = element.attributes.properties.find((attr) => attr.name?.text === 'deliverables');
        bindings.set(node.expression.text, [
          element.tagName.getText(),
          source?.initializer?.expression?.getText(),
        ]);
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(app);
  assert.equal(bindings.get('TaskTree'), 'displayTasks');
  assert.equal(bindings.get('GanttChart'), 'displayTasks');
  assert.equal(bindings.get('TaskLedger'), 'filteredTasks');
  assert.deepEqual(bindings.get('deliverables'), ['DeliverableLedger', 'controlledDeliverables']);
  assert.deepEqual(bindings.get('thisweek'), ['ThisWeekDeliverables', 'deliverablesWithEvidence']);
  assert.deepEqual(bindings.get('overdue'), ['OverdueDeliverables', 'deliverablesWithEvidence']);
  const pmoDate = new Date(2026, 11, 12, 8);
  const tasks = [
    ['today-only', '2026-12-14'],
    ['late-only', '2026-12-01'],
    ['next-only', '2026-12-17'],
  ].map(([deliverable, finish], index) => ({
    id: 100 + index,
    wbs: '1.' + index,
    name: 'synthetic ' + index,
    deliverable,
    finish,
  }));
  const complete = {
    ...controlled[0],
    frontmatter: {
      ...controlled[0].frontmatter,
      deliverableId: 'DLV-002',
      title: 'already-archived',
      status: '已归档',
    },
  };
  const index = buildDeliverableIndex({ controlled: [...controlled, complete], tasks });
  assert.equal(index.controlled.length, 2);
  assert.equal(index.projections.length, 3);
  assert(index.projections.every((row) => !row.deliverableId));
  const root = new URL('src/', import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(root) && specifier.startsWith('.') && !path.extname(specifier)) {
        for (const ext of ['.js', '.jsx'])
          if (fs.existsSync(new URL(specifier + ext, context.parentURL)))
            return next(specifier + ext, context);
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!url.startsWith(root) || !url.endsWith('.jsx')) return next(url, context);
      const { outputText } = ts.transpileModule(fs.readFileSync(new URL(url), 'utf8'), {
        fileName: fileURLToPath(url),
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
        },
      });
      return { format: 'module', shortCircuit: true, source: outputText };
    },
  });
  try {
    await verifyTaskRows();
    const shared = { deliverables: index.allRows, pmoDate };
    const ledgerProps = {
      ...shared,
      deliverables: index.controlled,
      projections: index.projections,
      health: index.health,
    };
    const views = [
      ['DeliverableLedger', ledgerProps, ['演练事项', 'already-archived']],
      ['ThisWeekDeliverables', shared, ['演练事项', 'already-archived', 'today-only']],
      ['OverdueDeliverables', shared, ['演练事项', 'late-only']],
    ];
    for (const [component, props, expected] of views) {
      const { default: View } = await import('./src/components/' + component + '.jsx');
      const markup = renderToStaticMarkup(createElement(View, props));
      for (const item of index.allRows)
        assert.equal(
          markup.includes(item.deliverableName),
          expected.includes(item.deliverableName),
          component + ' ' + item.deliverableName
        );
    }
  } finally {
    hook.deregister();
  }
}

const checks = process.argv.includes('--contracts')
  ? await import('../../artifacts/app-contracts/pmo-board.mjs')
  : null;
const exchange = checks
  ? await (await import('../../architecture/contracts/verify-exchange.mjs')).createExchangeCheck('pmo-board')
  : null;
const reports = fileURLToPath(new URL('../../artifacts/pmo-workspace/', import.meta.url));
await mkdir(reports, { recursive: true });
const runtimeRoot = await mkdtemp(path.join(reports, 'fixture-'));
const deliverablesDir = path.join(runtimeRoot, 'documents');
await mkdir(deliverablesDir);
const ledgerFile = path.join(runtimeRoot, 'ledger.json');
const originalRead = fs.readFileSync;
const roster = fileURLToPath(new URL('../信息化项目_部门主备对接人名单.md', import.meta.url));
fs.readFileSync = (file, ...args) =>
  file === roster ? '| 部门 | 主对接人 |\n| --- | --- |\n| 演练甲组 | 示例 |\n' : originalRead(file, ...args);
const handlers = [];
const server = createServer((request, response) => {
  const chain = [...handlers];
  function next() {
    const handler = chain.shift();
    if (handler) return handler(request, response, next);
    response.writeHead(404).end();
  }
  next();
});
try {
  const fixture = {
    watcher: { add: (folder) => assert.equal(folder, deliverablesDir), on() {} },
    middlewares: { use: (handler) => handlers.push(handler) },
  };
  pmoDeliverablesPlugin({ deliverablesDir, runtimeRoot }).configureServer(fixture);
  pmoWeeklyIssuesPlugin({ ledgerFile }).configureServer(fixture);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  async function call(url, method = 'GET', body, status = 200, headers = {}, validator) {
    const payload = JSON.stringify(body);
    if (checks && validator && payload) {
      const operation = validator.replace(/_response\d+$/, '');
      const request = checks[operation + '_request'];
      assert(request(JSON.parse(payload)), operation + ' request');
      assert(!request('invalid'), operation + ' request type');
      if (checks[operation + '_header'])
        assert(checks[operation + '_header'](headers), operation + ' headers');
      if (checks[operation + '_path'])
        assert(checks[operation + '_path']({ id: url.split('/')[1] }), operation + ' path');
    }
    const request = new Request('http://127.0.0.1:' + server.address().port + '/api/pmo/' + url, {
      method,
      headers:
        body instanceof FormData
          ? {}
          : { 'Content-Type': typeof body === 'string' ? 'text/markdown' : 'application/json', ...headers },
      body: body instanceof FormData || typeof body === 'string' ? body : payload,
    });
    const response = await fetch(request.clone());
    await exchange?.verify(request, response);
    const result = response.headers.get('Content-Type')?.startsWith('application/json')
      ? await response.json()
      : await response.text();
    assert.equal(response.status, status, method + ' ' + url + ' ' + JSON.stringify(result?.error));
    if (checks && validator) {
      assert(checks[validator](result), validator + ' ' + JSON.stringify(checks[validator].errors));
      if (url.startsWith('weekly-issues') && status < 300)
        assert(
          !checks[validator]({ ...result, data: { ...result.data, mtime: 'invalid' } }),
          validator + ' mtime'
        );
    }
    return result;
  }
  const input = {
    title: '演练事项',
    department: '演练甲组',
    plannedFinish: '2026-12-10',
    deliverableId: 'DLV-001',
    body: 'synthetic text',
  };
  await call('deliverables', 'POST', input, 201, {}, 'postApiPmoDeliverables_response201');
  const ledger = await call(
    'deliverables/ledger',
    'GET',
    undefined,
    200,
    {},
    'getApiPmoDeliverablesLedger_response200'
  );
  assert.deepEqual(
    ledger.data.controlled.map((entry) => entry.deliverableId),
    ['DLV-001']
  );
  await verifyDeliverySlices(ledger.data.controlled);
  const entry = await call(
    'deliverables/DLV-001',
    'GET',
    undefined,
    200,
    {},
    'getApiPmoDeliverablesId_response200'
  );
  const raw = await call(
    'deliverables/DLV-001/raw',
    'GET',
    undefined,
    200,
    {},
    'getApiPmoDeliverablesIdRaw_response200'
  );
  assert.equal(raw, entry.data.raw);
  assert.match(raw, /synthetic text/);
  await call('deliverables/DLV-001', 'PUT', raw, 409, { 'If-Match': '1' });
  assert.equal(await call('deliverables/DLV-001/raw'), raw);
  const base = 'deliverables/DLV-001';
  const command = { actor: '合成记录人', action: 'submit', note: '合成提交记录' };
  await call(base + '/transition', 'POST', command, 409, { 'If-Match': '1' });
  const submit = await call(
    base + '/transition',
    'POST',
    command,
    200,
    { 'If-Match': String(entry.data.mtime) },
    'postApiPmoDeliverablesIdTransition_response200'
  );
  assert.equal(submit.data.status, '已提交');
  const afterSubmit = await call(base + '/raw');
  assert.match(afterSubmit, /合成提交记录/);
  await call(base + '/transition', 'POST', { ...command, action: 'approve' }, 422);
  assert.equal(await call(base + '/raw'), afterSubmit);
  const publish = { actor: '合成记录人', assigneeDepartment: '演练甲组', dueDate: '2026-12-21' };
  await call(base + '/publish', 'POST', { ...publish, assigneeDepartment: '未列部门' }, 422);
  const published = await call(
    base + '/publish',
    'POST',
    publish,
    200,
    {},
    'postApiPmoDeliverablesIdPublish_response200'
  );
  const snapshot = published.data.snapshotPath;
  assert.equal(path.dirname(snapshot), path.join(runtimeRoot, '_history', 'DLV-001'));
  const downloaded = await call(base + '/raw');
  assert.equal(fs.readFileSync(snapshot, 'utf8'), downloaded);
  const latest = await call(base);
  assert.equal(latest.data.raw, downloaded);
  assert.equal(latest.data.frontmatter.action.assigneeDepartment, publish.assigneeDepartment);
  assert.deepEqual(
    latest.data.frontmatter.workflowHistory.map((item) => item.action),
    ['submit', 'publish']
  );
  assert.equal((await call('deliverables/ledger')).data.controlled.length, 1);
  await call('deliverables');
  await call('deliverables/roster');
  const archived = await call('deliverables/publish-text', 'POST', { text: 'synthetic archive' });
  assert.equal(fs.readFileSync(path.join(runtimeRoot, archived.data.path), 'utf8'), 'synthetic archive');
  const { APPROVERS } = await import('./src/utils/pmoRoster.js');
  for (const [action, fields] of [
    ['acknowledge', {}],
    ['due-date', { approvedBy: APPROVERS.normal[0], dueDate: '2026-12-23' }],
    ['submit-result', { resultNote: 'synthetic result' }],
    ['close', { closureNote: 'synthetic closure' }],
    ['reopen', {}],
  ])
    await call(base + '/' + action, 'POST', { actor: command.actor, ...fields });
  const updated = (await call(base)).data;
  assert.deepEqual(
    updated.frontmatter.workflowHistory.map((x) => x.action),
    ['submit', 'publish', 'acknowledge', 'changeDueDate', 'submitResult', 'close', 'reopen']
  );
  assert.equal(updated.frontmatter.action.dueDate, '2026-12-23');
  await call(base, 'PUT', updated.raw.replace('synthetic text', 'edited text'), 200, {
    'If-Match': String(updated.mtime),
  });
  const { stringifyDeliverableFrontmatter } = await import('./src/utils/deliverableFrontmatter.js');
  const edited = (await call(base)).data;
  assert.match(edited.raw, /edited text/);
  const partial = { ...edited.frontmatter };
  delete partial.workflowHistory;
  delete partial.action;
  const write = (frontmatter) => stringifyDeliverableFrontmatter({ frontmatter, body: edited.body });
  await call(base, 'PUT', write(partial), 200, { 'If-Match': String(edited.mtime) });
  const retained = (await call(base)).data;
  assert.deepEqual(retained.frontmatter.workflowHistory, updated.frontmatter.workflowHistory);
  assert.deepEqual(retained.frontmatter.action, updated.frontmatter.action);
  await call(base, 'PUT', write({ ...partial, workflowHistory: [] }), 409, {
    'If-Match': String(retained.mtime),
  });
  assert.equal(await call(base + '/raw'), retained.raw);
  const form = new FormData();
  form.append('file', new Blob(['uploaded text']), 'fixture.md');
  const receipt = await call(base + '/upload', 'POST', form);
  assert.equal(fs.readFileSync(path.join(runtimeRoot, receipt.data.archivePath), 'utf8'), 'uploaded text');
  const uploaded = (await call(base)).data;
  assert.deepEqual(uploaded.frontmatter.workflowHistory, updated.frontmatter.workflowHistory);
  assert.deepEqual(uploaded.frontmatter.action, updated.frontmatter.action);
  assert.equal(fs.readFileSync(snapshot, 'utf8'), downloaded);
  assert.match(await call(base + '/raw'), /uploaded text/);
  await call('deliverables/DLV-999/raw', 'GET', undefined, 404);
  await call(
    'weekly-issues',
    'POST',
    { title: '测试周会', id: 'demo-1', dueDate: '2026-12-10' },
    201,
    {},
    'postApiPmoWeeklyIssues_response201'
  );
  const update = (body) =>
    call('weekly-issues/demo-1', 'PUT', body, 422, {}, 'putApiPmoWeeklyIssuesId_response422');
  await update({ status: 'closed' });
  await update({ dueDate: '2026-12-11' });
  await call(
    'weekly-issues/demo-1',
    'PUT',
    { note: 'stale' },
    409,
    { 'If-Match': '1' },
    'putApiPmoWeeklyIssuesId_response409'
  );
  await call(
    'weekly-issues/demo-1',
    'PUT',
    { status: 'closed', closureNote: '演练核对完成' },
    200,
    {},
    'putApiPmoWeeklyIssuesId_response200'
  );
  const weeks = await call('weekly-issues', 'GET', undefined, 200, {}, 'getApiPmoWeeklyIssues_response200');
  assert.equal(weeks.data.items.length, 1);
  const [item] = weeks.data.items;
  assert.equal(item.status, 'closed');
  assert.equal(item.history.length, 1);
  assert.equal(item.dueDate, '2026-12-10');
  assert.notEqual(item.note, 'stale');
  if (exchange) {
    const { verifyRewards } = await import('../../architecture/contracts/verify-rewards.mjs');
    await verifyRewards(server, handlers, runtimeRoot, exchange);
    exchange.report();
  }
  console.log(
    'PASS task aliases, Gantt rows, ledger counts, rendered delivery scopes, controlled snapshots, raw export, weekly history and stale-write guards'
  );
} finally {
  fs.readFileSync = originalRead;
  server.closeAllConnections();
  server.close();
}
