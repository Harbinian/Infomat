// Offline, isolated copy only. The source schemas remain available throughout.
// SQL spanning both inputs is confined to this migration, never to the runtime.
const { createHash } = require('node:crypto');
const { assertIsolatedDirectoryTarget } = require('../mdm-platform/server/directoryAuthorityLock');
const { tables } = require('../mdm-platform/server/enterpriseSchema');
const {
  authorityViews,
  directoryTables,
  directoryDatabase,
  prepareLocalDirectoryLayout,
  grantPairedDirectory,
} = require('./mysql-layout.cjs');
const { interfaces, version } = require('../mdm-platform/server/pairedRelations');
const projectionTables = new Map(
  Object.values(interfaces).flatMap((group) => Object.entries(group).map(([table, [view]]) => [view, table]))
);
const control = 'paired_storage';
const gate = 'directory_authority_lock';
const published = ['mdm_publications', 'mdm_version_log'];
const hash = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const fail = (code) => {
  throw new Error(code);
};
function quote(name) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) fail('PAIRED_INVALID_IDENTIFIER');
  return '`' + name + '`';
}
const address = (schema, table) => quote(schema) + '.' + quote(table);
const config = (env, database) => ({ ...env, MYSQL_DATABASE: database });

async function verifySource(connection, env) {
  assertIsolatedDirectoryTarget(env);
  if (env.NODE_ENV !== 'test' || env.DIRECTORY_SPLIT_FORMAL || env.DIRECTORY_SPLIT_ISOLATED !== '1')
    fail('PAIRED_LOCAL_ONLY');
  const [[target]] = await connection.query('SELECT DATABASE() AS db, @@server_uuid AS serverId');
  const socket = connection.connection?.config;
  if (
    target.db !== env.MYSQL_DATABASE ||
    socket?.host !== env.MYSQL_HOST ||
    Number(socket?.port) !== Number(env.MYSQL_PORT)
  )
    fail('PAIRED_SOURCE_MISMATCH');
  return target;
}

async function tableFacts(db, name, table, source) {
  const [fields] = await db.execute(
    'SELECT COLUMN_NAME AS label, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',
    [name, table]
  );
  if (!fields.length) fail('PAIRED_TABLE_MISSING');
  const columns = fields
    .filter((field) => !/^(STORED|VIRTUAL) GENERATED/.test(field.extra))
    .map((field) => quote(field.label))
    .join(',');
  const sha =
    'SHA2(JSON_ARRAY(' +
    fields.map((field) => 'HEX(CAST(' + quote(field.label) + ' AS BINARY))').join(',') +
    '),256)';
  const from = source || address(name, table);
  const [values] = await db.query('SELECT ' + sha + ' AS digest FROM ' + from + ' ORDER BY digest');
  if (values.some((v) => !v.digest)) fail('PAIRED_INCOMPLETE_CHECKSUM');
  return { columns, rows: values.length, digest: hash(values) };
}

async function layout(db, env) {
  const { db: mdm, serverId } = await verifySource(db, env);
  const directory = directoryDatabase(mdm);
  const [rows] = await db.query(
    'SELECT TABLE_SCHEMA AS db,TABLE_NAME AS name,TABLE_TYPE AS type,ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (?) ORDER BY TABLE_SCHEMA,TABLE_NAME',
    [[mdm, directory]]
  );
  const paired = rows.some((row) => row.db === mdm && row.name === control);
  const [[marker]] = paired
    ? await db.query('SELECT contract_version AS version FROM paired_storage WHERE singleton=1')
    : [[null]];
  if (paired && !['1.0.0', version].includes(marker?.version)) fail('PAIRED_INVALID_VERSION');
  const owner = paired ? mdm : directory;
  const sources = paired ? [mdm] : [mdm, directory];
  if (paired && rows.some((row) => row.db !== mdm)) fail('PAIRED_AMBIGUOUS_SOURCE');
  const [triggers] = await db.query(
    'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA IN (?)',
    [sources]
  );
  if (triggers.length) fail('PAIRED_TRIGGER_REVIEW_REQUIRED');
  const expectedViews = new Set(
    paired
      ? marker.version === version
        ? [...projectionTables.keys()].map((name) => mdm + '.' + name)
        : []
      : [
          ...[...directoryTables, gate].map((name) => mdm + '.' + name),
          ...Object.keys(authorityViews).map((name) => directory + '.' + name),
        ]
  );
  for (const { db: schema, name, type, engine } of rows) {
    if (type === 'VIEW') {
      if (!expectedViews.delete(schema + '.' + name)) fail('PAIRED_UNKNOWN_VIEW');
      const [refs] = await db.execute(
        'SELECT TABLE_SCHEMA AS db,TABLE_NAME AS name FROM information_schema.VIEW_TABLE_USAGE WHERE VIEW_SCHEMA=? AND VIEW_NAME=?',
        [schema, name]
      );
      if (
        refs.length !== 1 ||
        refs[0].name !== (paired ? projectionTables.get(name) : name) ||
        refs[0].db !== (paired ? mdm : schema === mdm ? directory : mdm)
      )
        fail('PAIRED_INVALID_VIEW');
    } else if (type !== 'BASE TABLE' || engine !== 'InnoDB') fail('PAIRED_UNSUPPORTED_SOURCE');
  }
  if (expectedViews.size) fail('PAIRED_INCOMPLETE_SPLIT');
  for (const name of [...directoryTables, gate, ...published]) {
    if (!rows.some((row) => row.db === owner && row.name === name && row.type === 'BASE TABLE'))
      fail('PAIRED_INCOMPLETE_SOURCE');
  }
  const [[lock]] = await db.query('SELECT singleton FROM ' + address(owner, gate) + ' WHERE singleton=1');
  if (!lock) fail('PAIRED_AUTHORITY_GATE_MISSING');
  const [[{ stream }]] = paired
    ? await db.query('SELECT source_stream AS stream FROM paired_storage WHERE singleton=1')
    : await db.execute("SELECT SHA2(CONCAT_WS('/',?,@@server_uuid),256) AS stream", [owner]);
  if (!/^[a-f0-9]{64}$/.test(stream)) fail('PAIRED_INVALID_STREAM');
  const items = [];
  for (const row of rows) {
    const { db: schema, name } = row;
    if (row.type === 'VIEW' || name === control || (schema === directory && published.includes(name)))
      continue;
    if (schema === directory && ![...directoryTables, gate].includes(name))
      fail('PAIRED_UNKNOWN_DIRECTORY_TABLE');
    const table = address(schema, name);
    const [[definition]] = await db.query('SHOW CREATE TABLE ' + table);
    const parents = [];
    const ddl = definition['Create Table'].replace(
      /REFERENCES (?:`(\w+)`\.)?`(\w+)`/g,
      (_, scope, parent) => {
        if (scope && !sources.includes(scope)) fail('PAIRED_UNKNOWN_REFERENCE');
        if (parent !== name) parents.push(parent);
        return 'REFERENCES ' + quote(parent);
      }
    );
    let source = table;
    if (!paired && published.includes(name)) {
      // Both histories contain the original baseline. Never renumber a conflict.
      source =
        '(SELECT * FROM ' +
        table +
        ' UNION DISTINCT SELECT * FROM ' +
        address(directory, name) +
        ') AS combined';
      const [[duplicate]] = await db.query(
        'SELECT id FROM ' + source + ' GROUP BY id HAVING COUNT(*)>1 LIMIT 1'
      );
      if (duplicate) fail('PAIRED_HISTORY_CONFLICT');
      const [overlap] = await db.query(
        'SELECT a.id FROM ' + table + ' a JOIN ' + address(directory, name) + ' b ON a.id=b.id LIMIT 1'
      );
      if (overlap.length) {
        const a = await tableFacts(
          db,
          schema,
          name,
          '(SELECT a.* FROM ' + table + ' a JOIN ' + address(directory, name) + ' b ON a.id=b.id) AS shared'
        );
        const b = await tableFacts(
          db,
          schema,
          name,
          '(SELECT b.* FROM ' + table + ' a JOIN ' + address(directory, name) + ' b ON a.id=b.id) AS shared'
        );
        if (a.digest !== b.digest) fail('PAIRED_HISTORY_CONFLICT');
      }
    }
    const facts = await tableFacts(db, schema, name, source);
    items.push({ name, source, ddl, parents, ...facts });
  }
  const manifest = items.map(({ name, ddl, rows, digest }) => ({ name, structure: hash(ddl), rows, digest }));
  return { items, manifest, paired, stream, digest: hash([mdm, serverId, paired, stream, manifest]) };
}

async function inspectPair(db, env) {
  const { manifest, paired, stream, digest } = await layout(db, env);
  return { manifest, paired, stream, digest };
}

async function copyPair(db, env, { destination, expectedDigest, mode }) {
  const target = config(env, destination);
  assertIsolatedDirectoryTarget(target);
  const directory = directoryDatabase(destination);
  const original = await layout(db, env);
  if (original.digest !== expectedDigest || mode !== (original.paired ? 'restore-split' : 'pair'))
    fail('PAIRED_PRECHECK_CHANGED');
  const [collision] = await db.query(
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?)',
    [[destination, directory]]
  );
  if (collision.length) fail('PAIRED_DESTINATION_EXISTS');
  const rollback = mode === 'restore-split';
  const remaining = original.items.filter((item) => !rollback || item.name !== gate);
  const complete = new Set();
  const order = [];
  while (remaining.length) {
    const index = remaining.findIndex((item) => item.parents.every((name) => complete.has(name)));
    if (index === -1) fail('PAIRED_UNRESOLVED_FOREIGN_KEYS');
    const [item] = remaining.splice(index, 1);
    order.push(item);
    complete.add(item.name);
  }
  await db.query(
    'CREATE DATABASE ' + quote(destination) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
  );
  const previous = env.MYSQL_DATABASE;
  try {
    await db.query('USE ' + quote(destination));
    for (const item of order) {
      await db.query(item.ddl);
      const table = address(destination, item.name);
      await db.query(
        'INSERT INTO ' + table + ' (' + item.columns + ') SELECT ' + item.columns + ' FROM ' + item.source
      );
      const actual = await tableFacts(db, destination, item.name);
      if (actual.digest !== item.digest || actual.rows !== item.rows) fail('PAIRED_TARGET_MISMATCH');
    }
    const [external] = await db.query(
      'SELECT TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA<>DATABASE()'
    );
    if (external.length) fail('PAIRED_EXTERNAL_REFERENCE');
    await db.query('USE ' + quote(previous));
    if ((await inspectPair(db, env)).digest !== expectedDigest) fail('PAIRED_SOURCE_CHANGED');
    await db.query('USE ' + quote(destination));
    if (rollback) {
      await prepareLocalDirectoryLayout(db, target);
      const [[{ stream }]] = await db.execute("SELECT SHA2(CONCAT_WS('/',?,@@server_uuid),256) AS stream", [
        directory,
      ]);
      const [[last]] = await db.query(
        'SELECT source_cursor AS checkpoint FROM enterprise_employee_sync WHERE singleton=1'
      );
      if (last) {
        if (!last.checkpoint.startsWith(original.stream + '.')) fail('PAIRED_UNKNOWN_CHECKPOINT');
        const ref = last.checkpoint.slice(65);
        const [[record]] = await db.execute(
          'SELECT 1 FROM ' +
            address(directory, 'mdm_publications') +
            " WHERE publication_ref=? AND kind IN ('roster','organization')",
          [ref]
        );
        if (ref !== '0' && !record) fail('PAIRED_UNKNOWN_CHECKPOINT');
        await db.execute(
          'UPDATE enterprise_employee_sync SET source_cursor=?,synced_at=synced_at WHERE singleton=1',
          [stream + '.' + ref]
        );
      }
    } else {
      await db.query(
        'CREATE TABLE paired_storage (singleton TINYINT PRIMARY KEY CHECK(singleton=1), source_stream CHAR(64) NOT NULL, manifest_digest CHAR(64) NOT NULL, contract_version VARCHAR(16) NOT NULL) ENGINE=InnoDB'
      );
      await db.execute('INSERT INTO paired_storage VALUES (1,?,?,?)', [
        original.stream,
        expectedDigest,
        version,
      ]);
      await createInterfaces(db, destination);
    }
    return { database: destination, paired: !rollback, digest: expectedDigest, verified: order.length };
  } finally {
    await db.query('USE ' + quote(previous));
  }
}

// A locked, non-login definer can read only the declared source columns.
// MERGE retains the caller's transaction and FOR SHARE row locks.
async function createInterfaces(db, database) {
  for (const [consumer, group] of Object.entries(interfaces)) {
    const definer = "'pair_" + consumer + '_' + hash(database).slice(0, 16) + "'@'localhost'";
    await db.query('CREATE USER ' + definer + ' ACCOUNT LOCK');
    for (const [table, [view, fields]] of Object.entries(group)) {
      const columns = fields.split(',').map(quote).join(',');
      const from = address(database, table);
      await db.query('GRANT SELECT (' + columns + ') ON ' + from + ' TO ' + definer);
      await db.query(
        'CREATE ALGORITHM=MERGE DEFINER=' +
          definer +
          ' SQL SECURITY DEFINER VIEW ' +
          address(database, view) +
          ' AS SELECT ' +
          columns +
          ' FROM ' +
          from
      );
    }
  }
}

async function grantPair(db, env) {
  await verifySource(db, env);
  const database = env.MYSQL_DATABASE;
  if (!/^paired_mdm_[a-f0-9]{12}$/.test(env.MYSQL_USER)) fail('PAIRED_GRANT_ACCOUNT_INVALID');
  const [[marker]] = await db.execute(
    'SELECT manifest_digest, contract_version FROM paired_storage WHERE singleton=1'
  );
  if (!marker || marker.contract_version !== version || marker.manifest_digest !== env.PAIRED_MANIFEST_DIGEST)
    fail('PAIRED_MANIFEST_MISMATCH');
  const principal = "'" + env.MYSQL_USER + "'@'%'";
  const grant = (name, access) =>
    db.query('GRANT ' + access + ' ON ' + address(database, name) + ' TO ' + principal);
  for (const name of [
    'schema_migrations',
    'roles',
    'permissions',
    'role_permissions',
    'person_roles',
    control,
  ])
    await grant(name, 'SELECT');
  for (const [view] of Object.values(interfaces.master)) await grant(view, 'SELECT');
  await grant(gate, 'SELECT, UPDATE (singleton)');
  await grant('mdm_http_sessions', 'SELECT, INSERT, UPDATE, DELETE');
  await grant('user_accounts', 'SELECT, INSERT, UPDATE');
  await grant('identity_access_events', 'SELECT, INSERT');
  for (const { name } of tables) {
    await grant(name, 'SELECT, INSERT, UPDATE' + (name === 'enterprise_category_grants' ? ', DELETE' : ''));
  }
  await grantPairedDirectory(db, database, env.DIRECTORY_MYSQL_USER);
}

module.exports = { inspectPair, copyPair, grantPair };
