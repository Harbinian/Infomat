// Isolated adapter only. Keep the directory's actual identity, planning, audit,
// and publication repositories. SQLite cannot verify MySQL locks or privileges.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

export const subjectId = '9007199254741001';

// Translate the two correlated JSON_TABLE expansions. The route's person filter,
// cursor predicate, ordering and limit still run on the real saved audit records.
function transferRows(sql) {
  const start = sql.indexOf('JOIN JSON_TABLE(');
  const end = sql.indexOf("WHERE a.entity_type='publication'", start);
  assert(start > 0 && end > start && sql.includes('personnel_transfers') && sql.includes('FOR ORDINALITY'));
  return (
    sql.slice(0, start) +
    `
    JOIN json_each(COALESCE(
      json_extract(a.metadata_json,'$.personnel_transfers'),
      CASE WHEN json_type(a.metadata_json,'$.personnel_transfer')='object' THEN
        json_array(json_patch(json_extract(a.metadata_json,'$.personnel_transfer'),
          json_object('person_id',json_extract(a.metadata_json,'$.entity_id'),
            'employee_no',json_extract(a.metadata_json,'$.after.employee_no'),
            'person_name',json_extract(a.metadata_json,'$.after.person_name'),'mode','applied')))
        ELSE '[]' END)) AS entries
  ` +
    sql.slice(end)
  )
    .replace('details.actor_name', "json_extract(a.metadata_json,'$.actor_name') AS actor_name")
    .replace('details.audit_reason', "json_extract(a.metadata_json,'$.reason') AS audit_reason")
    .replace('details.source_sheet_name', "json_extract(a.metadata_json,'$.sheet_name') AS source_sheet_name")
    .replace('entries.item_no,', '(entries.key+1) AS item_no,')
    .replaceAll('entries.item_no', '(entries.key+1)')
    .replaceAll('entries.person_id', "json_extract(entries.value,'$.person_id')")
    .replace('entries.record_json AS CHAR CHARACTER SET utf8mb4', 'entries.value AS TEXT');
}

export function directoryStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE directory_authority_lock(singleton INTEGER PRIMARY KEY);
    INSERT INTO directory_authority_lock VALUES (1);
    CREATE TABLE departments(id INTEGER PRIMARY KEY,code TEXT UNIQUE,name TEXT,parent_id INTEGER,department_type TEXT,
      status TEXT,final_responsible_person_id TEXT,data_owner_person_id TEXT,path TEXT,source_system TEXT);
    INSERT INTO departments(id,code,name,status) VALUES (1,'A','合成甲组','active'),(2,'B','合成乙组','active');
    CREATE TABLE person(person_id TEXT PRIMARY KEY,employee_no TEXT UNIQUE,person_name TEXT,
      current_department_id INTEGER,employment_status TEXT,status TEXT,mobile TEXT,email TEXT,
      employment_stage TEXT,job_title TEXT,gender TEXT,hire_date TEXT,personnel_category TEXT,oa_no TEXT);
    INSERT INTO person(person_id,employee_no,person_name,current_department_id,employment_status,status,mobile,email,job_title)
      VALUES ('1','TEST01','演练经办',1,'active','active',NULL,NULL,'经办'),
        ('${subjectId}','TEST02','演练员工',1,'active','active','sample-only','test@example.invalid','原岗位');
    CREATE TABLE user_accounts(account_id INTEGER PRIMARY KEY,person_id TEXT,login_name TEXT,
      account_status TEXT,auth_version INTEGER,must_change_password INTEGER);
    INSERT INTO user_accounts VALUES(11,'1','TEST01','active',1,0);
    CREATE TABLE person_roles(person_role_id INTEGER PRIMARY KEY,person_id TEXT,role_id INTEGER,scope_department_id INTEGER,
      assignment_status TEXT,scope_type TEXT,effective_from TEXT,effective_to TEXT,authorization_basis TEXT);
    CREATE TABLE roles(role_id INTEGER PRIMARY KEY,role_code TEXT,role_name TEXT,role_group TEXT,status TEXT,model_version TEXT);
    CREATE TABLE org_unit(org_unit_id INTEGER PRIMARY KEY,org_unit_code TEXT UNIQUE,org_unit_name TEXT,org_type TEXT,
      department_id INTEGER,manager_person_id TEXT,status TEXT,created_by TEXT,updated_by TEXT);
    INSERT INTO org_unit VALUES (4,'O1','演练办公室','office',1,'1','active','1','1');
    CREATE TABLE office_membership(office_id INTEGER,person_id TEXT,status TEXT DEFAULT 'active',
      created_by_person_id TEXT,updated_by_person_id TEXT,PRIMARY KEY(office_id,person_id));
    INSERT INTO office_membership VALUES(4,'1','active','1','1');
    CREATE TABLE mdm_todo_office_assignments(todo_id INTEGER,office_id INTEGER,assignee_person_id TEXT);
    CREATE TABLE mdm_todos(id INTEGER PRIMARY KEY,status TEXT);
    CREATE TABLE mdm_publications(id INTEGER PRIMARY KEY,publication_ref TEXT UNIQUE,request_id TEXT UNIQUE,
      kind TEXT,dataset_key TEXT,title TEXT,version_no INTEGER,previous_publication_id INTEGER,
      source_file_name TEXT,content_hash TEXT,payload_json TEXT,row_count INTEGER,published_by_person_id TEXT,
      published_at INTEGER DEFAULT (unixepoch()),UNIQUE(kind,dataset_key,version_no));
    CREATE TABLE mdm_version_log(id INTEGER PRIMARY KEY,entity_type TEXT,entity_id INTEGER,operation TEXT,
      operated_by_person_id TEXT,metadata_json TEXT,operated_at INTEGER DEFAULT (unixepoch()));
  `);
  let failure;
  function execute(sql, params = []) {
    if (sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') return [[]];
    if (sql === "SELECT SHA2(CONCAT_WS('/',DATABASE(),@@server_uuid),256) stream")
      return [[{ stream: 'b'.repeat(64) }]];
    if (sql.includes('JOIN JSON_TABLE(')) sql = transferRows(sql);
    if (params.some(Array.isArray)) {
      assert.equal(params.length, 1);
      sql = sql.replace(' IN (?)', ' IN (' + params[0].map(() => '?').join(',') + ')');
      params = params[0];
    }
    const query = sql
      .replace(/ FOR (?:SHARE|UPDATE)\s*$/, '')
      .replaceAll('AS CHAR)', 'AS TEXT)')
      .replaceAll('AS SIGNED)', 'AS INTEGER)')
      .replaceAll('LAST_INSERT_ID()', 'last_insert_rowid()')
      .replaceAll('ON DUPLICATE KEY UPDATE', 'ON CONFLICT DO UPDATE SET')
      .replace(/UNIX_TIMESTAMP\(([.\w]+)\)/g, '$1')
      .replace(/DATE_FORMAT\(([.\w]+),'%Y-%m-%d'\)/g, '$1');
    try {
      const statement = db.prepare(query);
      return [/^\s*SELECT\b/i.test(query) ? statement.all(...params) : statement.run(...params)];
    } catch (error) {
      if (error.message !== 'isolated audit failure') failure = error;
      throw error;
    }
  }
  const connection = {
    query: execute,
    execute,
    beginTransaction: () => db.exec('BEGIN'),
    commit: () => db.exec('COMMIT'),
    rollback: () => db.exec('ROLLBACK'),
    release: () => assert(!db.isTransaction),
  };
  return {
    pool: { query: execute, execute, getConnection: () => connection },
    exec: (sql) => db.exec(sql),
    check() {
      if (failure) throw failure;
      assert(!db.isTransaction);
    },
    failAudit(on) {
      db.exec(
        on
          ? `CREATE TRIGGER block_log BEFORE INSERT ON mdm_version_log
      BEGIN SELECT RAISE(ABORT,'isolated audit failure'); END`
          : 'DROP TRIGGER block_log'
      );
    },
    counts() {
      return ['mdm_publications', 'mdm_version_log'].map(
        (table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
      );
    },
    close: () => db.close(),
  };
}
