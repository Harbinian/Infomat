const mysql = require('mysql2/promise');
const { createHash } = require('node:crypto');
const { mysqlConfigFromEnv } = require('../server/mysqlConfig');
const { tables, inspect } = require('../server/enterpriseSchema');
const { mdmMysqlSchemaSql, splitSqlStatements } = require('../server/mysqlSchema');
const { DOMAIN_TABLES } = require('../server/mysqlRuntimeSchema');
const { manageSessionSchema } = require('../server/sessionMigration');

async function stateDigest(db) {
  const [rows] = await db.execute('SELECT CAST(account_id AS CHAR) id,account_status FROM user_accounts ORDER BY account_id');
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
async function run(env,args) {
  const config = mysqlConfigFromEnv(env);
  if (!['--inspect','--apply-isolated','--init-isolated'].includes(args[0]) || args.length !== 1) throw Error('INVALID_ENTERPRISE_SCHEMA_ACTION');
  if (!['127.0.0.1','::1'].includes(config.host) || !/^(?:[a-z0-9_]+_test|test_[a-z0-9_]+)$/.test(config.database)) throw Error('EXPLICIT_LOOPBACK_TEST_DATABASE_REQUIRED');
  const db = await mysql.createConnection(config);
  try {
    if (args[0] === '--init-isolated') {
      const [existing] = await db.execute('SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema=DATABASE()');
      const identity = new Set(['schema_migrations', ...DOMAIN_TABLES.identity]);
      const expected = new Set([...identity,'mdm_http_sessions',...tables.map(t => t.name)]);
      if (existing.some(row => !expected.has(row.TABLE_NAME))) throw Error('USE_APPLY_ISOLATED_FOR_EXISTING_DATABASE');
      for (const sql of splitSqlStatements(mdmMysqlSchemaSql())) {
        if (identity.has(sql.match(/^CREATE TABLE IF NOT EXISTS (\w+)/)?.[1])) await db.execute(sql);
      }
      await manageSessionSchema(db,'apply');
    }
    const before = await inspect(db);
    if (args[0] === '--inspect') return before;
    if (before.incompatible.length) throw Error('INCOMPATIBLE_ENTERPRISE_TABLES');
    const digest = await stateDigest(db);
    for (const table of tables) if (before.missing.includes(table.name)) await db.execute(table.sql);
    const result = await inspect(db);
    if (!result.ready) throw Error('ENTERPRISE_SCHEMA_INCOMPLETE');
    if (digest !== await stateDigest(db)) throw Error('ACCOUNT_STATE_CHANGED_DURING_SCHEMA_SETUP');
    return {...result,created:before.missing,accountStatesVerified:true};
  } finally { await db.end(); }
}
if (require.main === module) run(process.env,process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
  console.error(error.code || (/^[A-Z_]+$/.test(error.message) ? error.message : 'ENTERPRISE_SCHEMA_CHECK_FAILED')); process.exitCode=1;
});
module.exports = { run };
