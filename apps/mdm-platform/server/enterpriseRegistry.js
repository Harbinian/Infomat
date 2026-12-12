const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { withMysqlTransactionDeadline } = require('./boundedMysql');
const { readEnterpriseAccess } = require('./enterpriseIdentity');
const { prepareImport, recordDefinition } = require('./masterDataTemplateImport');

const contracts = {
  objects: { required: ['name', 'meaning'], optional: ['source', 'owner', 'fields', 'usage', 'consumer'] },
  standards: { required: ['title', 'version', 'policy', 'approvedBy', 'approvalEvidence', 'effectiveOn', 'definition'], optional: ['scope'] },
  issues: { required: ['kind', 'description', 'evidence'], optional: ['remediation', 'outcome'] },
  usages: { required: ['consumer', 'purpose'], optional: ['method', 'systemCode', 'externalCode'] }
};
function problem(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}
function validate(kind, body) {
  const { required, optional } = contracts[kind];
  const value = {};
  for (const key of [...required, ...optional]) {
    const input = body?.[key] ?? '';
    if (typeof input !== 'string' || input.length > 16384 || (required.includes(key) && !input.trim())) {
      throw problem(422, 'REGISTRY_INPUT_INVALID', '请核对台账字段及必填项。');
    }
    value[key] = input.trim();
  }
  if (kind === 'standards') {
    const date = new Date(value.effectiveOn + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.effectiveOn) || !Number.isFinite(+date) || date.toISOString().slice(0,10) !== value.effectiveOn) {
      throw problem(422, 'REGISTRY_DATE_INVALID', '请填写有效的标准生效日期。');
    }
  }
  return value;
}
function asRecord(row) {
  const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
  return { ...payload, id: row.record_id, objectId: row.object_id, revision: row.revision };
}
function standardApplicability(standards, today) {
  const replaced = new Set(standards.filter(s => s.effectiveOn <= today).map(s => s.replacesId).filter(Boolean));
  const current = new Map();
  for (const standard of standards) {
    if (standard.effectiveOn > today) { standard.applicability = 'future'; continue; }
    if (replaced.has(standard.id)) { standard.applicability = 'superseded'; continue; }
    const scope = JSON.stringify([standard.objectId,standard.title,standard.scope]);
    const others = current.get(scope) || [];
    others.push(standard);
    current.set(scope,others);
  }
  for (const group of current.values()) {
    for (const standard of group) standard.applicability = group.length === 1 ? 'effective' : 'conflict';
  }
}
async function getRecord(db, id, kind) {
  if (typeof id !== 'string' || id.length !== 36) throw problem(422, 'REGISTRY_ID_INVALID', '请选择关联记录。');
  const [[row]] = await db.execute('SELECT * FROM enterprise_registry WHERE record_id=? AND record_kind=? FOR UPDATE', [id,kind]);
  if (!row) throw problem(404, 'REGISTRY_NOT_FOUND', '未找到对应的台账记录。');
  return asRecord(row);
}
function compareRevision(row, expected) {
  if (row.revision !== expected) throw problem(409, 'REGISTRY_REVISION_CHANGED', '记录已有更新，请重新核对。');
}
async function save(db, session, kind, payload, { id=randomUUID(), objectId=null, revision=1, versionKey=null }={}) {
  const json = JSON.stringify(payload);
  if (revision === 1) {
    try {
      await db.execute('INSERT INTO enterprise_registry (record_id,record_kind,object_id,version_key,revision,payload) VALUES (?,?,?,?,?,?)',
        [id,kind,objectId,versionKey,revision,json]);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw problem(409, 'REGISTRY_ALREADY_RECORDED', '该版本已经登记，请核对现有记录。');
      throw err;
    }
  } else {
    await db.execute('UPDATE enterprise_registry SET revision=?,payload=? WHERE record_id=?', [revision,json,id]);
  }
  await db.execute('INSERT INTO enterprise_registry_history (record_id,revision,actor_kind,actor_account_id,payload) VALUES (?,?,?,?,?)',
    [id,revision,session.identityKind === 'system_admin' ? 'system_admin' : 'person', session.accountId,json]);
  return { id, revision };
}
async function addRecord(db,session,kind,payload,objectId,requestId) {
  if (requestId === undefined) return save(db,session,kind,payload,{objectId});
  if (typeof requestId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId)) {
    throw problem(422,'REGISTRY_REQUEST_INVALID','请重新打开登记表单。');
  }
  const versionKey = createHash('sha256').update(JSON.stringify([kind,session.accountId,requestId])).digest('hex');
  try { return await save(db,session,kind,payload,{objectId,versionKey}); }
  catch (err) {
    if (err.code !== 'REGISTRY_ALREADY_RECORDED') throw err;
    const [[original]] = await db.execute(`SELECT r.record_id,r.object_id,h.payload FROM enterprise_registry r
      JOIN enterprise_registry_history h ON h.record_id=r.record_id AND h.revision=1 WHERE r.version_key=? FOR SHARE`,[versionKey]);
    const initial = typeof original?.payload === 'string' ? JSON.parse(original.payload) : original?.payload;
    if (!original || original.object_id !== objectId || !isDeepStrictEqual(payload,initial)) {
      throw problem(409,'REGISTRY_REQUEST_CHANGED','这次登记已经保存，请刷新并核对记录。');
    }
    return {id:original.record_id,revision:1};
  }
}
function registryRepository(pool) {
  function access(session, capability, action) {
    return withMysqlTransactionDeadline(pool, async db => {
      const who = await readEnterpriseAccess(db,session,{ lock: Boolean(capability) });
      const allowed = capability ? who[capability] : who.canRecordRegistry || who.canRecognizeObjects;
      if (!allowed) throw problem(403, 'REGISTRY_ACCESS_DENIED', '当前账号没有这项台账权限。');
      return action(db,who);
    },10000);
  }
  return {
    list: session => access(session,null,async (db,who) => {
      const result = { objects:[], standards:[], issues:[], usages:[], capabilities:{
        canRecordRegistry:who.canRecordRegistry, canRecognizeObjects:who.canRecognizeObjects } };
      const [rows] = await db.execute('SELECT record_id,record_kind,object_id,revision,payload FROM enterprise_registry ORDER BY created_at DESC,record_id');
      for (const row of rows) result[row.record_kind].push(asRecord(row));
      standardApplicability(result.standards,new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date()));
      return result;
    }),
    add: (session,kind,body) => access(session,'canRecordRegistry',async db => {
      const value = validate(kind,body);
      if (kind === 'objects') return addRecord(db,session,kind,{...value,status:'candidate'},null,body.requestId);
      const object = await getRecord(db,body.objectId,'objects');
      if (kind === 'standards' && object.status !== 'recognized') {
        throw problem(409,'REGISTRY_RECOGNITION_REQUIRED','请先确认纳入企业主数据目录。');
      }
      if (kind !== 'standards') return addRecord(db,session,kind,value,object.id,body.requestId);
      if (body.replacesId) {
        const previous = await getRecord(db,body.replacesId,'standards');
        if (previous.objectId !== object.id || previous.title !== value.title || previous.scope !== value.scope ||
            previous.effectiveOn > value.effectiveOn || previous.version === value.version) {
          throw problem(422,'REGISTRY_STANDARD_REFERENCE_INVALID','请核对原版本的对象、名称、适用范围与日期。');
        }
        value.replacesId = previous.id;
      }
      const versionKey = createHash('sha256').update(JSON.stringify([object.id,value.title,value.version])).digest('hex');
      return save(db,session,kind,value,{objectId:object.id,versionKey});
    }),
    decide: (session,id,body) => access(session,'canRecognizeObjects',async db => {
      const row = await getRecord(db,id,'objects');
      compareRevision(row,body.expectedRevision);
      if (row.status !== 'candidate') throw problem(409,'REGISTRY_ALREADY_DECIDED','该候选对象已有认定结论。');
      if (typeof body.recognized !== 'boolean' || typeof body.basis !== 'string' || !body.basis.trim() || body.basis.length > 16384) {
        throw problem(422,'REGISTRY_DECISION_INVALID','请选择认定结论并填写依据。');
      }
      const {id:recordId,objectId,revision,...value} = row;
      return save(db,session,'objects',{...value,status:body.recognized?'recognized':'declined',decisionBasis:body.basis.trim()},
        {id:recordId,objectId,revision:revision+1});
    }),
    reviseIssue: (session,id,body) => access(session,'canRecordRegistry',async db => {
      const row = await getRecord(db,id,'issues');
      compareRevision(row,body.expectedRevision);
      if (body.objectId !== row.objectId) throw problem(422,'REGISTRY_OBJECT_CHANGED','问题的关联对象与原记录不一致。');
      return save(db,session,'issues', validate('issues',body),{id,objectId:row.objectId,revision:row.revision+1});
    }),
    history: (session,id) => access(session,null,async db => {
      const [rows] = await db.execute('SELECT revision,payload,actor_kind,CAST(actor_account_id AS CHAR) actor_account_id,changed_at FROM enterprise_registry_history WHERE record_id=? ORDER BY revision DESC',[id]);
      if (!rows.length) throw problem(404,'REGISTRY_NOT_FOUND','未找到台账记录。');
      return { history: rows };
    }),
    checkRecorder: session => access(session,'canRecordRegistry',async () => true),
    confirmImport: (session,prepared) => access(session,'canRecordRegistry',async db => {
      try {
        await db.execute('INSERT INTO enterprise_registry_imports (file_digest,object_count) VALUES (?,?)',[prepared.fileDigest,prepared.objects.length]);
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
        const [[previous]] = await db.execute('SELECT object_count FROM enterprise_registry_imports WHERE file_digest=? FOR SHARE',[prepared.fileDigest]);
        return {count:previous.object_count, repeated:true};
      }
      for (const value of prepared.objects) await save(db,session,'objects',{...value,status:'candidate'});
      return {count:prepared.objects.length};
    })
  };
}
async function prepareWorkbook(file,session) {
  let prepared;
  try {
    prepared = await prepareImport(file.buffer,require('./publicationSpreadsheet').spreadsheetOriginalName(file.originalname),[],{
      departmentId:null, personId:String(session.identityKind || 'person') + '/' + session.accountId });
  } catch (err) {
    if (err.code !== 'TEMPLATE_SHEET_MISSING') throw err;
    return require('./enterpriseInventoryWorkbook').readInventoryWorkbook(file,session);
  }
  const {preview,preview_digest:digest} = prepared;
  const fileDigest = preview.source.raw_sha256;
  const objects = preview.objects.map(row => {
    const definition = recordDefinition(row,fileDigest);
    const fieldDefinitions = preview.fields.filter(field => field.object_local_id === row.local_id).map(field => recordDefinition(field,fileDigest));
    return {name:definition.name,meaning:definition.business_meaning,source:definition.storage.current_source || definition.formation.location || '',
      owner:definition.maintenance.department_text || '',usage:definition.usage.scenario || '',consumer:definition.usage.scope || '',
      fields:fieldDefinitions.map(field => field.name).join('、'), definition,fieldDefinitions};
  });
  return {fileDigest,digest,objects,issues:preview.issues,canImport:preview.validation_passed && objects.length>0};
}
module.exports = { registryRepository, prepareWorkbook, problem };
