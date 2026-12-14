// Isolated composition root. Both HTTP applications retain their own cookies,
// repositories and database accounts. The employee feed is loopback only.
const { once } = require('node:events');
const mysql = require('mysql2/promise');
const Ajv = require('ajv');
const { assertIsolatedDirectoryTarget } = require('./directoryAuthorityLock');
const { startDirectory } = require('../../organization-directory-service/server.cjs');
const { interfaces } = require('./pairedRelations');
const { startEmployeeEditionSync } = require('./enterpriseEditionsSync');
const validateStorage = new Ajv().compile(require('../shared/paired-storage.schema.json'));

function assertPairedEnvironment(env) {
  assertIsolatedDirectoryTarget(env);
  if (
    env.NODE_ENV !== 'test' ||
    env.HOST !== '127.0.0.1' ||
    env.DIRECTORY_SPLIT_FORMAL ||
    env.DIRECTORY_SPLIT_ISOLATED !== '1' ||
    env.PORT !== '0' ||
    env.DIRECTORY_PORT !== '0' ||
    env.MDM_EMPLOYEE_DIRECTORY_URL ||
    env.MDM_EMPLOYEE_DIRECTORY_TOKEN ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(env.PAIRED_EMPLOYEE_TOKEN || '') ||
    env.MDM_ALLOW_LEGACY_TEST_MODE === '1' ||
    env.MDM_IDENTITY_READ_MODEL !== 'mysql' ||
    !/^paired_mdm_[a-f0-9]{12}$/.test(env.MYSQL_USER) ||
    !/^paired_dir_[a-f0-9]{12}$/.test(env.DIRECTORY_MYSQL_USER) ||
    !env.MYSQL_PASSWORD ||
    !env.DIRECTORY_MYSQL_PASSWORD ||
    !env.SESSION_SECRET
  ) {
    throw new Error('PAIRED_ISOLATION_REQUIRED');
  }
}

async function verifyStorage(env) {
  assertPairedEnvironment(env);
  const db = await mysql.createConnection({
    host: env.MYSQL_HOST,
    port: Number(env.MYSQL_PORT),
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
    database: env.MYSQL_DATABASE,
  });
  try {
    const [[row]] = await db.execute(
      'SELECT DATABASE() AS db, source_stream, manifest_digest, contract_version FROM paired_storage WHERE singleton=1'
    );
    const storage = {
      database: row?.db,
      stream: row?.source_stream,
      digest: row?.manifest_digest,
      version: row?.contract_version,
    };
    if (
      !validateStorage(storage) ||
      storage.database !== env.MYSQL_DATABASE ||
      storage.digest !== env.PAIRED_MANIFEST_DIGEST
    )
      throw new Error('PAIRED_MANIFEST_MISMATCH');
    await verifyAccess(db, 'master');
    const writer = await mysql.createConnection({
      host: env.MYSQL_HOST,
      port: Number(env.MYSQL_PORT),
      user: env.DIRECTORY_MYSQL_USER,
      password: env.DIRECTORY_MYSQL_PASSWORD,
      database: env.MYSQL_DATABASE,
    });
    try {
      await verifyAccess(writer, 'directory');
    } finally {
      await writer.end();
    }
    const [foreign] = await db.execute(
      'SELECT TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA<>DATABASE()'
    );
    if (foreign.length) throw new Error('PAIRED_EXTERNAL_DEPENDENCY');
    return Object.freeze(storage);
  } finally {
    await db.end();
  }
}

async function verifyAccess(db, role) {
  const [rows] = await db.execute(
    'SELECT TABLE_NAME AS name,TABLE_TYPE AS kind FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()'
  );
  const expected = new Set(Object.values(interfaces[role]).map(([name]) => name));
  for (const { name, kind } of rows) {
    if (kind === 'VIEW' && !expected.delete(name)) throw new Error('PAIRED_UNDECLARED_INTERFACE');
    if (Object.hasOwn(interfaces[role], name)) throw new Error('PAIRED_DIRECT_TABLE_ACCESS');
  }
  if (expected.size) throw new Error('PAIRED_INTERFACE_MISSING');
  for (const [name, columns] of Object.values(interfaces[role])) {
    const [, fields] = await db.execute('SELECT * FROM ' + name + ' LIMIT 0');
    if (fields.map((field) => field.name).join(',') !== columns) throw new Error('PAIRED_INTERFACE_COLUMNS');
  }
}

async function startPair() {
  const env = process.env;
  const storage = await verifyStorage(env);
  const app = require('./index');
  const master = app.listen(0, '127.0.0.1');
  let directory, employeeSync;
  async function close() {
    await employeeSync?.stop();
    await directory?.close();
    if (master.listening) await new Promise((resolve) => master.close(resolve));
    await app.locals.closeRuntime();
  }
  try {
    await once(master, 'listening');
    const port = master.address().port;
    if ([3000, 3001, 3130, 5173, 8080].includes(port) || !(await app.locals.readiness.check()).ready)
      throw new Error('PAIRED_UNREADY');
    directory = await startDirectory({ ...env, DIRECTORY_MDM_ORIGIN: 'http://127.0.0.1:' + port }, storage);
    employeeSync = startEmployeeEditionSync({
      env: {
        MDM_EMPLOYEE_DIRECTORY_URL:
          'http://127.0.0.1:' + directory.port + '/api/integration/v1/directory/employees',
        MDM_EMPLOYEE_DIRECTORY_TOKEN: env.PAIRED_EMPLOYEE_TOKEN,
        MDM_EMPLOYEE_SYNC_INTERVAL_MS: env.MDM_EMPLOYEE_SYNC_INTERVAL_MS,
      },
    });
    await employeeSync.runOnce();
    return { master: port, directory: directory.port, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (require.main === module) {
  startPair()
    .then((runtime) => {
      const ports = { master: runtime.master, directory: runtime.directory };
      if (process.send) process.send(ports);
      else console.log(JSON.stringify(ports));
      let stopping;
      const shutdown = () => {
        stopping ||= runtime.close().then(
          () => process.exit(0),
          () => process.exit(1)
        );
      };
      for (const event of ['SIGTERM', 'SIGINT', 'disconnect']) process.once(event, shutdown);
      process.on('message', (value) => {
        if (value === 'stop') shutdown();
      });
    })
    .catch(() => {
      console.error('Paired workspace unavailable. Verify the isolated manifest and configuration.');
      process.exitCode = 1;
    });
}

module.exports = { startPair, verifyStorage, validateStorage, assertPairedEnvironment };
