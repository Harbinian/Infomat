const {createHash}=require('node:crypto');
const {createMigrationPermit,verifyMigrationPermit}=require('./governanceMigrationAuthorization');
const {inspect,tables,statements}=require('./enterpriseSchema');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{code});};

async function accessDigest(db) {
  const hashes=[];
  for (const sql of [
    'SELECT account_id,person_id,login_name,account_status,must_change_password,auth_version FROM user_accounts ORDER BY account_id',
    'SELECT account_id,login_name,account_status,must_change_password,auth_version FROM system_admin_accounts ORDER BY account_id',
    'SELECT person_role_id,person_id,role_id,scope_type,scope_department_id,assignment_status,CAST(effective_from AS CHAR) starts,CAST(effective_to AS CHAR) ends FROM person_roles ORDER BY person_role_id',
    'SELECT role_id,role_code,parent_role_id,status,model_version FROM roles ORDER BY role_id',
    'SELECT role_id,perm_id,effect FROM role_permissions ORDER BY role_id,perm_id',
    'SELECT perm_id,perm_code,field_constraints FROM permissions ORDER BY perm_id',
    'SELECT person_id,employee_no,status,employment_status,current_department_id FROM person ORDER BY person_id',
    'SELECT id,code,status FROM departments ORDER BY id'
  ]) {
    const [rows]=await db.execute(sql);
    hashes.push(hash(rows.map(row=>Object.values(row).map(value=>value===null?null:String(value)))));
  }
  return hash(hashes);
}

async function prepare(pool,options) {
  if (!['inspect','apply'].includes(options.mode)) fail('GOVERNANCE_MIGRATION_COMPONENT_INVALID');
  const write=options.mode==='apply';
  const db=await pool.getConnection();
  let locked=false;
  try {
    const permit=await createMigrationPermit(db,options,{write});
    if(write) {
      const [[r]]=await db.execute("SELECT GET_LOCK('mdm_enterprise_schema_v1',10) acquired");
      if(Number(r.acquired)!==1)fail('GOVERNANCE_MIGRATION_BUSY');
      locked=true;
    }
    const [[gate]]=await db.execute('SELECT deployment_id FROM directory_authority_lock WHERE singleton=1');
    if(gate?.deployment_id!==options.deploymentId)fail('GOVERNANCE_MIGRATION_DIRECTORY_TARGET_MISMATCH');
    const before=await inspect(db);
    const access=await accessDigest(db);
    const manifest_digest=hash([options.database,options.serverUuid,options.deploymentId,statements,before,access]);
    const result={manifest_digest,access_digest:access,applicable:!before.incompatible.length,...before};
    if(!write)return result;
    if(!result.applicable || options.expectedManifestDigest!==manifest_digest)fail('GOVERNANCE_MIGRATION_PRECHECK_FAILED');
    await verifyMigrationPermit(db,permit,{write:true});
    for(const table of tables) if(before.missing.includes(table.name)) await db.execute(table.sql);
    if(!(await inspect(db)).ready || await accessDigest(db)!==access)fail('GOVERNANCE_MIGRATION_SCHEMA_OR_ACCESS_CHANGED');
    return {...result,ready:true,created:before.missing,missing:[],access_preserved:true};
  } finally {
    if(locked)await db.execute("SELECT RELEASE_LOCK('mdm_enterprise_schema_v1')").catch(()=>{});
    db.release();
  }
}
module.exports={prepare,accessDigest};
