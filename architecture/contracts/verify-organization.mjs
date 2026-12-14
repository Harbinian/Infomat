// Isolated HTTP checks for the real directory repositories, with synthetic identities and storage.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { directoryStore, subjectId } from './verify-organization-store.mjs';
import { createExchangeCheck } from './verify-exchange.mjs';
process.env = {};
const require = createRequire(new URL('../../apps/mdm-platform/package.json', import.meta.url));
const { createDirectoryApp } = require('../organization-directory-service/server.cjs');
const { Workbook } = require('exceljs');
const check = await createExchangeCheck('org-directory');
const store = directoryStore();
const token = () => randomBytes(32).toString('hex');
const key = token();
const integrationEnv = {};
const user = {
  personId: '1',
  accountId: '11',
  authVersion: '1',
  name: '演练经办',
  directoryAccess: 'maintain',
};
let fault = 0,
  cookie = '',
  csrf = '';
const mdm = {
  async current() {
    return { ...user };
  },
  async logout() {},
  async verifyPeer() {
    if (fault) throw Error('offline');
  },
  async login() {
    if (fault) throw Object.assign(Error('fixture'), { statusCode: fault, code: 'DIRECTORY_LOGIN_FAILED' });
    return token();
  },
};
const { app } = createDirectoryApp({ pool: store.pool, secret: token(), mdm, integrationEnv });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
async function call(path, status = 200, input, invalid = '') {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (path.startsWith('integration')) headers.Authorization = 'Bearer ' + key;
  let body = input;
  if (input !== undefined) {
    if (csrf) headers['X-CSRF-Token'] = csrf;
    if (input !== null && !(input instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(input);
    }
  }
  const req = new Request(origin + '/api/' + path, {
    method: input === undefined ? 'GET' : 'POST',
    body,
    headers,
    redirect: 'error',
  });
  const res = await fetch(req.clone());
  store.check();
  assert.equal(res.status, status, path + ' returned ' + res.status + ' expected ' + status);
  await check.verify(req, res, { invalid });
  if (status === 204) return;
  if (res.headers.get('content-type').includes('spreadsheet')) {
    assert.match(res.headers.get('content-disposition'), /\.xlsx/);
    const book = new Workbook();
    await book.xlsx.load(await res.arrayBuffer());
    return book.worksheets[0];
  }
  if (!res.headers.get('content-type').includes('json')) return;
  const data = await res.json();
  if (path === 'session/login' && res.ok) {
    cookie = res.headers.get('set-cookie').split(';')[0];
    csrf = data.csrfToken;
  }
  return data;
}
const base = 'directory/',
  snapshot = base + 'v1',
  preview = base + 'preview',
  save = base + 'changes',
  history = base + 'persons/' + subjectId + '/transfers',
  download = base + 'transfers/export',
  audit = base + 'audit?kind=roster',
  detail = base + 'audit/1',
  imp = base + 'import/',
  template = imp + 'template?kind=transfer_history';
const login = 'session/login',
  credentials = { loginName: 'TEST01', password: token() };
const input = {
  entity: 'person',
  operation: 'update',
  id: subjectId,
  values: { current_department_id: '2', job_title: '新岗位' },
  reason: '隔离调岗验证',
  record_transfer: true,
  expected_snapshot_hash: token(),
};
const form = new FormData();
const values = {
  employee_no: 'TEST02',
  effective_date: '2020-01-10',
  before_department_name: '历史甲部门',
  before_department_code: 'H1',
  before_job_title: '历史甲岗位',
  after_department_name: '历史乙部门',
  after_department_code: 'H2',
  after_job_title: '历史乙岗位',
  transfer_reason: '历史调岗补录',
};
async function atomic(path, body) {
  const before = store.counts(),
    hash = (await call(snapshot)).snapshot_hash;
  store.failAudit(true);
  try {
    await call(path, 503, body);
  } finally {
    store.failAudit(false);
  }
  assert.deepEqual(store.counts(), before);
  assert.equal((await call(snapshot)).snapshot_hash, hash);
  await call(path, 201, body);
  await call(path, 200, body);
  assert.deepEqual(
    store.counts(),
    before.map((x) => x + 1)
  );
}
try {
  await call('health');
  fault = 503;
  await call('health', 503);
  for (fault of [401, 429, 503]) await call(login, fault, credentials);
  fault = 0;
  await call(login, 400, {}, 'body');
  user.directoryAccess = 'none';
  await call(login, 403, credentials);
  await call('session', 401);
  await call('research-attendance/directory', 401);
  await call('session/logout', 403, null, 'header');
  user.directoryAccess = 'maintain';
  await call(login, 200, credentials);
  await call('session');
  const initial = await call(snapshot + '?include_contacts=true');
  input.expected_snapshot_hash = initial.snapshot_hash;
  assert.equal(initial.persons.find((p) => p.person_id === subjectId).mobile, 'sample-only');
  const result = await call(preview, 200, input);
  assert.deepEqual(result.errors, []);
  const change = { ...input, request_id: randomUUID(), request_hash: result.request_hash };
  await call(save, 409, { ...change, request_hash: token() });
  await atomic(save, change);
  await call(preview, 409, { ...input, values: { job_title: '过期修改' } });
  for (const path of [preview, save]) await call(path, 422, {}, 'body');
  assert.equal((await call(history)).rows.length, 1);
  assert.equal((await call(audit)).rows.length, 1);
  await call(detail);
  await call(base + 'audit/999', 404);
  const book = new Workbook(),
    sheet = book.addWorksheet('合成调岗');
  const headers = (await call(template)).getRow(1).values.slice(1);
  sheet.addRow(headers);
  sheet.addRow(
    require('../organization-directory-service/transfer-batch.cjs').transferFields.transfer_history.map(
      ({ key }) => values[key] || ''
    )
  );
  form.append('file', new Blob([await book.xlsx.writeBuffer()]), 'fixture.xlsx');
  form.set('kind', 'transfer_history');
  const parsed = await call(imp + 'parse', 200, form);
  form.set('mapping', JSON.stringify(parsed.suggestedMapping));
  form.set('title', '合成历史');
  form.set('reason', '补录历史');
  const batch = await call(imp + 'preview', 200, form);
  assert.deepEqual(batch.errors, []);
  form.set('confirmed', 'true');
  form.set('checked', JSON.stringify(batch.checked));
  form.set('checkToken', token());
  await call(imp + 'commit', 409, form);
  form.set('checkToken', batch.checkToken);
  const after = await call(snapshot);
  await atomic(imp + 'commit', form);
  assert.deepEqual(await call(snapshot), after);
  assert.equal((await call(history)).rows.length, 2);
  for (const suffix of ['', '?person_id=' + subjectId, '?person_id=1']) {
    const rows = (await call(download + suffix)).getSheetValues();
    assert.equal(rows.length, suffix === '?person_id=1' ? 2 : 4);
    if (rows.length === 4)
      for (const term of ['历史甲岗位', '新岗位', 'TEST02']) assert(JSON.stringify(rows).includes(term));
  }
  for (const path of [
    history + '?before=x',
    download + '?person_id=x',
    base + 'audit?kind=x',
    imp + 'template?kind=x',
  ])
    await call(path, 422, undefined, 'query');
  for (const step of ['parse', 'preview', 'commit']) await call(imp + step, 422, new FormData(), 'body');
  const rename = {
    entity: 'department',
    operation: 'update',
    id: '2',
    values: { name: '合成新乙组' },
    reason: '隔离组织验证',
    expected_snapshot_hash: after.snapshot_hash,
  };
  const plan = await call(preview, 200, rename);
  assert.deepEqual(plan.errors, []);
  await atomic(save, { ...rename, request_id: randomUUID(), request_hash: plan.request_hash });
  assert.equal((await call(snapshot)).departments.find((d) => d.id === '2').name, rename.values.name);
  assert.equal((await call(base + 'audit?kind=organization')).rows.length, 1);
  user.directoryAccess = 'read';
  for (const path of [snapshot, 'research-attendance/directory'])
    assert(!JSON.stringify(await call(path)).includes('sample-only'));
  for (const status of [403, 401]) {
    if (status === 401) user.directoryAccess = 'none';
    for (const path of [snapshot + '?include_contacts=true', history, download, audit, detail, template])
      await call(path, status);
    for (const [path, data] of [
      [preview, input],
      [save, change],
      ...['parse', 'preview', 'commit'].map((step) => [imp + step, form]),
    ]) {
      user.directoryAccess = 'maintain';
      await call(login, 200, credentials);
      user.directoryAccess = status === 401 ? 'none' : 'read';
      await call(path, status, data);
    }
  }
  user.directoryAccess = 'maintain';
  await call(login, 200, credentials);
  await call('session/logout', 204, null);
  for (const path of ['integration/v1/directory', 'integration/v1/directory/employees']) {
    integrationEnv.DIRECTORY_INTEGRATION_ENABLED = '0';
    await call(path, 503);
    integrationEnv.DIRECTORY_INTEGRATION_ENABLED = '1';
    for (const status of [401, 403, 200]) {
      integrationEnv.DIRECTORY_API_CLIENTS_JSON = JSON.stringify([
        {
          client_id: 'fixture',
          enabled: status !== 401,
          token_sha256: createHash('sha256').update(key).digest('hex'),
          expires_at: new Date(Date.now() + 60000).toISOString(),
          employee_changes: status === 200,
          directory_snapshot: status === 200,
        },
      ]);
      const data = await call(path, status);
      if (status === 200) {
        assert(!JSON.stringify(data).includes('sample-only'));
        assert(JSON.stringify(data).includes('TEST02'));
      }
    }
  }
  check.report();
} finally {
  server.close();
  store.close();
}
