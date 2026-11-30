const { verifyTargetIdentity, createMigrationPermit, verifyMigrationPermit } = require('../mdm-platform/server/governanceMigrationAuthorization');
const { inspectDirectoryCutover } = require('../mdm-platform/server/directoryCutoverInventory');
const { directoryTables, authorityViews } = require('./mysql-layout.cjs');

const error = code => Object.assign(new Error(code),{code});
const fail = code => { throw error(code); };

function databases(options) {
  const mdm = options.database, directory = options.directoryDatabase;
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(mdm || '') || !/^directory_[a-z0-9_]{1,54}$/.test(directory || '') || mdm === directory) {
    fail('GOVERNANCE_MIGRATION_DIRECTORY_TARGET_INVALID');
  }
  return {mdm,directory};
}

async function layoutState(db,{mdm,directory}) {
  const [rows] = await db.query(`SELECT TABLE_SCHEMA AS schema_name,TABLE_NAME AS name,TABLE_TYPE AS type
    FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (?) AND TABLE_NAME IN (?)`,
  [[mdm,directory],[...directoryTables,'directory_authority_lock']]);
  return new Map(rows.map(row=>[row.schema_name+'.'+row.name,row.type]));
}

async function createReadViews(db,{mdm,directory}) {
  for (const [table, columns] of Object.entries(authorityViews)) {
    await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${directory}.${table} AS SELECT ${columns} FROM ${mdm}.${table}`);
  }
  // Keep publication IDs and audit references in the same sequence for rollback.
  await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${directory}.mdm_publications AS
    SELECT * FROM ${mdm}.mdm_publications WHERE kind IN ('organization','roster') WITH CASCADED CHECK OPTION`);
  await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${directory}.mdm_version_log AS
    SELECT * FROM ${mdm}.mdm_version_log WHERE entity_type='publication' AND entity_id IN
      (SELECT id FROM ${mdm}.mdm_publications WHERE kind IN ('organization','roster')) WITH CASCADED CHECK OPTION`);
}

async function revertTables(db,names) {
  const {mdm,directory} = names;
  const state = await layoutState(db,names);
  const moved = directoryTables.filter(table=>state.get(directory+'.'+table)==='BASE TABLE');
  if (moved.length !== 0 && moved.length !== directoryTables.length) fail('GOVERNANCE_MIGRATION_DIRECTORY_PARTIAL_TABLE_STATE');
  const possibleViews = [...directoryTables,'directory_authority_lock'];
  const views = [];
  for (const table of possibleViews) {
    if (state.get(mdm+'.'+table) !== 'VIEW') continue;
    const [references] = await db.execute(`SELECT TABLE_SCHEMA AS ref_schema,TABLE_NAME AS ref_table FROM information_schema.VIEW_TABLE_USAGE
      WHERE VIEW_SCHEMA=? AND VIEW_NAME=?`,[mdm,table]);
    if (references.length !== 1 || references[0].ref_schema !== directory || references[0].ref_table !== table) {
      fail('GOVERNANCE_MIGRATION_DIRECTORY_COMPATIBILITY_VIEW_CHANGED');
    }
    views.push(mdm+'.'+table);
  }
  if (moved.some(table => state.get(mdm+'.'+table)==='BASE TABLE')) fail('GOVERNANCE_MIGRATION_DIRECTORY_ROLLBACK_COLLISION');
  if (views.length) await db.query('DROP VIEW '+views.join(', '));
  if (moved.length) {
    await db.query('RENAME TABLE '+moved.map(table=>directory+'.'+table+' TO '+mdm+'.'+table).join(', '));
  }
  if (state.get(directory+'.directory_authority_lock')==='BASE TABLE') {
    await db.query(`DELETE FROM ${directory}.directory_authority_lock WHERE singleton=1`);
  }
}

async function withCutoverLock(pool,options,work) {
  const names = databases(options);
  const db = await pool.getConnection();
  let locked = false;
  try {
    const permit = await createMigrationPermit(db,options,{write:true});
    const [[row]] = await db.execute("SELECT GET_LOCK('infomat_organization_directory_cutover_v1',10) AS locked");
    if (Number(row.locked) !== 1) fail('GOVERNANCE_MIGRATION_DIRECTORY_BUSY');
    locked = true;
    await verifyMigrationPermit(db,permit,{write:true});
    return await work(db,names);
  } finally {
    try { if (locked) await db.execute("SELECT RELEASE_LOCK('infomat_organization_directory_cutover_v1')"); }
    finally { db.release(); }
  }
}

async function prepareFormalDirectoryLayout(pool,options) {
  return withCutoverLock(pool,options,async(db,names)=>{
    const {mdm,directory} = names;
    const source = await inspectDirectoryCutover(pool,options);
    if (!source.applicable || source.manifest_digest !== options.expectedManifestDigest) fail('GOVERNANCE_MIGRATION_DIRECTORY_INVENTORY_CHANGED');
    const [[existing]] = await db.execute('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?',[directory]);
    if (existing) fail('GOVERNANCE_MIGRATION_DIRECTORY_DESTINATION_EXISTS');
    await db.query(`CREATE DATABASE ${directory} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    try {
      await createReadViews(db,names);
      await db.query(`CREATE TABLE ${directory}.directory_authority_lock (
        singleton TINYINT PRIMARY KEY CHECK (singleton=1),deployment_id CHAR(36) NOT NULL) ENGINE=InnoDB`);
      await db.execute(`INSERT INTO ${directory}.directory_authority_lock VALUES (1,?)`,[options.deploymentId]);
      await db.query('RENAME TABLE '+directoryTables.map(table=>mdm+'.'+table+' TO '+directory+'.'+table).join(', '));
      for (const table of [...directoryTables,'directory_authority_lock']) {
        await db.query(`CREATE ALGORITHM=MERGE SQL SECURITY DEFINER VIEW ${mdm}.${table} AS SELECT * FROM ${directory}.${table}`);
      }
      return {...names,prepared:true,deploymentId:options.deploymentId};
    } catch (err) {
      try { await revertTables(db,names); }
      catch (rollbackError) { throw Object.assign(error('GOVERNANCE_MIGRATION_DIRECTORY_COMPENSATION_FAILED'),{cause:rollbackError}); }
      throw err;
    }
  });
}

async function revertFormalDirectoryLayout(pool,options) {
  return withCutoverLock(pool,options,async(db,names)=>{
    const [[row]] = await db.execute(`SELECT deployment_id FROM ${names.directory}.directory_authority_lock WHERE singleton=1`);
    if (row?.deployment_id !== options.deploymentId) fail('GOVERNANCE_MIGRATION_DIRECTORY_DEPLOYMENT_CHANGED');
    await verifyTargetIdentity(db,options);
    await revertTables(db,names);
    return {...names,reverted:true,deploymentId:options.deploymentId};
  });
}

module.exports = {prepareFormalDirectoryLayout,revertFormalDirectoryLayout};
