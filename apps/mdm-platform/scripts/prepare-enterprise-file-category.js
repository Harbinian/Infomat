const fs = require('node:fs/promises');
const mysql = require('mysql2/promise');
const {mysqlConfigFromEnv} = require('../server/mysqlConfig');
const {identityInteger} = require('../server/sessionSubject');
const {fileCategoryKey} = require('../server/enterpriseCategories');
const {json,problem} = require('../server/enterpriseEditions');

function exactText(value,max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw problem(422,'FILE_CONFIG_INVALID','请核对来源依据、标识列和变更依据');
  return value.trim();
}
function configValues(input) {
  const objectId = String(input?.objectId || '').toLowerCase();
  const key = fileCategoryKey(objectId);
  const ids = input.publisherPersonIds;
  if (typeof input.enabled !== 'boolean' || !Array.isArray(ids) || (input.enabled && !ids.length) ||
      ids.some(id => typeof id !== 'string' || !identityInteger(id) || String(identityInteger(id)) !== id)) {
    throw problem(422,'FILE_CONFIG_INVALID','请明确类别状态和确认人员的准确标识');
  }
  const value = {keyHeader:exactText(input.keyHeader,128),sourceBasis:exactText(input.sourceBasis,255),
    publisherPersonIds:[...new Set(ids)].sort(),enabled:input.enabled};
  return {key,objectId,value,changeBasis:exactText(input.changeBasis,255)};
}
async function prepare(db,input,apply) {
  const {key,objectId,value,changeBasis} = configValues(input);
  await db.beginTransaction();
  try {
    const [[object]] = await db.execute(`SELECT payload->>'$.name' AS label FROM enterprise_registry
      WHERE record_id=? AND record_kind='objects' AND payload->>'$.status'='recognized' FOR UPDATE`,[objectId]);
    if (!object || !object.label?.trim() || object.label.length > 255) throw problem(422,'FILE_CONFIG_OBJECT','请选择已认定且可用于发放的企业主数据目录对象');
    for (const id of value.publisherPersonIds) {
      const [[person]] = await db.execute('SELECT person_id FROM person WHERE person_id=CAST(? AS SIGNED) FOR SHARE',[id]);
      if (!person) throw problem(422,'FILE_CONFIG_PERSON','配置中的确认人员不存在');
    }
    const [[current]] = await db.execute(`SELECT key_header AS keyHeader,source_basis AS sourceBasis,
      publisher_person_ids AS publisherPersonIds,enabled FROM enterprise_file_categories WHERE object_id=? FOR UPDATE`,[objectId]);
    const previous = current ? {...current,publisherPersonIds:json(current.publisherPersonIds).map(String).sort(),enabled:Boolean(current.enabled)} : null;
    if (previous && value.keyHeader !== previous.keyHeader) {
      const [[published]] = await db.execute('SELECT id FROM enterprise_editions WHERE category_key=? LIMIT 1',[key]);
      if (published) throw problem(409,'FILE_CONFIG_KEY_IN_USE','此类别已有发布历史，请先明确标识列变更的历史衔接办法');
    }
    const changed = !previous || Object.keys(value).some(k => JSON.stringify(value[k]) !== JSON.stringify(previous[k]));
    if (apply && changed) {
      await db.execute(`INSERT INTO enterprise_file_categories (object_id,key_header,source_basis,publisher_person_ids,enabled)
        VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE key_header=?,source_basis=?,publisher_person_ids=?,enabled=?`,
        [objectId,value.keyHeader,value.sourceBasis,JSON.stringify(value.publisherPersonIds),value.enabled,
          value.keyHeader,value.sourceBasis,JSON.stringify(value.publisherPersonIds),value.enabled]);
      await db.execute(`INSERT INTO enterprise_file_category_history(object_id,before_json,after_json,change_basis,database_actor)
        VALUES (?,?,?,?,CURRENT_USER())`,[objectId,previous && JSON.stringify(previous),JSON.stringify(value),changeBasis]);
    }
    await db.commit();
    return {key,label:object.label,changed,applied:Boolean(apply && changed),enabled:value.enabled};
  } catch (err) {await db.rollback(); throw err;}
}
async function run(env, args) {
  const [mode,file] = args;
  if (!['--inspect','--apply-isolated'].includes(mode) || args.length !== 2) throw Error('USE_INSPECT_OR_APPLY_ISOLATED_WITH_JSON_FILE');
  const config = mysqlConfigFromEnv(env);
  if (!['127.0.0.1','::1'].includes(config.host) || !/^(?:[a-z0-9_]+_test|test_[a-z0-9_]+)$/.test(config.database)) {
    throw Error('EXPLICIT_LOOPBACK_TEST_DATABASE_REQUIRED');
  }
  const input = JSON.parse(await fs.readFile(file,'utf8'));
  const db = await mysql.createConnection(config);
  try {return await prepare(db,input,mode === '--apply-isolated');} finally {await db.end();}
}
if (require.main === module) run(process.env,process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
  console.error(error.code || (/^[A-Z_]+$/.test(error.message) ? error.message : 'FILE_CATEGORY_CONFIGURATION_FAILED'));
  process.exitCode=1;
});
module.exports = {prepare,run};
