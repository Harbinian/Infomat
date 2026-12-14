// Dedicated process. Real application routes, synthetic session subjects, isolated SQL adapter.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { masterStore } from './verify-master-store.mjs';
import { createExchangeCheck } from './verify-exchange.mjs';
const token = () => randomBytes(32).toString('hex');
process.env = {
  NODE_ENV: 'test',
  MDM_ALLOW_LEGACY_TEST_MODE: '1',
  MDM_DB_PATH: ':memory:',
  MDM_IDENTITY_READ_MODEL: 'mysql',
  SESSION_SECRET: token(),
  MYSQL_DATABASE: 'fixture',
  ENTERPRISE_ACCOUNT_ADMIN_PERSON_ID: '1',
  ENTERPRISE_SUPERVISOR_PERSON_ID: '2',
  ENTERPRISE_HR_AUTHORIZER_PERSON_IDS: '3',
  ENTERPRISE_HR_DEPARTMENT_ID: '1',
  ENTERPRISE_INVENTORY_TECHNICIAN_PERSON_IDS: '2',
  ENTERPRISE_INVENTORY_RULE_PERSON_IDS: '2',
  ENTERPRISE_ERP_MAPPING_PERSON_IDS: '2',
  ENTERPRISE_REGISTRY_RECORDER_PERSON_IDS: '2',
};
const require = createRequire(new URL('../../apps/mdm-platform/server/index.js', import.meta.url));
const check = await createExchangeCheck('mdm-platform');
const store = masterStore();
require('./mysqlPoolRegistry').createRegisteredPool = () => store.pool;
require('./boundedMysql').withMysqlTransactionDeadline = store.transaction;
require('./runtimeVersion').runtimeVersion = () => ({
  packageVersion: 'fixture',
  sourceDigest: token(),
  checkoutHead: 'fixture',
});
require('./readiness').createReadiness = () => ({ check: async () => ({ ready: true }) });
let paired = false;
require('./directoryAuthorityLock').formalDirectoryConfig = () =>
  paired ? { deploymentId: 'fixture' } : null;
const auth = require('./auth');
const generate = require('./passwordPolicy').generateInitialPassword;
const password = generate();
const hash = auth.hashPassword(password);
function user(id) {
  return {
    id,
    accountId: id,
    personId: id,
    authVersion: 1,
    name: 'Actor' + id,
    employeeNo: 'TEST' + id,
    role: 'fixture',
    permissions: [],
    rbacRoles: [],
    roleCodes: [],
  };
}
const repo = {
  getUserByLoginName: (name) => ({ ...user(Number(name.slice(4))), password_hash: hash }),
  recordSuccessfulLogin() {},
  getCurrentUserPayload: (session) => user(session.personId),
  validateSession: (session) => ({
    valid: [1, 2, 3].includes(session.personId),
    user: user(session.personId),
  }),
  getPasswordStatus: () => ({ is_default_password: false }),
  getPasswordCredential: () => ({ password_hash: hash }),
  updateOwnPassword: (_id, value) => value !== hash,
};
auth.setIdentityRepositoryFactory(() => repo);
require('./routes/org').setIdentityRepositoryFactory(() => repo);
const app = require('./index');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let cookie = '',
  csrf = '';
async function call(path, input, status = 200, method = input === undefined ? 'GET' : 'POST') {
  const headers = { origin, cookie, 'X-CSRF-Token': csrf };
  let body = input;
  if (input !== undefined && !(input instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(input);
  }
  const req = new Request(origin + '/api/' + path, { method, headers, body, redirect: 'error' });
  const res = await fetch(req.clone());
  store.check();
  assert.equal(res.status, status, path + ' returned ' + res.status + ' expected ' + status);
  await check.verify(req, res);
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
  if (res.headers.get('content-type').includes('spreadsheet')) {
    const book = new (require('exceljs').Workbook)();
    await book.xlsx.load(await res.arrayBuffer());
    return book;
  }
  return res.json();
}
const accounts = 'master/accounts',
  registry = 'master/registry',
  editions = 'master/editions',
  stock = editions + '/inventory';
async function login(id) {
  if (cookie) {
    await call('org/logout', undefined, 200, 'POST');
    assert.equal((await call('org/session')).authenticated, false);
  }
  await call('org/login', { loginName: 'TEST' + id, password });
  csrf = (await call('csrf-token')).csrfToken;
  assert.equal((await call('org/me')).id, id);
  return call(accounts + '/me');
}
async function download(path) {
  const data = await call(path + '?format=json');
  const book = await call(path + '?format=xlsx');
  assert.deepEqual(
    book.worksheets[0]
      .getSheetValues()
      .slice(1)
      .map((row) => row.slice(1)),
    [data.headers, ...data.rows]
  );
  return data;
}
try {
  await call('health');
  await call('ready');
  paired = true;
  await call('directory/formal-peer');
  paired = false;
  process.env.DIRECTORY_SPLIT_ISOLATED = '1';
  await call('directory/isolated-peer');
  delete process.env.DIRECTORY_SPLIT_ISOLATED;
  const admin = await login(1);
  assert(admin.canManageAccounts && !admin.canGrantCategories);
  let target = (await call(accounts)).accounts.find((x) => x.personId === '4');
  for (const [action, status] of [
    ['open', 'pending_activation'],
    ['activate', 'active'],
    ['disable', 'disabled'],
    ['enable', 'active'],
    ['reset-password', 'active'],
  ]) {
    const data = await call(
      accounts + '/4/' + action,
      {
        expectedAccountId: target.accountId,
        expectedStatus: target.status,
        expectedAuthVersion: target.authVersion,
      },
      action === 'open' ? 201 : 200
    );
    target = data.account;
    assert.equal(target.status, status);
  }
  const hr = await login(3);
  assert(hr.canGrantDirectoryAccess && !hr.canManageAccounts);
  const access = accounts + '/directory-access';
  await call(access + '/' + target.accountId, { level: 'read', expectedRevision: '0' }, 200, 'PUT');
  assert.equal((await call(access)).accounts.find((x) => x.accountId === target.accountId).level, 'read');
  const supervisor = await login(2);
  assert(supervisor.canGrantCategories && !supervisor.canManageAccounts);
  const grant = accounts + '/4/grants/inventory';
  const assigned = await call(
    grant,
    { expectedAccountId: target.accountId, granted: true, expectedGranted: false },
    200,
    'PUT'
  );
  assert.deepEqual(assigned.account.categoryGrants, ['inventory']);
  const revoked = await call(
    grant,
    {
      expectedAccountId: target.accountId,
      granted: false,
      expectedGranted: true,
      expectedGrantRevision: assigned.account.grantRevisions.inventory,
    },
    200,
    'PUT'
  );
  assert.deepEqual(revoked.account.categoryGrants, []);
  const { id: objectId } = await call(registry + '/objects', { name: '合成对象', meaning: '演练' });
  await call(registry + '/objects/' + objectId + '/decision', {
    recognized: true,
    basis: 'fixture',
    expectedRevision: 1,
  });
  await call(registry + '/standards', {
    objectId,
    title: 'fixture',
    version: '1',
    policy: 'fixture',
    approvedBy: 'fixture',
    approvalEvidence: 'fixture',
    effectiveOn: '2026-01-01',
    definition: 'fixture',
  });
  await call(registry + '/usages', { objectId, consumer: 'fixture', purpose: 'fixture' });
  const issue = { objectId, kind: 'fixture', description: 'fixture', evidence: 'fixture' };
  const { id } = await call(registry + '/issues', issue);
  await call(registry + '/issues/' + id, { ...issue, expectedRevision: 1, outcome: 'done' }, 200, 'PATCH');
  assert.deepEqual(
    (await call(registry + '/history/' + id)).history.map((x) => x.revision),
    [2, 1]
  );
  const book = await call(registry + '/import/template.xlsx');
  book.worksheets[0].addRow(['A', '合成对象二', '演练']);
  const form = new FormData();
  form.set('file', new Blob([await book.xlsx.writeBuffer()]), 'fixture.xlsx');
  const preview = await call(registry + '/import/preview', form);
  assert(preview.canImport);
  form.set('digest', preview.digest);
  assert.equal((await call(registry + '/import/confirm', form)).count, 1);
  assert.equal((await call(registry)).objects.length, 2);
  store.allowFile(objectId);
  const files = editions + '/files/';
  const { categories } = await call(files + 'setup');
  const file = files + categories[0].key + '/';
  const csv = new FormData();
  csv.set('file', new Blob(['code,name\n001,Fixture']), 'fixture.csv');
  const filePreview = await call(file + 'preview', csv);
  csv.set('check', filePreview.check);
  csv.set('requestId', randomUUID());
  csv.set('confirmed', 'true');
  assert.equal((await call(file + 'confirm', csv)).version, 1);
  const rule = {
    confirmed: true,
    ruleRef: 'fixture',
    categoryName: '示例件',
    basis: 'fixture',
    baselineBasis: 'fixture',
    effectiveFrom: '2020-01-01 00:00:00',
    prefix: 'T',
    suffix: '',
    firstSerial: '1',
    lastSerial: '9',
    width: 3,
    identityFields: ['等级'],
  };
  await call(stock + '/rules', rule);
  await call(stock + '/rules');
  await call(stock + '/setup');
  const item = {
    name: 'fixture',
    categoryName: rule.categoryName,
    unit: '件',
    reason: 'fixture',
    identityValues: { 等级: '甲' },
  };
  const draft = await call(stock + '/preview', item);
  const submit = { ...item, confirmed: true, requestId: randomUUID(), check: draft.check };
  await call(stock + '/confirm', { ...submit, check: token() }, 409);
  const saved = await call(stock + '/confirm', submit);
  assert.equal(saved.code, 'T001');
  assert.equal((await call(stock + '/search?q=T001')).rows.length, 1);
  const mapping = stock + '/T001/mappings';
  const input = { accountSet: '333', erpCode: '0003', basis: 'fixture' };
  await call(mapping, input);
  assert.deepEqual((await call(mapping)).rows, [input]);
  const lookup = mapping + '/333';
  assert.deepEqual((await call(lookup)).rows, [input]);
  await call(stock + '/unknown/mappings/333', undefined, 404);
  await call(stock + '/%20/mappings/333', undefined, 422);
  for (const [code, status] of [
    ['ER_NO_SUCH_TABLE', 503],
    ['fixture', 500],
  ]) {
    store.fail(code);
    await call(lookup, undefined, status);
  }
  store.fail(null);
  store.pool
    .getConnection()
    .execute(
      "INSERT INTO enterprise_inventory_erp(account_set,erp_code,inventory_code) VALUES('333','0003','other')"
    );
  await call(lookup, undefined, 409);
  const version = editions + '/' + saved.editionId;
  assert.equal((await call(editions + '?category=inventory')).rows[0].id, saved.editionId);
  assert.deepEqual(await download(version + '/download'), await call(version));
  assert.equal((await download(editions + '/employees/current/download')).rows[0].length, 4);
  await login(1);
  await call(version + '/download?format=json', undefined, 404);
  await call(lookup, undefined, 403);
  await call(stock + '/preview', item, 403);
  await call('org/me/password-status');
  await call('org/me/password', { current_password: password, new_password: generate() });
  check.report();
} finally {
  server.close();
  store.close();
}
