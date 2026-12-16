// Run after node scripts/check-app-contracts.mjs --generate. No formal service,
// database, identity provider, or configured business input is used.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const here = import.meta.dirname;
const project = join(here, '..', '..');
const runtimeRoot = join(project, 'artifacts', 'app-contracts');
const mdm = createRequire(join(project, 'apps/mdm-platform/package.json'));
const fixture = () => randomBytes(32).toString('hex');
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'TMP', 'TEMP', 'TMPDIR']
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]])
);
const jobs = [
  ['调岗', 'org-directory', '/employees/transfer'],
  ['在制品', 'order-reconciliation', '/work-in-progress'],
  ['字段职责', 'field-responsibility-review', '/matrix'],
  ['周会', 'pmo-board', '/weekly-meeting'],
];

function child(file, ...args) {
  execFileSync(process.execPath, [file, ...args], {
    env: { ...env, INFOMAT_CONTRACT_FIXTURE: '1' },
    cwd: project,
    stdio: 'inherit',
    windowsHide: true,
    timeout: 30000,
  });
}

// Validate the same path, query, headers and serialized request sent to the
// real router. Bind every accepted payload to that operation's actual status.
async function withApi(id, server, run) {
  const spec = await read(join(here, id + '.openapi.json'));
  const validators = await import('../../artifacts/app-contracts/' + id + '.mjs');
  const validated = new Set();
  function check(key, value) {
    const guard = validators[key];
    assert.equal(typeof guard, 'function', id + ' ' + key);
    assert(guard(value), id + ' ' + key + ' ' + JSON.stringify(guard.errors));
    validated.add(key);
  }
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const origin = 'http://127.0.0.1:' + server.address().port;
  let cookie = '',
    token = '';
  async function request(route, { body, params = {}, query = {}, expect = 200, rejectInput = false } = {}) {
    const method = body === undefined ? 'get' : 'post';
    const op = spec.paths[route]?.[method];
    assert(op, method + ' ' + route);
    const headers = {
      Origin: origin,
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-CSRF-Token': token,
    };
    for (const [part, value] of Object.entries({ path: params, query, header: headers })) {
      const fields = (op.parameters ?? []).filter((p) => p.in === part);
      if (part !== 'header')
        assert(
          Object.keys(value).every((k) => fields.some((p) => p.name === k)),
          'Unknown ' + part + ' on ' + route
        );
      if (part === 'query' && rejectInput && body === undefined)
        assert(!validators[op.operationId + '_query'](value));
      else if (fields.length) check(op.operationId + '_' + part, value);
    }
    const serialized = JSON.stringify(body);
    if (serialized) {
      const key = op.operationId + '_request';
      if (rejectInput)
        assert.equal(validators[key](JSON.parse(serialized)), false, key + ' must reject invalid input');
      else {
        const payload = JSON.parse(serialized);
        check(key, payload);
        for (const field of op.requestBody.content['application/json'].schema.required ?? []) {
          const changed = { ...payload };
          delete changed[field];
          assert(!validators[key](changed), 'Missing ' + key + '.' + field + ' was accepted');
        }
      }
    }
    const endpoint = new URL(
      route.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(params[name])),
      origin
    );
    endpoint.search = new URLSearchParams(query).toString();
    const response = await fetch(endpoint, {
      method: method.toUpperCase(),
      headers,
      body: serialized,
      redirect: 'error',
    });
    const data = await response.json();
    assert.equal(response.status, expect, route + ' returned ' + response.status + ' ' + (data.code ?? ''));
    assert.equal(response.headers.get('content-type').split(';')[0], 'application/json');
    assert(op.responses[response.status], 'Missing ' + response.status + ' on ' + route);
    const content = op.responses[response.status].content;
    const suffix = Object.keys(content).length > 1 ? 'application_json' : '';
    const key = op.operationId + '_response' + response.status + suffix;
    check(key, data);
    for (const field of content['application/json'].schema.required ?? []) {
      const removed = { ...data };
      delete removed[field];
      assert(!validators[key](removed), 'Removed required response field was accepted: ' + key);
    }
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    if (data.csrfToken) token = data.csrfToken;
    return data;
  }
  try {
    await run(request, validators);
    console.log('PASS ' + id + ' generated checks ' + validated.size);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function memoryPool(execute) {
  const db = {
    query: execute,
    execute,
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
  };
  return { getConnection: async () => db };
}

async function master() {
  const app = mdm('express')();
  app.use(mdm('express').json());
  const { createEditionRouter } = mdm('./server/routes/enterpriseEditions');
  assert.equal(
    mdm.cache[mdm.resolve('./server/processGovernanceV2')],
    undefined,
    'The current command router must load without archived process schemas'
  );
  const rule = {
    basis: '示例规则',
    baselineBasis: '演练',
    ruleRef: 'fixture',
    categoryName: '演练件',
    identityFields: ['等级'],
    prefix: 'TEST',
    suffix: '',
    width: 3,
    nextSerial: '1',
    lastSerial: '10',
  };
  const actor = { personId: '1', accountId: '2', canConfirmInventory: true, categoryGrants: ['inventory'] };
  let edition;
  const mapping = { accountSet: '333', erpCode: '0003', basis: 'synthetic' };
  let matches = [];
  const pool = memoryPool(async (sql, args = []) => {
    if (sql.startsWith('SET TRANSACTION')) return [];
    if (sql.includes('FROM enterprise_inventory_rules')) return [[rule]];
    if (edition && sql.includes('FROM enterprise_inventory WHERE code=?'))
      return [args[0] === edition.objectKey ? [{ code: edition.objectKey }] : []];
    if (sql.includes('FROM enterprise_inventory_erp m')) {
      assert.deepEqual(args, [edition.objectKey, '333']);
      return [matches];
    }
    if (sql.includes('FROM enterprise_inventory')) return [[]];
    if (sql.startsWith('INSERT INTO enterprise_editions')) {
      const [id, category, objectKey, version, title, rowCount, , content_json] = args;
      edition = {
        id,
        category,
        objectKey,
        version,
        title,
        rowCount,
        content_json,
        publishedAt: new Date().toISOString(),
      };
      return [{}];
    }
    if (sql.includes('FROM enterprise_editions')) {
      assert(args.includes(edition.category));
      const { content_json, ...meta } = edition;
      return [[sql.includes('content_json') ? { ...meta, content_json } : meta]];
    }
    if (/^(?:INSERT INTO enterprise_(?:edition_locks|inventory)|UPDATE enterprise_inventory_rules)/.test(sql))
      return [{}];
    throw Error('Unexpected inventory adapter operation');
  });
  const base = '/api/master/editions';
  app.use(
    base,
    createEditionRouter({
      pool,
      env: {},
      authenticate: (_req, _res, next) => next(),
      access: async () => actor,
    })
  );
  await withApi('mdm-platform', createServer(app), async (api, validators) => {
    const input = {
      name: '样本件',
      categoryName: '演练件',
      unit: '件',
      identityValues: { 等级: '甲' },
      reason: '隔离核对',
    };
    const route = base + '/inventory';
    const setup = await api(route + '/setup');
    assert.equal(setup.rules[0].ruleRef, rule.ruleRef);
    const preview = await api(route + '/preview', { body: input });
    const submit = { ...input, confirmed: true, check: preview.check, requestId: randomUUID() };
    await api(route + '/confirm', { body: { ...submit, check: '0'.repeat(64) }, expect: 409 });
    assert(!edition);
    const receipt = await api(route + '/confirm', { body: submit });
    assert.equal(receipt.code, 'TEST001');
    const lookup = route + '/{code}/mappings/333';
    const stock = { code: receipt.code };
    await api(lookup, { params: { code: 'unknown' }, expect: 404 });
    assert.deepEqual(await api(lookup, { params: stock }), { ...stock, rows: [] });
    matches = [{ ...stock, ...mapping, reverseCount: 1 }];
    assert.deepEqual(await api(lookup, { params: stock }), { ...stock, rows: [mapping] });
    const validate = validators.getApiMasterEditionsInventoryCodeMappings333_response200;
    for (const rows of [[{ ...mapping, accountSet: '444' }], [mapping, mapping], matches])
      assert.ok(!validate({ ...stock, rows }));
    matches[0].reverseCount = 2;
    await api(lookup, { params: stock, expect: 409 });
    const list = await api(base, { query: { category: 'inventory' } });
    assert.equal(list.rows[0].id, receipt.editionId);
    const params = { id: receipt.editionId };
    const record = await api(base + '/{id}', { params });
    assert.equal(record.rows[0][0], receipt.code);
    const download = base + '/{id}/download';
    const query = { format: 'json' };
    assert.deepEqual(await api(download, { params, query }), record);
    actor.categoryGrants = [];
    await api(download, { params, query, expect: 404 });
    actor.canConfirmInventory = false;
    await api(lookup, { params: stock, expect: 403 });
    await api(route + '/preview', { body: input, expect: 403 });
  });
}

async function directory() {
  const people = [
    {
      person_id: '3',
      employee_no: 'EMP3',
      person_name: '示例人员',
      current_department_id: '1',
      job_title: '原岗位',
      employment_status: 'active',
      status: 'active',
    },
  ];
  const departments = ['1', '2'].map((id) => ({
    id,
    parent_id: null,
    code: 'D' + id,
    name: '示例部门' + id,
    status: 'active',
  }));
  let receipt;
  const pool = memoryPool(async (sql, args = []) => {
    if (sql.includes('FROM directory_authority_lock')) return [[{ singleton: 1 }]];
    if (sql.includes('FROM departments ORDER BY')) return [departments];
    if (sql.includes('FROM person ORDER BY') || sql.includes('FROM person p LEFT JOIN departments'))
      return [
        people.map((person) => ({
          ...person,
          id: person.person_id,
          department: departments.find((d) => d.id === person.current_department_id).name,
        })),
      ];
    if (sql.includes('FROM office_membership') || sql.includes('FROM org_unit')) return [[]];
    if (sql.includes('FROM mdm_publications'))
      return [sql.includes('WHERE request_id') && receipt ? [receipt] : []];
    if (sql.startsWith('INSERT INTO mdm_publications')) {
      receipt = {
        id: '10',
        publication_ref: args[0],
        published_by_person_id: '3',
        payload_json: args.at(-2),
      };
      return [{}];
    }
    if (sql.includes('LAST_INSERT_ID')) return [[{ id: '10' }]];
    if (sql.startsWith('INSERT INTO mdm_version_log')) return [{}];
    throw Error('Unexpected directory adapter operation');
  });
  // Substitute the database planner and persistence, leaving the HTTP session,
  // change normalization, identity scope, hash and idempotency logic in place.
  const publication = mdm('./server/publicationRepository');
  publication.directoryPlan = async () => ({
    summary: { added: 0, updated: 1, unchanged: 0, removed: 0 },
    errors: [],
    reviewChanges: [
      {
        row: 2,
        key: 'EMP3',
        action: 'updated',
        fields: [{ field: 'department_name', before: '示例部门1', after: '示例部门2' }],
      },
    ],
    changes: [{ desired: { ...people[0], current_department_id: '2', job_title: '新岗位' } }],
  });
  publication.applyDirectory = async (_db, _kind, changes) => {
    people[0] = changes[0].desired;
  };
  const repo = mdm('./server/directoryRepository');
  repo.lockDirectoryActor = async (_db, user) => ({ personId: user.personId });
  const { createDirectoryApp } = mdm('../organization-directory-service/server.cjs');
  const user = { name: '示例', accountId: '2', personId: '3', authVersion: '1', directoryAccess: 'maintain' };
  const { app } = createDirectoryApp({
    pool,
    mdm: { current: async () => ({ ...user }), login: async () => fixture() },
    secret: fixture(),
    formal: null,
  });
  await withApi('org-directory', createServer(app), async (api) => {
    await api('/api/session/login', { body: { loginName: 'fixture', password: fixture() } });
    const base = '/api/directory';
    const initial = await api(base + '/v1');
    const input = {
      entity: 'person',
      operation: 'update',
      id: '3',
      record_transfer: true,
      reason: '隔离调岗验证',
      values: { current_department_id: '2', job_title: '新岗位' },
      expected_snapshot_hash: initial.snapshot_hash,
    };
    const preview = await api(base + '/preview', { body: input });
    await api(base + '/preview', {
      body: { ...input, values: { employee_no: 'EMP4' } },
      expect: 422,
      rejectInput: true,
    });
    assert.equal(preview.errors.length, 0);
    const body = { ...input, request_id: randomUUID(), request_hash: preview.request_hash };
    await api(base + '/changes', { body: { ...body, request_hash: '0'.repeat(64) }, expect: 409 });
    const saved = await api(base + '/changes', { body, expect: 201 });
    assert.equal(saved.entity_id, '3');
    assert.equal((await api(base + '/changes', { body })).idempotent, true);
    const after = await api(base + '/v1');
    assert.equal(after.persons[0].current_department_id, '2');
    user.directoryAccess = 'read';
    await api(base + '/preview', { body: input, expect: 403 });
  });
}

async function work() {
  // The SQL file defines the projection, and the table consumes a subset.
  // Match both without evaluating a query or assuming undocumented column types.
  const service = join(project, 'apps/order-reconciliation-service');
  const sql = await readFile(join(service, 'sql/mes-work-in-progress.sql'), 'utf8');
  const table = await readFile(join(service, 'public/work-in-progress.html'), 'utf8');
  const projected = Array.from(sql.matchAll(/\bAS\s+(\w+),\s*$/gim), (m) => m[1]);
  const displayed = Array.from(table.matchAll(/data-field="(\w+)"/g), (m) => m[1]);
  assert(
    projected.length && displayed.length && displayed.every((field) => projected.includes(field)),
    'Work table/SQL mismatch'
  );
  const spec = await read(join(here, 'order-reconciliation.openapi.json'));
  for (const path of ['/api/work-in-progress', '/api/work-in-progress/export']) {
    const row = spec.paths[path].get.responses[200].content['application/json'].schema.properties.rows.items;
    assert.deepEqual(new Set(row.required), new Set(projected), path + ' required SQL aliases');
    assert.deepEqual(
      new Set(Object.keys(row.properties)),
      new Set(projected),
      path + ' declared SQL aliases'
    );
  }
  const row = Object.fromEntries(projected.map((field) => [field, null]));
  row.productionNumber = 'fixture';
  row.launchedQuantity = '1000000000000000.00001';
  const source = new URL('../../apps/order-reconciliation-service/source-node.mjs', import.meta.url).href;
  let replaced = false;
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url !== source) return nextLoad(url, context);
      replaced = true;
      return {
        format: 'module',
        shortCircuit: true,
        source:
          'export function readNodeDataset(){throw Error("Not a batch fixture")}' +
          'export function readU8MaterialReadiness(){throw Error("Not a readiness fixture")}' +
          'export function readMesWorkInProgress({offset,pageSize}){return {total:1,rows:offset || !pageSize ? []:[' +
          JSON.stringify(row) +
          ']}}',
      };
    },
  });
  const { createOrderServer } = await import('../../apps/order-reconciliation-service/server.mjs');
  assert(replaced, 'Missing isolated work-in-progress provider');
  try {
    for (const driver of ['node', 'embedded']) {
      process.env.ORDER_DB_DRIVER = driver;
      const root = await mkdtemp(join(runtimeRoot, 'orders-' + driver + '-'));
      const server = await createOrderServer({ root, runnerOverride: { active: null } });
      await withApi('order-reconciliation', server, async (api, validators) => {
        const path = '/api/work-in-progress';
        const result = await api(path, { query: { page: '2' } });
        assert.equal(result.page, 1);
        assert.deepEqual(result.rows[0], row);
        assert.deepEqual((await api(path + '/export')).rows, result.rows);
        assert.equal(validators.getApiWorkInProgress_response200({ ...result, total: '1' }), false);
        const missing = { ...row };
        delete missing.productionNumber;
        assert(!validators.getApiWorkInProgress_response200({ ...result, rows: [missing] }));
        await api(path, { query: { page: '0' }, expect: 400, rejectInput: true });
      });
    }
  } finally {
    hook.deregister();
  }
}

async function duties() {
  const { handleResponsibility } =
    await import('../../apps/data-lineage-review-service/responsibility-routes.mjs');
  const { Store, fieldId, ReviewError } = await import('../../apps/data-lineage-review-service/store.mjs');
  const digest = fixture(),
    field = { id: fieldId('sample', 'T', 'col'), system: 'sample', table: 'T', name: 'col' };
  const store = new Store(await mkdtemp(join(runtimeRoot, 'matrix-contracts-')), {
    digest,
    catalog: { fields: [field] },
  });
  const context = {
    store,
    digest,
    reviewDigest: () => digest,
    fields: new Map([[field.id, field]]),
    fieldCatalogs: [],
    positions: { digest, options: new Map() },
    readSubmission: async (request) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      return JSON.parse(raw);
    },
    json: (res, status, value) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value)),
  };
  const server = createServer(async (req, res) => {
    try {
      const handled = await handleResponsibility(
        req,
        res,
        new URL(req.url, 'http://' + req.headers.host),
        context
      );
      assert(handled);
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error;
      context.json(res, error.status, { message: error.message });
    }
  });
  try {
    await withApi('field-responsibility-review', server, async (api) => {
      const route = '/api/fields/{id}/matrix',
        params = { id: field.id };
      const { scope } = await api(route, { params });
      const selections = Object.fromEntries(
        ['create', 'read', 'update', 'retire'].map((action) => [action, { R: [], A: [], C: [], I: [] }])
      );
      const body = {
        scope,
        catalogDigest: digest,
        positionCatalogDigest: digest,
        submissionId: randomUUID(),
        expectedVersion: 0,
        selections,
        completed: true,
      };
      await api(route, { params, body: { ...body, masterData: true }, expect: 409, rejectInput: true });
      const { review } = await api(route, { params, body });
      assert.equal(review.completed, true);
      assert.equal(review.version, 1);
      await api(route, { params, body: { ...body, submissionId: randomUUID() }, expect: 409 });
      assert.equal((await api(route, { params, query: { history: '1' } })).history.length, 1);
      const exported = await api('/api/responsibilities/export');
      assert.equal(exported.sourceCatalogs[0].history[0].version, 1);
    });
  } finally {
    store.close();
  }
}

const checks = { master, directory, work, duties };
const task = process.argv[2];
if (task) {
  assert.equal(
    process.env.INFOMAT_CONTRACT_FIXTURE,
    '1',
    'Use node architecture/contracts/verify-actions.mjs without arguments'
  );
  assert(Object.hasOwn(checks, task));
  await checks[task]();
} else {
  const catalog = await read(join(project, 'apps/infomat-portal/portal-catalog.json'));
  assert(!catalog.entries.some((app) => app.id === 'mdm-platform' || app.port === 3000));
  const { pages } = mdm('./shared/browserProtocol.js');
  for (const route of ['/app/inventory', '/app/editions']) assert(pages.some((page) => page.href === route));
  for (const [keyword, id, route] of jobs) {
    const entry = catalog.entries.find((app) => app.id === id);
    assert(
      entry.actions.some((action) => action.route === route && action.keywords.includes(keyword)),
      keyword
    );
  }
  for (const id of Object.keys(checks)) child(import.meta.filename, id);
  child('pmo/gantt-react/verify-workspace.mjs', '--contracts');
  console.log('PASS portal action contracts ' + jobs.map(([word]) => word).join(' / '));
}
