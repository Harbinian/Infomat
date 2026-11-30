const { assertRuntimeConfig, legacyTestMode } = require('./runtimeBoundary');
const { sessionConfig, integer } = require('./sessionConfig');
const { runtimeSchemaProbes } = require('./mysqlRuntimeSchema');
const { mdmMysqlSchemaSql, splitSqlStatements } = require('./mysqlSchema');
const { withMysqlDeadline, lazyMysqlPool } = require('./boundedMysql');
const { inspectSessionSchema } = require('./sessionMigration');
const { securityLog } = require('./securityLog');
const { formalDirectoryConfig, verifyFormalDirectoryDatabase } = require('./directoryAuthorityLock');

const connectivityCodes = new Set(['MYSQL_DEADLINE', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET',
  'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST', 'ER_ACCESS_DENIED_ERROR',
  'ER_DBACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR',
  'ER_TABLEACCESS_DENIED_ERROR', 'ER_COLUMNACCESS_DENIED_ERROR']);

function probesFromSql(sql) {
  return splitSqlStatements(sql).filter(s => /^CREATE TABLE/i.test(s.trim())).map(statement => {
    const table = statement.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i)[1];
    const columns = [...statement.matchAll(/^\s{2}([a-z_][a-z0-9_]*)\s+(?:BIGINT|INT|VARCHAR|TEXT|LONGTEXT|JSON|TIMESTAMP|DATETIME|DATE|ENUM|BOOLEAN|TINYINT|DECIMAL|CHAR|DOUBLE|FLOAT|MEDIUMTEXT)\b/gim)].map(m => m[1]);
    if (!columns.length) throw new Error('READINESS_SCHEMA_SOURCE_INVALID');
    return { table, sql: `SELECT ${columns.map(c => `\`${c}\``).join(', ')} FROM \`${table}\` LIMIT 0` };
  });
}

function requiredProbes(env) {
  const domains = ['identity', 'processGovernance', 'inputBaseline', 'issuePool', 'guidance', 'dataMap', 'mapping', 'conflict', 'todo', 'terminology', 'audit'];
  const probes = domains.flatMap(runtimeSchemaProbes);
  // The legacy field identity module is always available. Its scope reads and
  // transactional history require these existing core tables as well.
  const fieldIdentityTables = ['data_map_field_system_links', 'data_map_change_sets', 'data_map_version_log'];
  probes.push(...probesFromSql(mdmMysqlSchemaSql()).filter(p => fieldIdentityTables.includes(p.table)).map(p => p.sql));
  if (env.MDM_SYSTEM_ADMIN_ENABLED === '1') probes.push(...probesFromSql(require('./systemAdminMigration').SCHEMA_SQL).map(p => p.sql));
  probes.push(...probesFromSql(mdmMysqlSchemaSql()).filter(p => p.table.startsWith('process_design_') && !p.table.includes('migration_backups')).map(p => p.sql));
  if (env.PROCESS_V7_PREVIEW_ENABLED === '1' || env.PROCESS_V7_FORMAL_ENABLED === '1') {
    probes.push(...probesFromSql(require('./processV7PreviewReviewMigration').PROCESS_V7_PREVIEW_SCHEMA_SQL).map(p => p.sql));
  }
  if (env.PROCESS_V7_FORMAL_ENABLED === '1') {
    probes.push(...probesFromSql(require('./processV7FormalMigration').PROCESS_V7_FORMAL_SCHEMA_SQL).map(p => p.sql));
    probes.push('SELECT process_ref FROM process_design_documents LIMIT 0', 'SELECT draft_revision_no, content_hash FROM process_design_review_tasks LIMIT 0');
  }
  if (env.PROCESS_V7_AUTHORING_ENABLED === '1') probes.push(...probesFromSql(require('./processV7AuthoringMigration').SCHEMA_SQL).map(p => p.sql));
  if (env.PROCESS_AUTHORING_WORKSPACE_ENABLED === '1') probes.push(...probesFromSql(require('./processAuthoringWorkspaceSchema').SCHEMA_SQL).map(p => p.sql));
  if(env.TERMINOLOGY_GOVERNANCE_ENABLED==='1'){
    probes.push(...probesFromSql(require('./terminologyGovernanceSchema').SCHEMA_SQL).map(p=>p.sql));
    probes.push(...probesFromSql(require('./terminologyUsageSchema').SCHEMA_SQL).map(p=>p.sql));
  }
  if (env.PROCESS_DATA_GOVERNANCE_ENABLED === '1') {
    probes.push(...probesFromSql(require('./processDataGovernanceMigration').PROCESS_DATA_GOVERNANCE_SCHEMA_SQL).map(p => p.sql));
  }
  if (env.QUALITY_AUDIT_ENABLED === '1') {
    probes.push(...probesFromSql(require('./qualityAuditSchema').SCHEMA_SQL).map(p=>p.sql));
    probes.push(...probesFromSql(require('./processV7PreviewReviewMigration').PROCESS_V7_PREVIEW_SCHEMA_SQL).map(p=>p.sql));
    probes.push(...probesFromSql(require('./processV7FormalMigration').PROCESS_V7_FORMAL_SCHEMA_SQL).map(p=>p.sql));
    probes.push('SELECT process_ref FROM process_design_documents LIMIT 0','SELECT draft_revision_no,content_hash FROM process_design_review_tasks LIMIT 0');
  }
  return [...new Set(probes)];
}

function createReadiness({ env = process.env, version, pool, now = Date.now, log = securityLog(null) } = {}) {
  const timeout = integer(env, 'MDM_READY_TIMEOUT_MS', 2000, 100, 10000);
  const cacheMs = integer(env, 'MDM_READY_CACHE_MS', 3000, 1000, 30000);
  const formalDirectory = formalDirectoryConfig(env);
  const database = pool || lazyMysqlPool(env, 1, timeout);
  let cached;
  let nextCheck = 0;
  let inFlight;
  let stopping = false;
  let previousFailure;
  const body = (ready, reason) => ({ status: ready ? 'ready' : 'not_ready', ready, reason,
    identityModel: 'person', readModels: { identity: env.MDM_IDENTITY_READ_MODEL === 'mysql' ? 'mysql' : 'invalid', processGovernance: env.PROCESS_GOVERNANCE_READ_MODEL === 'mysql' ? 'mysql' : 'invalid' },
    version, checkedAt: new Date(now()).toISOString() });
  async function check() {
    if (stopping) return body(false, 'STOPPING');
    try {
      assertRuntimeConfig(env);
      sessionConfig(env);
      if(!['0','1'].includes(String(env.DATA_MAP_HANDOFF_ENABLED||'0')))throw new Error('HANDOFF_CONFIGURATION_INVALID');
      if(!['0','1'].includes(String(env.TERMINOLOGY_GOVERNANCE_ENABLED||'0')))throw new Error('TERMINOLOGY_CONFIGURATION_INVALID');
      require('./qualityAuditSchema').enabled(env);
      if(!['0','1'].includes(String(env.PROCESS_AUTHORING_WORKSPACE_ENABLED||'0')))throw new Error('AUTHORING_WORKSPACE_CONFIGURATION_INVALID');
      if(env.PROCESS_AUTHORING_WORKSPACE_ENABLED==='1'&&env.PROCESS_V7_PREVIEW_ENABLED!=='1')throw new Error('AUTHORING_WORKSPACE_REQUIRES_PREVIEW');
      if (env.PROCESS_V7_AUTHORING_ENABLED === '1' && env.PROCESS_V7_PREVIEW_ENABLED !== '1') throw new Error('AUTHORING_REQUIRES_PREVIEW');
      if (env.PROCESS_V7_PREVIEW_ENABLED === '1' || env.PROCESS_V7_FORMAL_ENABLED === '1') require('./processV7TrialScope').assertV7TrialScopeConfigured({ env });
      if (env.PROCESS_DATA_GOVERNANCE_ENABLED === '1') require('./processDataGovernanceScope').assertProcessVersionScopeConfigured(env);
      if (legacyTestMode(env) || env.MDM_SESSION_STORE === 'memory') return body(false, 'ISOLATED_TEST_MODE');
    } catch (_) { return body(false, 'CONFIG_INVALID'); }
    if (cached && now() < nextCheck) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const startedAt = now();
      let phase = 'ACQUIRE';
      try {
        await withMysqlDeadline(database, async connection => {
          phase = 'PING';
          await connection.execute('SELECT 1');
          if (formalDirectory) await verifyFormalDirectoryDatabase(connection,formalDirectory,formalDirectory.mdmDatabase);
          phase = 'COLUMNS';
          for (const sql of requiredProbes(env)) await connection.execute(sql);
          phase = 'SESSIONS';
          const sessions = await inspectSessionSchema(connection);
          if (sessions.state !== 'applied') throw new Error('SESSION_SCHEMA_UNAVAILABLE');
          phase = 'FEATURE_SCHEMA';
          await require('./todoTermSourceMigration').assertTodoTermSourceReady(connection);
          if(env.TERMINOLOGY_GOVERNANCE_ENABLED==='1')await require('./terminologyGovernanceRepository').assertReady(connection,env);
          if(env.PROCESS_AUTHORING_WORKSPACE_ENABLED==='1'&&!(await require('./processAuthoringWorkspaceSchema').inspectSchema(connection)).ready)throw new Error('AUTHORING_WORKSPACE_SCHEMA_UNAVAILABLE');
          if(env.QUALITY_AUDIT_ENABLED==='1')await require('./qualityAuditSchema').assertReady(connection);
          for (const [enabled, modulePath] of [
            [env.MDM_SYSTEM_ADMIN_ENABLED === '1', './systemAdminMigration'],
            [env.PROCESS_V7_PREVIEW_ENABLED === '1' || env.PROCESS_V7_FORMAL_ENABLED === '1' || env.QUALITY_AUDIT_ENABLED === '1', './processV7PreviewReviewMigration'],
            [env.PROCESS_V7_FORMAL_ENABLED === '1' || env.QUALITY_AUDIT_ENABLED === '1', './processV7FormalMigration'],
            [env.PROCESS_V7_AUTHORING_ENABLED === '1', './processV7AuthoringMigration'],
            [env.PROCESS_DATA_GOVERNANCE_ENABLED === '1', './processDataGovernanceMigration']
          ]) if (enabled) {
            const [rows] = await connection.execute('SELECT migration_key FROM schema_migrations WHERE migration_key=?', [require(modulePath).MIGRATION_KEY]);
            if (!rows.length) throw new Error('FEATURE_SCHEMA_UNAVAILABLE');
          }
          if (env.PROCESS_V7_FORMAL_ENABLED === '1') {
            if (!(await require('./processCaseGovernanceSchema').inspectSchema(connection)).ready) throw new Error('PROCESS_CASE_SCHEMA_UNAVAILABLE');
            await require('./processFormalControlMigration').assertReady(connection);
          }
          if (env.DATA_MAP_HANDOFF_ENABLED === '1' || env.PROCESS_DATA_GOVERNANCE_ENABLED === '1') {
            const handoff=require('./dataMapHandoffSchema');
            const [markers]=await connection.execute('SELECT migration_key FROM schema_migrations WHERE migration_key=?',[handoff.MIGRATION_KEY]);
            if(!markers.length || !(await handoff.inspectHandoffSchema(connection)).ready)throw new Error('HANDOFF_SCHEMA_UNAVAILABLE');
            if((await require('./dataMapHandoffControl').readControl(connection)).cutover_state!=='controlled')throw new Error('HANDOFF_MAINTENANCE');
            await require('./dataMapHandoffAuthority').inspectHandoffAccessModel(connection,{lock:false});
          }
        }, timeout);
        cached = body(true, null);
        previousFailure = undefined;
      } catch (error) {
        const cause = connectivityCodes.has(error?.code) ? error.code : 'CHECK_FAILED';
        const code = `READY_${phase}:${cause}`;
        if (code !== previousFailure) {
          log.write({ event: 'dependency_degraded', code, route: '/api/ready', status: 503,
            duration_ms: Math.max(0, now() - startedAt) });
          previousFailure = code;
        }
        cached = body(false, 'MYSQL_OR_SCHEMA_UNAVAILABLE');
      }
      nextCheck = now() + (cached.ready ? cacheMs : Math.min(cacheMs, 1000));
      return cached;
    })().finally(() => { inFlight = null; });
    return inFlight;
  }
  return { check, stop() { stopping = true; }, close: () => database.end() };
}

module.exports = { createReadiness, requiredProbes };
