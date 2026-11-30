const crypto = require('node:crypto');
const { verifyTargetIdentity } = require('./governanceMigrationAuthorization');
const { makeIdentityMysqlRepository } = require('./identityMysqlRepository');

const directory = ['departments', 'person', 'org_unit', 'office_membership'];
const sources = [...directory, 'mdm_publications', 'mdm_version_log'];
const controlTable = 'directory_authority_lock';

const schemaDigest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function inspectMaintainers(db, employeeNos) {
  const identity = makeIdentityMysqlRepository(db);
  const [matches] = await db.query(`SELECT p.employee_no, CAST(p.person_id AS CHAR) AS person_id,
    p.status AS person_status, p.employment_status, d.name AS department, d.status AS department_status,
    ua.account_status, ua.login_name, ua.must_change_password
    FROM person p LEFT JOIN departments d ON d.id=p.current_department_id
    LEFT JOIN user_accounts ua ON ua.person_id=p.person_id WHERE p.employee_no IN (?)`, [employeeNos]);
  const [accounts] = await db.query('SELECT login_name, CAST(person_id AS CHAR) AS person_id FROM user_accounts WHERE login_name IN (?)', [employeeNos]);
  const byEmployeeNo = new Map(matches.map(row => [row.employee_no,row]));
  const byLoginName = new Map(accounts.map(row => [row.login_name,row.person_id]));
  const maintainers = [];
  for (const employeeNo of employeeNos) {
    const row = byEmployeeNo.get(employeeNo);
    const loginOwner = byLoginName.get(employeeNo);
    const loginOccupied = loginOwner !== undefined && loginOwner !== row?.person_id;
    if (!row) {
      maintainers.push({ employee_no: employeeNo, person_found: false, login_used_by_another_person: loginOccupied });
      continue;
    }
    const roles = await identity.getUserRoleCodes(row.person_id);
    const { permSet } = await identity.getUserEffectivePermissions(row.person_id);
    const codes = new Set(roles.map(role => role.code));
    const { login_name: login, must_change_password: mustChangePassword, ...person } = row;
    maintainers.push({ ...person, person_found: true,
      login_matches_employee_no: login === null ? null : login === employeeNo,
      login_used_by_another_person: loginOccupied,
      password_change_required: mustChangePassword === null ? null : Number(mustChangePassword) === 1,
      hr_role_effective: codes.has('hr_directory_manager'),
      directory_write_permission: permSet.has('directory:maintain') && !codes.has('admin') });
  }
  return maintainers;
}

async function inspectDirectoryCutover(pool, options) {
  const db = await pool.getConnection();
  try {
    const target = await verifyTargetIdentity(db, options);
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await db.query('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
    const [tables] = await db.query(`SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine
      FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?) ORDER BY TABLE_NAME`,
    [target.database, [...sources, controlTable]]);
    const [foreignKeys] = await db.query(`SELECT CONSTRAINT_SCHEMA AS source_schema, TABLE_NAME AS source_table,
        CONSTRAINT_NAME AS name, COLUMN_NAME AS source_column, ORDINAL_POSITION AS position,
        REFERENCED_TABLE_SCHEMA AS target_schema, REFERENCED_TABLE_NAME AS target_table, REFERENCED_COLUMN_NAME AS target_column
      FROM information_schema.KEY_COLUMN_USAGE WHERE (TABLE_SCHEMA=? AND TABLE_NAME IN (?) AND REFERENCED_TABLE_NAME IS NOT NULL)
        OR (REFERENCED_TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME IN (?))
      ORDER BY CONSTRAINT_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    [target.database, directory, target.database, directory]);
    const [views] = await db.query(`SELECT VIEW_SCHEMA AS schema_name, VIEW_NAME AS name, TABLE_NAME AS source_table
      FROM information_schema.VIEW_TABLE_USAGE WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?)
      ORDER BY VIEW_SCHEMA, VIEW_NAME, TABLE_NAME`, [target.database, directory]);
    const [triggers] = await db.query(`SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS source_table,
        ACTION_TIMING AS timing, EVENT_MANIPULATION AS operation
      FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA=? AND EVENT_OBJECT_TABLE IN (?)
      ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME`, [target.database, sources]);

    const blockers = [];
    const shape = new Map(tables.map(table => [table.name, table]));
    const inventory = [];
    for (const name of sources) {
      const table = shape.get(name);
      if (table?.type !== 'BASE TABLE' || table.engine !== 'InnoDB') {
        blockers.push({ code: 'DIRECTORY_SOURCE_TABLE_INVALID', table: name });
        continue;
      }
      const [[definition]] = await db.query(`SHOW CREATE TABLE \`${name}\``);
      const [[count]] = await db.query(`SELECT CAST(COUNT(*) AS CHAR) AS row_count FROM \`${name}\``);
      inventory.push({ name, rows: count.row_count, definition_sha256: schemaDigest(definition['Create Table']) });
    }
    if (shape.has(controlTable)) blockers.push({ code: 'DIRECTORY_AUTHORITY_CONTROL_PRESENT' });
    if (triggers.length) blockers.push({ code: 'DIRECTORY_SOURCE_TRIGGERS_REQUIRE_REVIEW' });

    let directoryHistory = null;
    if (inventory.some(table => table.name === 'mdm_publications') && inventory.some(table => table.name === 'mdm_version_log')) {
      const [publications] = await db.query(`SELECT kind, CAST(COUNT(*) AS CHAR) AS row_count FROM mdm_publications
        WHERE kind IN ('organization','roster') GROUP BY kind ORDER BY kind`);
      const [[audit]] = await db.query(`SELECT CAST(COUNT(*) AS CHAR) AS row_count FROM mdm_version_log a
        JOIN mdm_publications p ON p.id=a.entity_id
        WHERE a.entity_type='publication' AND p.kind IN ('organization','roster')`);
      directoryHistory = { publications, linked_audit_rows: audit.row_count };
    }
    const manifest = { target, deployment_id: options.deploymentId,
      ...(options.directoryDatabase && { destination: options.directoryDatabase }), tables, inventory, foreign_keys: foreignKeys,
      dependent_views: views, triggers, directory_history: directoryHistory, blockers };
    const maintainerCheck = options.maintainerEmployeeNos ? await inspectMaintainers(db, options.maintainerEmployeeNos) : null;
    return { schema_version: 'organization-directory-cutover-inventory-v1', manifest, manifest_digest: schemaDigest(manifest),
      ...(maintainerCheck && { maintainer_check: maintainerCheck }), applicable: blockers.length === 0, side_effects: 'none' };
  } finally {
    try { await db.rollback(); } finally { db.release(); }
  }
}

module.exports = { inspectDirectoryCutover };
