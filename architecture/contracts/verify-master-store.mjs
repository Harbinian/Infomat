// SQLite supports isolated repository checks only. No shared database or application files.
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
export function masterStore() {
  const db = new DatabaseSync(':memory:');
  db.function('LOCATE', (needle, value) => String(value).indexOf(needle) + 1);
  db.function('DATE_FORMAT', (value, format) => format && value);
  db.exec(`
CREATE TABLE departments(id INTEGER PRIMARY KEY,name,status);
INSERT INTO departments VALUES(1,'Fixture','active');
CREATE TABLE person(person_id INTEGER PRIMARY KEY,employee_no,person_name,status,employment_status,current_department_id);
CREATE TABLE user_accounts(account_id INTEGER PRIMARY KEY,person_id INTEGER,login_name,password_hash,must_change_password,account_status,auth_version INTEGER DEFAULT 1);
CREATE TABLE enterprise_directory_decisions(decision_id INTEGER PRIMARY KEY,target_account_id INTEGER,actor_account_id,actor_person_id,access_level);
CREATE TABLE enterprise_category_grants(account_id INTEGER,category_key);
CREATE TABLE enterprise_account_events(event_id INTEGER PRIMARY KEY,actor_kind,actor_account_id,actor_person_id,target_person_id,target_account_id INTEGER,action_name,category_key,before_status,after_status);
CREATE TABLE enterprise_registry(record_id PRIMARY KEY,record_kind,object_id,version_key,revision,payload,created_at DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE enterprise_registry_history(record_id,revision,actor_kind,actor_account_id,payload,changed_at DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE enterprise_registry_imports(file_digest PRIMARY KEY,object_count);
CREATE TABLE enterprise_file_categories(object_id,key_header,source_basis,publisher_person_ids,enabled);
CREATE TABLE enterprise_inventory_rules(rule_ref PRIMARY KEY,category_name,basis,baseline_basis,effective_from,effective_until,code_prefix,code_suffix,serial_width,first_serial,next_serial,last_serial,identity_fields,actor_account_id,actor_person_id);
CREATE TABLE enterprise_inventory(code PRIMARY KEY,name,category_name,specification,unit,identity_values,aliases_json,replaces_code,status,version_no,rule_ref);
CREATE TABLE enterprise_inventory_erp(account_set,inventory_code,erp_code,basis,actor_person_id,actor_account_id);
CREATE TABLE enterprise_inventory_requests(request_id PRIMARY KEY,request_hash,actor_person_id,actor_account_id,edition_id);
CREATE TABLE enterprise_file_requests AS SELECT * FROM enterprise_inventory_requests;
CREATE TABLE enterprise_editions(id PRIMARY KEY,category_key,object_key,version_no,title,row_count,content_hash,content_json,source_ref,actor_account_id,actor_person_id,change_reason,published_at DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE enterprise_edition_locks(lock_name PRIMARY KEY);
CREATE TABLE enterprise_employee_sync(singleton,synced_at);
INSERT INTO enterprise_employee_sync VALUES(1,CURRENT_TIMESTAMP);
CREATE TABLE enterprise_employee_current(values_json);
INSERT INTO enterprise_employee_current VALUES('["T1","Example","Fixture","在职"]');
INSERT INTO enterprise_category_grants VALUES(2,'employees'),(2,'inventory');
`);
  for (let i = 1; i <= 4; i++) {
    db.prepare("INSERT INTO person VALUES(?,?,?,'active','active',1)").run(i, 'TEST' + i, 'Actor' + i);
    if (i < 4) db.prepare("INSERT INTO user_accounts VALUES(?,?,?,NULL,0,'active',1)").run(i, i, 'TEST' + i);
  }
  let error, fault;
  function execute(sql, args = []) {
    if (sql.startsWith('SET TRANSACTION')) return [[]];
    if (fault && sql.includes('FROM enterprise_inventory_erp m'))
      throw Object.assign(Error('fixture'), { code: fault });
    const query = sql
      .replace(/ FOR (SHARE|UPDATE)$/, '')
      .replaceAll(' AS CHAR)', ' AS TEXT)')
      .replaceAll(' AS SIGNED)', ' AS INTEGER)')
      .replaceAll(' AS BINARY)', ' AS TEXT)')
      .replace('ON DUPLICATE KEY UPDATE', 'ON CONFLICT DO UPDATE SET')
      .replace("JSON_TYPE(f.publisher_person_ids)='ARRAY'", "json_type(f.publisher_person_ids)='array'")
      .replace("JSON_TYPE(r.payload->'$.name')='STRING'", "json_type(r.payload,'$.name')='text'");
    try {
      const statement = db.prepare(query);
      return [/^SELECT/i.test(query) ? statement.all(...args) : statement.run(...args)];
    } catch (e) {
      error = e;
      throw e;
    }
  }
  const connection = {
    execute,
    query: execute,
    beginTransaction: () => db.exec('BEGIN'),
    commit: () => db.exec('COMMIT'),
    rollback: async () => db.exec('ROLLBACK'),
    release: () => assert(!db.isTransaction),
  };
  const pool = { getConnection: () => connection };
  return {
    pool,
    fail: (code) => {
      fault = code;
    },
    check() {
      if (error) throw error;
      assert(!db.isTransaction);
    },
    close: () => db.close(),
    allowFile: (id) =>
      db.prepare("INSERT INTO enterprise_file_categories VALUES(?,'code','fixture','[2]',1)").run(id),
    async transaction(target, work) {
      assert.equal(target, pool);
      db.exec('BEGIN');
      try {
        const result = await work(connection);
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
