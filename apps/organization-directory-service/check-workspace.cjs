const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createRequire } = require('node:module');
const mdm = createRequire(require.resolve('../mdm-platform/package.json'));
const { landing, paths, organizationTree } = require('./public/directory-navigation.mjs');
const { pages } = require('../mdm-platform/shared/browserProtocol');
const random = () => randomBytes(24).toString('hex');

function checkRoutes() {
  assert.equal(pages.find((page) => page.href === '/app/permissions').navigation, null);
  for (const target of ['workbench', 'permissions', 'editions', 'inventory'])
    assert(pages.some((page) => page.href === '/app/' + target));
  for (const [target, path] of Object.entries(paths)) {
    assert.deepEqual(landing(path, true), { target, denied: false });
    if (['batch', 'audit', 'transfer'].includes(target))
      assert.deepEqual(landing(path, false), { target: 'person', denied: true });
  }
  const directory = {
    departments: [
      { id: '1', name: '总部门' },
      { id: '2', parent_id: '1', name: '部门' },
      { id: '3', parent_id: '3', name: '旧记录' },
      { id: '4', parent_id: '5' },
      { id: '5', parent_id: '4' },
    ],
    offices: [
      { id: '1', name: '档案室', department_id: '2' },
      { id: '2', name: '未归属', department_id: '9' },
    ],
  };
  const tree = organizationTree(directory);
  assert.equal(tree.root[0].children[0].children[0].row.name, '档案室');
  assert.equal(tree.unresolved.length, 4);
  assert.equal(organizationTree(directory, '档案室').root[0].children[0].children.length, 1);
  assert.equal(organizationTree(directory, '未知').root.length, 0);
  console.log('PAIRED_ROUTES_AND_TREE_PASS');
}

async function launch(env) {
  const child = fork(require.resolve('../mdm-platform/server/pairedDirectory.js'), [], {
    env,
    windowsHide: true,
    silent: true,
  });
  const exit = once(child, 'exit');
  child.stdout.resume();
  child.stderr.resume();
  const stop = async () => {
    if (child.exitCode === null && child.connected) child.send('stop', () => {});
    await Promise.race([
      exit,
      delay(9000, null, { ref: false }).then(() => {
        if (child.exitCode === null) child.kill();
      }),
    ]);
    await exit;
  };
  const ports = await Promise.race([
    once(child, 'message').then(([message]) => message),
    exit.then(() => null),
    delay(15000, null, { ref: false }),
  ]);
  if (!ports) {
    await stop();
    throw new Error('PAIRED_START_FAILED');
  }
  return {
    master: 'http://127.0.0.1:' + ports.master,
    directory: 'http://127.0.0.1:' + ports.directory,
    stop,
  };
}

const fixtureLogin = process.argv.find((arg) => arg.startsWith('--fixture-login='))?.slice(16) ?? 'HR01';
function fixturePassword() {
  if (fixtureLogin === 'HR01') return random();
  assert(process.argv.includes('--edge') && /^\d{1,16}$/.test(fixtureLogin));
  const bytes = require('node:child_process').execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-Command',
      `
    Add-Type -AssemblyName PresentationFramework
    $window = New-Object Windows.Window
    $window.Title = 'Infomat 3000 / 3130'
    $window.WindowStartupLocation = 'CenterScreen'
    $window.SizeToContent = 'WidthAndHeight'
    $window.Topmost = $true
    $panel = New-Object Windows.Controls.StackPanel
    $panel.Margin = 24
    $label = New-Object Windows.Controls.TextBlock
    $label.Text = '隔离账号 ${fixtureLogin} · 请设置一次性测试密码，请勿使用正式密码'
    $box = New-Object Windows.Controls.PasswordBox
    $box.Margin = '0,14,0,14'
    $box.MaxLength = 18
    $button = New-Object Windows.Controls.Button
    $button.Content = '设置并登录临时账号（8 至 18 位）'
    $button.IsDefault = $true
    $button.IsEnabled = $false
    $box.Add_PasswordChanged({ $button.IsEnabled = $box.SecurePassword.Length -ge 8 -and $box.Password.Trim() -eq $box.Password })
    $button.Add_Click({ $window.DialogResult = $true })
    foreach ($item in @($label,$box,$button)) { [void]$panel.Children.Add($item) }
    $window.Content = $panel
    $window.Add_ContentRendered({ [void]$box.Focus() })
    if ($window.ShowDialog()) {
      $bytes = [Text.Encoding]::UTF8.GetBytes($box.Password)
      $box.Clear()
      [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)
      [Array]::Clear($bytes,0,$bytes.Length)
    }
    `,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  if (!bytes.length) throw Error('FIXTURE_CANCELLED');
  try {
    return bytes.toString('utf8');
  } finally {
    bytes.fill(0);
  }
}

async function seed(pool, env, webPassword, viewerPassword) {
  const { mdmMysqlSchemaSql, splitSqlStatements } = mdm('./server/mysqlSchema');
  for (const sql of splitSqlStatements(mdmMysqlSchemaSql())) await pool.execute(sql);
  await mdm('./server/sessionMigration').manageSessionSchema(pool, 'apply');
  await mdm('./server/todoTermSourceMigration').manageTodoTermSource(pool, 'apply');
  await mdm('./server/identityMysqlRepository').makeIdentityMysqlRepository(pool).initSchema();
  for (const sql of mdm('./server/enterpriseSchema').statements) await pool.query(sql);
  await pool.query(
    "INSERT INTO departments (id,code,name,path) VALUES (91,'HR','示例行政部','/91/'),(92,'B','示例技术部','/92/')"
  );
  await pool.query(
    "INSERT INTO departments (id,code,name,parent_id,path) VALUES (93,'C','示例研发组',92,'/92/93/')"
  );
  await pool.query(
    "INSERT INTO person(person_id,employee_no,person_name,current_department_id) VALUES (81,?,'演练维护员',91),(82,'READ01','演练查阅员',91),(9007199254741001,'TEST01','合成员工',92)",
    [fixtureLogin]
  );
  const hash = mdm('bcryptjs').hashSync(webPassword, 10);
  await pool.query("UPDATE person SET email='sample@example.invalid' WHERE employee_no='TEST01'");
  await pool.execute(
    "INSERT INTO user_accounts(account_id,person_id,login_name,password_hash,account_status) VALUES (81,81,?,?,'active'),(82,82,'READ01',?,'active')",
    [fixtureLogin, hash, mdm('bcryptjs').hashSync(viewerPassword, 10)]
  );
  await pool.execute(
    "INSERT INTO person_roles(person_id,role_id,scope_type,authorization_basis,effective_from) SELECT 81,role_id,'global','合成授权',CURRENT_DATE FROM roles WHERE role_code='hr_directory_manager'"
  );
  await pool.execute(
    "INSERT INTO enterprise_directory_decisions(target_account_id,actor_account_id,actor_person_id,access_level) VALUES(82,81,81,'read')"
  );
  await pool.execute(
    "INSERT INTO enterprise_category_grants(account_id,category_key) VALUES(82,'employees')"
  );
  const repository = mdm('./server/directoryRepository').makeDirectoryRepository(pool);
  const actor = { personId: 81, accountId: 81, authVersion: 1 };
  const current = await repository.snapshot();
  const change = {
    entity: 'office',
    operation: 'create',
    values: { code: 'ROOM', name: '示例办公室', department_id: '93', status: 'active' },
    reason: '历史测试',
    expected_snapshot_hash: current.snapshot_hash,
  };
  const preview = await repository.preview(change, actor);
  assert.deepEqual(preview.errors, []);
  await repository.save({ ...change, request_hash: preview.request_hash, request_id: randomUUID() }, actor);
  await require('./mysql-layout.cjs').prepareLocalDirectoryLayout(pool, env);
}

async function checkHTTP(runtime, webPassword, token, viewerPassword) {
  const { master, directory } = runtime;
  assert.equal((await fetch(master + '/api/ready')).status, 200);
  assert.equal((await fetch(directory + '/api/health')).status, 200);
  for (const path of Object.values(paths)) {
    const response = await fetch(directory + path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /id="login-title"/);
  }
  assert.equal((await fetch(directory + '/not-a-view')).status, 404);
  const get = (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  async function session(base, name) {
    const result = await get(base + (base === master ? '/api/org/login' : '/api/session/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({
        loginName: name,
        password: name === fixtureLogin ? webPassword : viewerPassword,
      }),
    });
    assert.equal(result.status, 200);
    const cookie = result.headers.getSetCookie()[0].split(';')[0];
    const data = await result.json();
    return (path, body, csrf = true) =>
      get(base + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          cookie,
          origin: base,
          ...(body && csrf ? { 'X-CSRF-Token': data.csrfToken } : {}),
          ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
        },
        body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
      });
  }
  const hr = await session(directory, fixtureLogin),
    viewer = await session(directory, 'READ01'),
    masterHr = await session(master, fixtureLogin),
    read = await session(master, 'READ01');
  assert.equal((await hr('/api/directory/changes', {}, false)).status, 403);
  assert.equal((await get(directory + '/api/integration/v1/directory/employees')).status, 401);
  const publicDirectory = await (await viewer('/api/directory/v1')).json();
  assert.equal(publicDirectory.canMaintain, false);
  assert.equal(publicDirectory.persons.length, 3);
  for (const person of publicDirectory.persons) {
    for (const column of ['email', 'mobile']) assert(!Object.hasOwn(person, column));
  }
  const tools = await (await viewer('/api/research-attendance/directory')).json();
  assert.deepEqual(Object.keys(tools.persons[0]).sort(), [
    'current_department_id',
    'employee_no',
    'office_ids',
    'person_name',
  ]);
  for (const path of [
    '/api/directory/v1?include_contacts=true',
    '/api/directory/transfers/export',
    '/api/directory/audit?kind=roster',
    '/api/directory/persons/9007199254741001/transfers',
    '/api/directory/import/template?kind=transfer_history',
    '/api/directory/import/template?kind=transfer_apply',
  ])
    assert.equal((await viewer(path)).status, 403);
  assert.equal((await viewer('/api/directory/preview', {})).status, 403);
  assert.equal((await viewer('/api/directory/changes', {})).status, 403);
  assert.equal((await viewer('/api/directory/import/commit', new FormData())).status, 403);
  assert.equal((await read('/api/directory/v1')).status, 404);
  assert.equal((await read('/api/master/accounts')).status, 403);
  assert.equal((await read('/api/master/editions?category=inventory')).status, 403);
  assert.equal((await masterHr('/api/master/editions/employees/current/download?format=xlsx')).status, 403);
  await checkEmployeeFiles(read, '示例技术部');
  const snapshot = await (await hr('/api/directory/v1?include_contacts=true')).json();
  assert.equal(snapshot.persons.find((p) => p.employee_no === 'TEST01').email, 'sample@example.invalid');
  assert.equal(snapshot.offices[0].code, 'ROOM');
  const input = {
    entity: 'person',
    operation: 'update',
    id: '9007199254741001',
    values: { current_department_id: '93', job_title: '演练技术员' },
    reason: '隔离调岗核对',
    record_transfer: true,
    expected_snapshot_hash: snapshot.snapshot_hash,
  };
  const preview = await (await hr('/api/directory/preview', input)).json();
  assert.deepEqual(preview.errors, []);
  const change = { ...input, request_hash: preview.request_hash, request_id: randomUUID() };
  assert.equal((await hr('/api/directory/changes', change)).status, 201);
  assert.equal((await hr('/api/directory/changes', change)).status, 200);
  const events = await (await hr('/api/directory/persons/9007199254741001/transfers')).json();
  assert.equal(events.rows.length, 1);
  assert.equal(
    (await (await hr('/api/directory/preview', input)).json()).code,
    'DIRECTORY_TRANSFER_NO_CHANGE'
  );
  const stale = { ...input, values: { ...input.values, job_title: '未确认调整' } };
  assert.equal((await hr('/api/directory/preview', stale)).status, 409);
  for (const suffix of ['', '?person_id=9007199254741001']) {
    const file = await hr('/api/directory/transfers/export' + suffix);
    assert.equal(file.status, 200);
    const sheet = new (mdm('exceljs').Workbook)();
    await sheet.xlsx.load(await file.arrayBuffer());
    assert(sheet.worksheets[0].rowCount >= 2);
  }
  const rows = await (await hr('/api/directory/audit?kind=roster')).json();
  assert.equal(rows.rows.length, 1);
  assert.equal((await hr('/api/directory/audit/' + rows.rows[0].id)).status, 200);
  for (const kind of ['transfer_apply', 'transfer_history'])
    assert.equal((await hr('/api/directory/import/template?kind=' + kind)).status, 200);
  const feed = await get(directory + '/api/integration/v1/directory/employees', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(feed.status, 200);
  assert.equal((await feed.json()).employees.length, 3);
  console.log('PAIRED_HTTP_ROLES_TRANSFER_EXPORT_PASS');
  return { hr, read, masterHr, viewer };
}

async function sheetData(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /\.xlsx/);
  const workbook = new (mdm('exceljs').Workbook)();
  await workbook.xlsx.load(await response.arrayBuffer());
  assert.equal(workbook.worksheets.length, 1);
  return workbook.worksheets[0]
    .getSheetValues()
    .slice(1)
    .map((row) => row.slice(1));
}

async function checkEmployeeFiles(read, department, id) {
  const endpoint = '/api/master/editions/' + (id || 'employees/current') + '/download';
  const json = await read(endpoint + '?format=json');
  assert.equal(json.status, 200);
  const record = await json.json();
  assert.deepEqual(record.headers, ['工号', '姓名', '所属部门', '在职状态']);
  assert.equal(record.rows.length, id ? 1 : 3);
  const employee = record.rows.find((row) => row[0] === 'TEST01');
  assert.equal(employee.length, 4);
  assert.deepEqual(employee.slice(0, 3), ['TEST01', '合成员工', department]);
  assert.match(employee[3], /^在职/);
  assert.deepEqual(await sheetData(await read(endpoint + '?format=xlsx')), [record.headers, ...record.rows]);
  assert.equal((await read(endpoint + '?format=html')).status, 422);
}

async function importTransfer(hr, kind, values) {
  const template = await hr('/api/directory/import/template?kind=' + kind);
  const [headers] = await sheetData(template);
  const fields = require('./transfer-batch.cjs').transferFields[kind];
  assert.deepEqual(
    headers,
    fields.map((item) => item.label)
  );
  const workbook = new (mdm('exceljs').Workbook)();
  const sheet = workbook.addWorksheet('合成调岗');
  sheet.addRow(headers);
  sheet.addRow(fields.map(({ key }) => values[key] || ''));
  const file = new Blob([await workbook.xlsx.writeBuffer()], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const details = { kind, title: '演练调岗', reason: '演练依据' };
  function post(step, extra = {}) {
    const data = new FormData();
    data.append('file', file, 'sample.xlsx');
    for (const [name, value] of Object.entries({ ...details, ...extra })) data.append(name, value);
    return hr('/api/directory/import/' + step, data);
  }
  const parsed = await post('parse');
  assert.equal(parsed.status, 200);
  const source = await parsed.json();
  assert.equal(source.rowCount, 1);
  assert.deepEqual(source.headers, headers);
  details.mapping = JSON.stringify(source.suggestedMapping);
  details.sheetName = source.sheetName;
  const response = await post('preview');
  assert.equal(response.status, 200);
  const preview = await response.json();
  assert.deepEqual(preview.errors, []);
  const confirm = {
    checked: JSON.stringify(preview.checked),
    checkToken: preview.checkToken,
    confirmed: 'true',
  };
  assert.equal((await post('commit', { ...confirm, reason: '已改变依据' })).status, 409);
  assert.equal((await post('commit', confirm)).status, 201);
  assert.equal((await post('commit', confirm)).status, 200);
  const duplicate = await (await post('preview')).json();
  assert.equal(duplicate.errors.length, 1);
}

async function checkHistory({ hr, read, masterHr }, sync) {
  const list = async () => (await (await read('/api/master/editions?category=employees')).json()).rows;
  const snapshot = async () =>
    (await (await hr('/api/directory/v1?include_contacts=true')).json()).persons.find(
      (p) => p.employee_no === 'TEST01'
    );
  const [original] = await list();
  await checkEmployeeFiles(read, '示例研发组', original.id);
  await checkEmployeeFiles(read, '示例研发组');
  assert.equal((await masterHr('/api/master/editions/' + original.id + '/download?format=json')).status, 404);
  const before = await snapshot();
  const past = {
    employee_no: 'TEST01',
    effective_date: '2020-01-10',
    before_department_name: '历史甲部门',
    before_department_code: 'H1',
    before_job_title: '历史甲岗位',
    after_department_name: '历史乙部门',
    after_department_code: 'H2',
    after_job_title: '历史乙岗位',
    transfer_reason: '历史调岗补录',
  };
  await importTransfer(hr, 'transfer_history', past);
  await importTransfer(hr, 'transfer_history', {
    ...past,
    employee_no: 'READ01',
    effective_date: '2019-10-01',
    transfer_reason: '其他员工历史补录',
  });
  assert.deepEqual(await snapshot(), before);
  await sync();
  assert.equal((await list()).length, 1);
  await importTransfer(hr, 'transfer_apply', {
    employee_no: 'TEST01',
    after_department_code: 'B',
    after_job_title: '演练审核员',
    transfer_reason: '隔离批量调岗',
  });
  assert.equal((await snapshot()).job_title, '演练审核员');
  await sync();
  await sync();
  const editions = await list();
  assert.equal(editions.length, 2);
  assert.equal(editions[1].id, original.id);
  await checkEmployeeFiles(read, '示例技术部');
  await checkEmployeeFiles(read, '示例技术部', editions[0].id);
  await checkEmployeeFiles(read, '示例研发组', original.id);
  const history = await (await hr('/api/directory/persons/9007199254741001/transfers')).json();
  assert.equal(history.rows.length, 3);
  assert.equal(history.rows.filter((row) => row.mode === 'historical').length, 1);
  const audit = await (await hr('/api/directory/audit?kind=roster')).json();
  assert.equal(audit.rows.length, 4);
  for (const row of audit.rows) assert.equal((await hr('/api/directory/audit/' + row.id)).status, 200);
  for (const suffix of ['', '?person_id=9007199254741001']) {
    const [headers, ...rows] = await sheetData(await hr('/api/directory/transfers/export' + suffix));
    assert.equal(rows.length, suffix ? 3 : 4);
    const others = rows.filter((row) => row[headers.indexOf('工号')] === 'READ01');
    assert.deepEqual(
      others.map((row) => row[headers.indexOf('调岗原因')]),
      suffix ? [] : ['其他员工历史补录']
    );
    const column = (name) =>
      rows
        .filter((row) => row[headers.indexOf('工号')] === 'TEST01')
        .map((row) => row[headers.indexOf(name)]);
    assert.deepEqual(column('工号'), Array(3).fill('TEST01'));
    assert.deepEqual(column('登记方式').sort(), ['单条办理', '批量办理', '历史补录'].sort());
    assert.deepEqual(column('调岗原因').sort(), ['隔离调岗核对', '隔离批量调岗', '历史调岗补录'].sort());
    assert(column('生效日期').includes('2020-01-10'));
  }
  console.log('PAIRED_BATCH_HISTORY_AND_EDITION_PARITY_PASS');
}

async function verify({ pool, port, database, password }) {
  const { isolatedEnvironment } = mdm('./scripts/testHelpers/isolatedProcess');
  const { inspectPair, copyPair, grantPair } = require('./paired-layout.cjs');
  const mysql = mdm('mysql2/promise');
  const salt = randomBytes(6).toString('hex'),
    webPassword = fixturePassword(),
    viewerPassword = random(),
    token = random();
  const env = isolatedEnvironment({
    HOST: '127.0.0.1',
    PORT: '0',
    DIRECTORY_PORT: '0',
    MYSQL_HOST: '127.0.0.1',
    MYSQL_PORT: String(port),
    MYSQL_DATABASE: database,
    DIRECTORY_SPLIT_ISOLATED: '1',
    MDM_IDENTITY_READ_MODEL: 'mysql',
    PROCESS_GOVERNANCE_READ_MODEL: 'mysql',
    ENTERPRISE_HR_DEPARTMENT_ID: '91',
    ENTERPRISE_HR_AUTHORIZER_PERSON_IDS: '81',
    ENTERPRISE_INVENTORY_TECHNICIAN_PERSON_IDS: '81',
    SESSION_SECRET: random(),
    MYSQL_USER: 'paired_mdm_' + salt,
    MYSQL_PASSWORD: random(),
    DIRECTORY_MYSQL_USER: 'paired_dir_' + salt,
    DIRECTORY_MYSQL_PASSWORD: random(),
    DIRECTORY_INTEGRATION_ENABLED: '1',
    PAIRED_EMPLOYEE_TOKEN: token,
    MDM_EMPLOYEE_SYNC_INTERVAL_MS: '1000',
    DIRECTORY_API_CLIENTS_JSON: JSON.stringify([
      {
        client_id: 'employee',
        enabled: true,
        token_sha256: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        employee_changes: true,
        directory_snapshot: false,
      },
    ]),
  });
  const connect = (db, user = 'root', credential = password) =>
    mysql.createPool({
      host: '127.0.0.1',
      port,
      user,
      password: credential,
      database: db,
      connectionLimit: 3,
      supportBigNumbers: true,
      bigNumberStrings: true,
    });
  const { readEmployeeFeed } = mdm('./server/directoryEmployeeFeed');
  const { syncEmployeePage } = mdm('./server/enterpriseEditionsSync');
  const source = await pool.getConnection();
  const candidate = 'stage89_isolated_' + randomBytes(16).toString('hex');
  let oldDirectory, paired, reader, writer, restored;
  try {
    await seed(pool, env, webPassword, viewerPassword);
    oldDirectory = connect(require('./mysql-layout.cjs').directoryDatabase(database));
    await syncEmployeePage(pool, (after) => readEmployeeFeed(oldDirectory, after));
    const before = await inspectPair(source, env);
    assert.equal(before.paired, false);
    await assert.rejects(
      copyPair(source, env, { destination: candidate, expectedDigest: random(), mode: 'pair' }),
      /PRECHECK_CHANGED/
    );
    const result = await copyPair(source, env, {
      destination: candidate,
      expectedDigest: before.digest,
      mode: 'pair',
    });
    await assert.rejects(
      copyPair(source, env, { destination: candidate, expectedDigest: before.digest, mode: 'pair' }),
      /DESTINATION_EXISTS/
    );
    console.log('PAIRED_COPY_PASS', result.verified);
    const target = { ...env, MYSQL_DATABASE: candidate, PAIRED_MANIFEST_DIGEST: result.digest };
    paired = connect(candidate);
    const admin = await paired.getConnection();
    try {
      for (const [user, credential] of [
        [env.MYSQL_USER, env.MYSQL_PASSWORD],
        [env.DIRECTORY_MYSQL_USER, env.DIRECTORY_MYSQL_PASSWORD],
      ]) {
        await admin.query("CREATE USER ?@'%' IDENTIFIED BY ?", [user, credential]);
      }
      await grantPair(admin, target);
      await assert.rejects(
        mdm('./server/pairedDirectory').verifyStorage({ ...target, PAIRED_MANIFEST_DIGEST: random() }),
        /MANIFEST_MISMATCH/
      );
      reader = connect(candidate, env.MYSQL_USER, env.MYSQL_PASSWORD);
      writer = connect(candidate, env.DIRECTORY_MYSQL_USER, env.DIRECTORY_MYSQL_PASSWORD);
      for (const [pool, role] of [
        [reader, 'master'],
        [writer, 'directory'],
      ]) {
        for (const [table, [view, fields]] of Object.entries(
          mdm('./server/pairedRelations').interfaces[role]
        )) {
          await assert.rejects(pool.query('SELECT ' + fields + ' FROM ' + table + ' LIMIT 0'), /denied/);
          await pool.query('SELECT * FROM ' + view + ' LIMIT 0');
        }
      }
      await assert.rejects(reader.query('SELECT email FROM directory_identity_v1'), /Unknown column/);
      await assert.rejects(writer.query('SELECT password_hash FROM identity_accounts_v1'), /Unknown column/);
      await assert.rejects(
        writer.query("UPDATE identity_accounts_v1 SET account_status='active' WHERE 1=0"),
        /denied/
      );
      await assert.rejects(
        reader.query("UPDATE directory_identity_v1 SET person_name='x' WHERE 1=0"),
        /denied/
      );
      console.log('PAIRED_NINE_READ_INTERFACES_PASS');
      for (const [pool, view, entity, key] of [
        [reader, 'directory_identity_v1', 'person', 'person_id'],
        [writer, 'identity_accounts_v1', 'user_accounts', 'account_id'],
      ]) {
        const client = await pool.getConnection();
        try {
          await client.beginTransaction();
          const [locked] = await client.query(
            'SELECT ' + key + ' FROM ' + view + ' WHERE ' + key + '=81 FOR SHARE'
          );
          assert.equal(locked.length, 1);
          await admin.beginTransaction();
          await assert.rejects(
            admin.query('SELECT ' + key + ' FROM ' + entity + ' WHERE ' + key + '=81 FOR UPDATE NOWAIT'),
            { code: 'ER_LOCK_NOWAIT' }
          );
        } finally {
          await admin.rollback();
          await client.rollback();
          client.release();
        }
      }
      console.log('PAIRED_OWNER_LOCKS_HELD_THROUGH_VIEWS_PASS');
      await assert.rejects(writer.query('SELECT password_hash FROM user_accounts'), /denied/);
      await assert.rejects(
        writer.query("UPDATE user_accounts SET account_status='active' WHERE 1=0"),
        /denied/
      );
      await assert.rejects(reader.query("UPDATE person SET person_name='x' WHERE 1=0"), /denied/);
      await assert.rejects(reader.query('SELECT gender,job_title FROM person'), /denied/);
      await assert.rejects(writer.query('SELECT * FROM enterprise_editions'), /denied/);
      await assert.rejects(reader.query('SELECT * FROM ' + database + '.person'), /denied/);
      const verifyPortal = process.argv.includes('--portal');
      if (verifyPortal) target.DIRECTORY_PORTAL_SESSION = '1';
      const runtime = await launch(target);
      try {
        const sessions = await checkHTTP(runtime, webPassword, token, viewerPassword);
        if (verifyPortal) {
          const { createAccountClient } = await import('../infomat-portal/account-client.mjs');
          const accounts = createAccountClient(runtime.master);
          for (const [loginName, password, maintain] of [
            [fixtureLogin, webPassword, true],
            ['READ01', viewerPassword, false],
          ]) {
            const account = await accounts.login({ loginName, password });
            const headers = { 'x-infomat-directory-session': account.cookie };
            try {
              const response = await fetch(runtime.directory + '/api/session', { headers });
              assert.equal(response.status, 200);
              assert.equal(response.headers.get('x-infomat-directory-session'), 'portal');
              assert.equal((await response.json()).user.canMaintain, maintain);
              assert.equal((await fetch(runtime.directory + '/api/directory/v1', { headers })).status, 200);
            } finally {
              await accounts.logout(account.cookie);
            }
            assert.equal((await fetch(runtime.directory + '/api/session', { headers })).status, 401);
          }
          assert.equal(
            (await sessions.masterHr('/api/org/session').then((r) => r.json())).authenticated,
            true
          );
          console.log('PAIRED_PORTAL_SESSION_PASS');
        }
        const sync = async () => {
          const [[start]] = await admin.query(
            'SELECT CAST(synced_at AS CHAR) AS last_seen FROM enterprise_employee_sync WHERE singleton=1'
          );
          for (let attempt = 0; attempt < 60; attempt++) {
            const [[current]] = await admin.query(
              "SELECT source_cursor,CAST(synced_at AS CHAR) AS last_seen,(SELECT publication_ref FROM mdm_publications WHERE kind IN ('roster','organization') ORDER BY id DESC LIMIT 1) AS ref FROM enterprise_employee_sync WHERE singleton=1"
            );
            if (
              current.source_cursor === before.stream + '.' + current.ref &&
              current.last_seen !== start.last_seen
            )
              return;
            await delay(100);
          }
          throw new Error('PAIRED_HTTP_SYNC_TIMEOUT');
        };
        await sync();
        const [[edition]] = await admin.query(
          "SELECT COUNT(*) AS n FROM enterprise_editions WHERE category_key='employees'"
        );
        assert.equal(Number(edition.n), 1);
        await checkHistory(sessions, sync);
        console.log('PAIRED_AUTHENTICATED_LOOPBACK_SYNC_PASS');
        const revoke = async () => {
          const { rows: granted } = await (
            await sessions.read('/api/master/editions?category=employees')
          ).json();
          await admin.execute(
            "DELETE FROM enterprise_category_grants WHERE account_id=82 AND category_key='employees'"
          );
          assert.equal(
            (await sessions.read('/api/master/editions/employees/current/download?format=xlsx')).status,
            403
          );
          assert.equal(
            (await sessions.read('/api/master/editions/' + granted[0].id + '/download?format=json')).status,
            404
          );
          assert.equal((await sessions.viewer('/api/directory/v1')).status, 200);
          await admin.execute(
            "INSERT INTO enterprise_directory_decisions(target_account_id,actor_account_id,actor_person_id,access_level) VALUES(81,81,81,'none')"
          );
          assert.equal((await sessions.hr('/api/directory/v1')).status, 401);
          assert.equal((await sessions.hr('/api/directory/transfers/export')).status, 401);
        };
        if (process.argv.includes('--edge'))
          await require('./workspace-edge.cjs').checkEdge(
            runtime,
            webPassword,
            revoke,
            fixtureLogin,
            viewerPassword
          );
        else await revoke();
        console.log('PAIRED_REVOKED_ACCESS_PASS');
      } finally {
        await runtime.stop();
      }
      const after = await inspectPair(admin, target);
      const rollback = 'stage88_isolated_' + randomBytes(16).toString('hex');
      const recovered = await copyPair(admin, target, {
        destination: rollback,
        expectedDigest: after.digest,
        mode: 'restore-split',
      });
      restored = connect(rollback);
      const [[row]] = await restored.execute("SELECT job_title FROM person WHERE employee_no='TEST01'");
      assert.equal(row.job_title, '演练审核员');
      const [[audit]] = await restored.query(
        "SELECT COUNT(*) AS n FROM mdm_publications WHERE kind='roster'"
      );
      assert.equal(Number(audit.n), 4);
      const [[editions]] = await restored.query(
        "SELECT COUNT(*) AS n FROM enterprise_editions WHERE category_key='employees'"
      );
      assert.equal(Number(editions.n), 2);
      const oldCopy = connect(require('./mysql-layout.cjs').directoryDatabase(rollback));
      try {
        const [[checkpoint]] = await restored.query(
          'SELECT source_cursor FROM enterprise_employee_sync WHERE singleton=1'
        );
        const subsequent = await readEmployeeFeed(oldCopy, checkpoint.source_cursor);
        assert.equal(subsequent.events.length, 0);
        assert.equal(subsequent.cursor, checkpoint.source_cursor);
        const [[revoked]] = await restored.query(
          'SELECT access_level FROM enterprise_directory_decisions WHERE target_account_id=81 ORDER BY decision_id DESC LIMIT 1'
        );
        assert.equal(revoked.access_level, 'none');
      } finally {
        await oldCopy.end();
      }
      assert.equal((await inspectPair(source, env)).digest, before.digest);
      console.log('PAIRED_ROLLBACK_AND_SOURCE_UNCHANGED_PASS', recovered.verified);
    } finally {
      admin.release();
    }
  } finally {
    source.release();
    for (const connection of [oldDirectory, paired, reader, writer, restored]) await connection?.end();
  }
}

checkRoutes();
if (process.argv.includes('--edge') && !process.argv.includes('--mysql'))
  throw new Error('EDGE_REQUIRES_ISOLATED_MYSQL');
if (process.argv.includes('--mysql')) {
  mdm('./scripts/testHelpers/freshMysql')
    .withFreshMysql(verify, { stage: '87', randomDatabase: true })
    .catch((error) => {
      console.error(
        error.code || error.name,
        /^[A-Z_]+$/.test(error.message) ? error.message : '',
        error.stack
          ?.split('\n')
          .filter((line) => line.startsWith('    at '))
          .slice(0, 4)
          .join('\n')
      );
      process.exitCode = 1;
    });
}
