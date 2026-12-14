const { assertIsolatedDirectoryTarget } = require('../mdm-platform/server/directoryAuthorityLock');
const { personnelColumns, personnelColumnsReady, preparePersonnelColumns } = require('./personnel-layout.cjs');

const directoryTables = ['departments', 'person', 'org_unit', 'office_membership'];
const historyTables = ['mdm_publications', 'mdm_version_log'];
const authorityViews = {
  user_accounts: 'account_id,person_id,login_name,account_status,must_change_password,auth_version',
  person_roles: 'person_role_id,person_id,role_id,scope_type,scope_department_id,authorization_basis,effective_from,effective_to,assignment_status',
  roles: 'role_id,role_code,role_name,role_group,parent_role_id,status,model_version',
  permissions: 'perm_id,perm_code,field_constraints',
  role_permissions: 'role_id,perm_id,effect',
  mdm_todo_office_assignments: 'todo_id,office_id,assignee_person_id',
  mdm_todos: 'id,status'
};

function directoryDatabase(mdmDatabase) {
  const match = /^stage\d{2}_isolated_([a-f0-9]{32})$/.exec(mdmDatabase);
  if (!match) throw new Error('Invalid isolated MDM database');
  return `directory_isolated_${match[1]}`;
}

// Only runs before starting the isolated pair. DDL across schemas implicitly commits.
async function prepareLocalDirectoryLayout(db, env) {
  assertIsolatedDirectoryTarget(env);
  const mdm = env.MYSQL_DATABASE;
  const directory = directoryDatabase(mdm);
  const [[selected]] = await db.query('SELECT DATABASE() AS db');
  if (selected.db !== mdm) throw new Error('Isolated MDM database does not match connection');
  const [tables] = await db.query(`SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES
    WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?)`, [mdm, [...directoryTables, ...historyTables]]);
  if (tables.length !== directoryTables.length + historyTables.length || tables.some(table => table.ENGINE !== 'InnoDB')) {
    throw new Error('Isolated directory source tables are not ready');
  }
  const [triggers] = await db.query(`SELECT TRIGGER_NAME FROM information_schema.TRIGGERS
    WHERE EVENT_OBJECT_SCHEMA=? AND EVENT_OBJECT_TABLE IN (?)`, [mdm, directoryTables]);
  if (triggers.length) throw new Error('Directory tables with triggers require a reviewed migration');

  await db.query(`CREATE DATABASE ${directory} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  for (const table of historyTables) await db.query(`CREATE TABLE ${directory}.${table} LIKE ${mdm}.${table}`);
  await db.query(`INSERT INTO ${directory}.mdm_publications SELECT p.* FROM ${mdm}.mdm_publications p
    WHERE p.kind IN ('organization','roster')`);
  await db.query(`INSERT INTO ${directory}.mdm_version_log SELECT a.* FROM ${mdm}.mdm_version_log a
    JOIN ${directory}.mdm_publications p ON p.id=a.entity_id WHERE a.entity_type='publication'`);
  await db.query(`RENAME TABLE ${directoryTables.map(table => `${mdm}.${table} TO ${directory}.${table}`).join(', ')}`);
  for (const table of directoryTables) {
    await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${mdm}.${table} AS SELECT * FROM ${directory}.${table}`);
  }
  for (const [table, columns] of Object.entries(authorityViews)) {
    await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${directory}.${table} AS SELECT ${columns} FROM ${mdm}.${table}`);
  }
  await db.query(`CREATE TABLE ${directory}.directory_authority_lock (singleton TINYINT PRIMARY KEY CHECK (singleton=1)) ENGINE=InnoDB`);
  await db.query(`INSERT INTO ${directory}.directory_authority_lock VALUES (1)`);
  await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${mdm}.directory_authority_lock AS
    SELECT singleton FROM ${directory}.directory_authority_lock`);
  await preparePersonnelColumns(db,directory);
  return { mdm, directory };
}

async function grantDirectoryRuntime(db, directory, account, host = '%') {
  const validTarget = host === '%' ? /^directory_isolated_[a-f0-9]{32}$/.test(directory)
    : /^directory_[a-z0-9_]{1,54}$/.test(directory) && (host === 'localhost' || require('node:net').isIP(host) === 4);
  if (!validTarget || !/^[a-z][a-z0-9_]{0,31}$/.test(account)) {
    throw new Error('Invalid directory runtime grant target');
  }
  const principal = "'"+account+"'@'"+host+"'";
  const personDetails = await personnelColumnsReady(db,directory) ? ','+personnelColumns.join(',') : '';
  await db.query(`GRANT SELECT ON ${directory}.* TO ${principal}`);
  await db.query(`GRANT UPDATE (singleton) ON ${directory}.directory_authority_lock TO ${principal}`);
  await grantDirectoryWrites(db,directory,principal,personDetails);
}

async function grantDirectoryWrites(db,directory,principal,personDetails) {
  const editable = {
    departments: ['code,name,department_type,status,source_system', 'name,department_type,status,parent_id,path'],
    person: ['employee_no,person_name,current_department_id,employment_status,mobile,email,status'+personDetails, 'person_name,current_department_id,employment_status,mobile,email'+personDetails],
    org_unit: ['org_unit_code,org_unit_name,org_type,department_id,manager_person_id,status,created_by,updated_by', 'org_unit_name,department_id,manager_person_id,status,updated_by'],
    office_membership: ['office_id,person_id,created_by_person_id,updated_by_person_id', 'status,updated_by_person_id']
  };
  for (const [table, [insert, update]] of Object.entries(editable)) {
    await db.query(`GRANT INSERT (${insert}), UPDATE (${update}) ON ${directory}.${table} TO ${principal}`);
  }
  for (const table of historyTables) await db.query(`GRANT INSERT ON ${directory}.${table} TO ${principal}`);
}

async function grantPairedDirectory(db, database, account) {
  directoryDatabase(database);
  if (!/^paired_dir_[a-f0-9]{12}$/.test(account) || !await personnelColumnsReady(db,database)) {
    throw new Error('Invalid isolated directory account or personnel layout');
  }
  const principal = "'"+account+"'@'%'";
  for (const table of [...directoryTables,...historyTables]) await db.query(`GRANT SELECT ON ${database}.${table} TO ${principal}`);
  for (const [view] of Object.values(require('../mdm-platform/server/pairedRelations').interfaces.directory)) {
    await db.query(`GRANT SELECT ON ${database}.${view} TO ${principal}`);
  }
  await db.query(`GRANT SELECT, UPDATE (singleton) ON ${database}.directory_authority_lock TO ${principal}`);
  await grantDirectoryWrites(db,database,principal,','+personnelColumns.join(','));
}

module.exports = { directoryDatabase, prepareLocalDirectoryLayout, grantDirectoryRuntime, grantPairedDirectory, directoryTables, authorityViews };
