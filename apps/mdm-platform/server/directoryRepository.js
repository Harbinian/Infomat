const crypto = require('node:crypto');
const {sessionSubject,identityInteger,sameIdentityInteger} = require('./sessionSubject');
const {readPersonAuthority} = require('./identityMysqlRepository');
const identity = require('./pairedRelations').relations('directory');
const {directoryPlan,applyDirectory} = require('./publicationRepository');
const {SCHEMA_VERSION,hash,error,id,normalizeChange,rowFor,prepareChange} = require('./directoryContract');
const {detailSelect,directoryEmployment} = require('./directoryPersonnel');
const {MAX_ROWS} = require('./publicationSpreadsheet');
const {captureEmployeeChanges} = require('./directoryEmployeeFeed');

// This projection is shared by the browser and future authenticated consumers.
// The hash covers contact fields too; callers only receive those fields explicitly.
async function readDirectorySnapshot(db, {includeContacts = false, lock = false, personnelDetails = false} = {}) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const [departments] = await db.query('SELECT CAST(id AS CHAR) AS id,code,name,CAST(parent_id AS CHAR) AS parent_id,department_type,status,CAST(final_responsible_person_id AS CHAR) AS final_responsible_person_id,CAST(data_owner_person_id AS CHAR) AS data_owner_person_id FROM departments ORDER BY id' + suffix);
  const [persons] = await db.query('SELECT CAST(person_id AS CHAR) AS person_id,employee_no,person_name,CAST(current_department_id AS CHAR) AS current_department_id,employment_status,status,mobile,email'
    + (personnelDetails ? detailSelect : '') + ' FROM person ORDER BY person_id' + suffix);
  const directoryPersons = personnelDetails ? persons.map(row => {
    const {employment_stage,...person} = row;
    return {...person,employment_status:directoryEmployment(row)};
  }) : persons;
  const [offices] = await db.query("SELECT CAST(org_unit_id AS CHAR) AS id,org_unit_code AS code,org_unit_name AS name,CAST(department_id AS CHAR) AS department_id,CAST(manager_person_id AS CHAR) AS manager_person_id,status FROM org_unit WHERE org_type='office' ORDER BY org_unit_id" + suffix);
  const [memberships] = await db.query('SELECT CAST(office_id AS CHAR) AS office_id,CAST(person_id AS CHAR) AS person_id,status FROM office_membership ORDER BY person_id,office_id' + suffix);
  const exact = (row, fields) => Object.fromEntries(Object.entries(row).map(([field,value]) => [field, fields.includes(field) ? (value == null ? null : id(value)) : value]));
  const content = {
    departments:departments.map(row => exact(row,['id','parent_id','final_responsible_person_id','data_owner_person_id'])),
    persons:directoryPersons.map(row => ({...exact(row,['person_id','current_department_id']),office_ids:memberships.filter(member => member.status === 'active' && sameIdentityInteger(member.person_id,row.person_id)).map(member => id(member.office_id))})),
    offices:offices.map(row => exact(row,['id','department_id','manager_person_id']))
  };
  const snapshot_hash = hash({...content,memberships});
  if (!includeContacts) content.persons = content.persons.map(({mobile,email,...person}) => person);
  return {schema_version:SCHEMA_VERSION,source:'3000',snapshot_hash,...content};
}

async function lockDirectoryActor(db, actor, directoryAccess = null) {
  const subject = sessionSubject(actor), personId = identityInteger(subject.personId);
  if (!personId || subject.kind === 'system_admin') throw error('当前账号无权维护组织与人员目录', 'DIRECTORY_ACCESS_DENIED', 403);
  await db.execute(`SELECT account_id FROM ${identity.user_accounts} WHERE person_id=CAST(? AS SIGNED) FOR SHARE`,[String(personId)]);
  await db.execute('SELECT person_id FROM person WHERE person_id=CAST(? AS SIGNED) FOR UPDATE',[String(personId)]);
  await db.execute(`SELECT person_role_id FROM ${identity.person_roles} WHERE person_id=CAST(? AS SIGNED) FOR SHARE`,[String(personId)]);
  const authority = await readPersonAuthority(db,actor,personId,{currentRead:true,consumer:'directory'});
  if (!authority.valid || authority.user.employment_status !== 'active' ||
      (directoryAccess === null ? authority.readOnly || !authority.permissions.has('directory:maintain') : directoryAccess !== 'maintain')) {
    throw error('账号或目录维护授权已变化，请重新登录核对', 'DIRECTORY_ACCESS_CHANGED', 403);
  }
  return {personId, name:authority.user.personName};
}

function transferPosition(snapshot, person) {
  const department = rowFor(snapshot,'department',person.current_department_id);
  return {department_name:department?.name ?? null, department_code:department?.code ?? null, job_title:person.job_title ?? null};
}

function transferDepartmentLabel({department_name,department_code}) {
  return [department_name,department_code].filter(Boolean).join(' · ');
}

const transferDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});

async function readPersonnelTransfers(db, {personIds, before, limit=25} = {}) {
  if (!Number.isInteger(limit) || limit<1 || limit>MAX_ROWS) throw new RangeError('Invalid personnel transfer page size');
  const filters=[], params=[];
  if (personIds?.length) {
    filters.push('entries.person_id IN ('+personIds.map(() => '?').join(',')+')');
    params.push(...personIds);
  }
  if (before) {
    filters.push('(a.id < CAST(? AS SIGNED) OR (a.id=CAST(? AS SIGNED) AND entries.item_no<?))');
    params.push(before.auditId,before.auditId,before.item);
  }
  const [records] = await db.execute(`SELECT CAST(a.id AS CHAR) AS record_cursor, entries.item_no,
      CAST(a.entity_id AS CHAR) AS audit_id, UNIX_TIMESTAMP(a.operated_at) AS operated_epoch,
      details.actor_name, details.audit_reason, details.source_sheet_name, p.source_file_name,
      CAST(entries.record_json AS CHAR CHARACTER SET utf8mb4) AS record_json
    FROM mdm_version_log a
    JOIN mdm_publications p ON p.id=a.entity_id AND p.kind='roster'
    JOIN JSON_TABLE(IF(JSON_VALID(a.metadata_json),a.metadata_json,'{}'),'$' COLUMNS(
      person_id VARCHAR(20) PATH '$.entity_id',
      employee_no VARCHAR(128) PATH '$.after.employee_no',
      person_name VARCHAR(255) PATH '$.after.person_name',
      actor_name VARCHAR(255) PATH '$.actor_name',
      audit_reason VARCHAR(2000) PATH '$.reason',
      source_sheet_name VARCHAR(128) PATH '$.sheet_name',
      single_transfer JSON PATH '$.personnel_transfer',
      batch_transfers JSON PATH '$.personnel_transfers'
    )) AS details
    JOIN JSON_TABLE(COALESCE(details.batch_transfers,
      CASE WHEN details.single_transfer IS NOT NULL THEN JSON_ARRAY(JSON_MERGE_PATCH(details.single_transfer,
        JSON_OBJECT('person_id',details.person_id,'employee_no',details.employee_no,'person_name',details.person_name,'mode','applied')))
        ELSE JSON_ARRAY() END),'$[*]' COLUMNS(
      item_no FOR ORDINALITY, person_id VARCHAR(20) PATH '$.person_id', record_json JSON PATH '$'
    )) AS entries
    WHERE a.entity_type='publication' AND a.operation IN ('directory_change','publish')
      ${filters.length ? 'AND '+filters.join(' AND ') : ''}
    ORDER BY a.id DESC,entries.item_no DESC LIMIT ${limit+1}`, params);
  const rows = records.slice(0,limit).map(row => {
    const entry=JSON.parse(row.record_json);
    const operatedAt=new Date(Number(row.operated_epoch)*1000);
    return {
      audit_id:row.audit_id, person_id:entry.person_id, employee_no:entry.employee_no, person_name:entry.person_name,
      operated_at:operatedAt.toISOString(), effective_date:entry.effective_date || transferDay.format(operatedAt),
      actor_name:row.actor_name, reason:entry.reason || row.audit_reason,
      mode:entry.mode, source_row:entry.source_row ?? null, source_file_name:entry.source_row ? row.source_file_name : null,
      source_sheet_name:row.source_sheet_name,
      before:entry.before, after:entry.after
    };
  });
  const last=records[limit-1];
  return {rows,next_cursor:records.length > limit ? last.record_cursor+':'+last.item_no : null};
}

function makeDirectoryRepository(pool, { lockAuthority, verifyActor = lockDirectoryActor, source = '3000', personnelDetails = false } = {}) {
  const personnelOptions = {personnelDetails};
  const privateSnapshotOptions = {includeContacts:true,lock:true,personnelDetails};
  // The isolated authority lock serializes receipt and version allocation.
  // History is insert-only for that connection, so read existing receipts with a shared lock.
  const historyLock = lockAuthority ? ' FOR SHARE' : ' FOR UPDATE';
  async function transaction(action) {
    const db = await pool.getConnection();
    try { await db.beginTransaction(); const result = await action(db); await db.commit(); return result; }
    catch (err) {
      await db.rollback();
      if (['ER_DUP_ENTRY','ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(err.code)) throw error('目录已被其他人员更新，请保留输入并刷新核对', 'DIRECTORY_SOURCE_CHANGED', 409);
      throw err;
    } finally { db.release(); }
  }
  async function plan(db,input) {
    const snapshot = await readDirectorySnapshot(db,privateSnapshotOptions);
    const prepared = prepareChange(snapshot,input,personnelOptions);
    if (snapshot.snapshot_hash !== prepared.change.expected_snapshot_hash) throw error('目录已变化，原输入已保留，请刷新后重新核对', 'DIRECTORY_SOURCE_CHANGED', 409);
    const directory = await directoryPlan(db,prepared.normalized,true,personnelOptions);
    if (prepared.change.record_transfer) {
      const departmentChange = directory.reviewChanges[0].fields.find(field => field.field==='department_name');
      if (departmentChange) {
        departmentChange.before=transferDepartmentLabel(transferPosition(snapshot,prepared.existing));
        departmentChange.after=transferDepartmentLabel(transferPosition(snapshot,directory.changes[0].desired));
      }
    }
    return {...prepared,snapshot,directory};
  }
  return {
    snapshot(options = {}) { return transaction(async db => ({ ...await readDirectorySnapshot(db,{...options,personnelDetails}), source })); },
    preview(input,actor) {
      return transaction(async db => {
        if (lockAuthority) await lockAuthority(db);
        await verifyActor(db,actor);
        const prepared = await plan(db,input);
        return {snapshot_hash:prepared.snapshot.snapshot_hash,request_hash:prepared.requestHash,changes:prepared.directory.reviewChanges,errors:prepared.directory.errors,summary:prepared.directory.summary};
      });
    },
    save(input,actor) {
      const requestId = String(input?.request_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) throw error('保存请求标识无效');
      const requestHash = hash(normalizeChange(input,personnelOptions));
      if (requestHash !== input.request_hash) throw error('保存内容或原因与核对内容不一致，请重新核对', 'DIRECTORY_PREVIEW_CHANGED', 409);
      return transaction(async db => {
        if (lockAuthority) await lockAuthority(db);
        const {personId:actorId} = await verifyActor(db,actor);
        const [existing] = await db.execute('SELECT CAST(id AS CHAR) AS id,publication_ref,CAST(published_by_person_id AS CHAR) AS published_by_person_id,payload_json FROM mdm_publications WHERE request_id=?' + historyLock,[requestId]);
        if (existing[0]) {
          const content = JSON.parse(existing[0].payload_json), saved = content.directory_change;
          if (!saved || saved.request_hash !== requestHash || !sameIdentityInteger(existing[0].published_by_person_id,actorId)) throw error('相同请求标识不能用于其他变更', 'DIRECTORY_REQUEST_REUSED', 409);
          return {id:String(existing[0].id),publication_ref:existing[0].publication_ref,...saved.receipt,idempotent:true};
        }
        const prepared = await plan(db,input);
        if (prepared.directory.errors.length) throw Object.assign(error('目录信息仍有待处理问题', 'DIRECTORY_REVIEW_REQUIRED'),{details:{issues:prepared.directory.errors}});
        if (!prepared.directory.summary.added && !prepared.directory.summary.updated) throw error('未发现需要保存的目录变更', 'DIRECTORY_NO_CHANGE');
        // Capture the actor's name before applying a possible self-edit.
        // Old audit records remain untouched and never borrow a current name.
        const actorName = prepared.snapshot.persons.find(person => sameIdentityInteger(person.person_id,actorId))?.person_name;
        const kind = prepared.normalized.content.kind;
        const [versions] = await db.execute('SELECT CAST(id AS CHAR) AS id,version_no FROM mdm_publications WHERE kind=? AND dataset_key=? ORDER BY version_no DESC LIMIT 1' + historyLock,[kind,kind]);
        const apply = () => applyDirectory(db,kind,prepared.directory.changes,actorId);
        const feed = {};
        if (source === 'organization-directory') feed.employee_changes = await captureEmployeeChanges(db,kind,prepared.directory.changes,apply);
        else await apply();
        const after = await readDirectorySnapshot(db,privateSnapshotOptions);
        const codeField = prepared.change.entity === 'person' ? 'employee_no' : 'code';
        const rows = after[prepared.change.entity === 'person' ? 'persons' : prepared.change.entity === 'department' ? 'departments' : 'offices'];
        const updated = prepared.change.id ? rowFor(after,prepared.change.entity,prepared.change.id) : rows.find(row => row[codeField] === prepared.change.values[codeField]);
        if (!updated) throw new Error('DIRECTORY_SAVED_RECORD_MISSING');
        const entityId = String(prepared.change.entity === 'person' ? updated.person_id : updated.id);
        const receipt = {entity:prepared.change.entity,entity_id:entityId,operation:prepared.change.operation,snapshot_hash:after.snapshot_hash};
        const content = {...prepared.normalized.content,directory_change:{request_hash:requestHash,receipt}};
        const ref = crypto.randomUUID(), contentHash = hash(content);
        await db.execute('INSERT INTO mdm_publications(publication_ref,request_id,kind,dataset_key,title,version_no,previous_publication_id,source_file_name,content_hash,payload_json,row_count,published_by_person_id) VALUES (?,?,?,?,?,?,?,?,?,?,1,?)',
          [ref,requestId,kind,kind,content.title,Number(versions[0]?.version_no || 0)+1,versions[0]?.id || null,content.sourceFileName,contentHash,JSON.stringify(content),String(actorId)]);
        const [[inserted]] = await db.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        const transfer = prepared.change.record_transfer ? {
          before:transferPosition(prepared.snapshot,prepared.existing), after:transferPosition(after,updated)
        } : null;
        await db.execute("INSERT INTO mdm_version_log(entity_type,entity_id,operation,operated_by_person_id,metadata_json) VALUES ('publication',?,'directory_change',?,?)",[inserted.id,String(actorId),JSON.stringify({schema_version:SCHEMA_VERSION,entity:prepared.change.entity,entity_id:entityId,operation:prepared.change.operation,reason:prepared.change.reason,...(actorName?{actor_name:actorName}:{}),before:prepared.existing,after:updated,changes:prepared.directory.reviewChanges,publication_ref:ref,...feed,...(transfer ? {personnel_transfer:transfer} : {})})]);
        return {id:String(inserted.id),publication_ref:ref,...receipt,idempotent:false};
      });
    }
  };
}

module.exports = {readDirectorySnapshot,readPersonnelTransfers,lockDirectoryActor,makeDirectoryRepository};
