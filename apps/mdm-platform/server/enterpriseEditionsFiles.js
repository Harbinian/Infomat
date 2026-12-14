const {problem,digest,json,serialize,publish} = require('./enterpriseEditions');
const {readFileCategories} = require('./enterpriseCategories');
const {parseSpreadsheet,normalizePublication,spreadsheetOriginalName} = require('./publicationSpreadsheet');

async function publisherCategories(db,actor) {
  if (!actor.personId) return [];
  const categories = await readFileCategories(db,{lock:true});
  return categories.filter(category => category.publisherPersonIds.includes(actor.personId));
}
async function fileSetup(db,actor) {
  const categories = await publisherCategories(db,actor);
  return {categories:categories.map(({key,label,keyHeader,sourceBasis}) => ({key,label,keyHeader,basis:sourceBasis}))};
}
async function fileCategory(db,actor,key) {
  const category = (await publisherCategories(db,actor)).find(category => category.key === key);
  if (!category) throw problem(403,'FILE_CATEGORY_DENIED','当前账号未获准办理此类别的文件导入');
  return category;
}
function compareHeaders(earlier, current, oldIndex, newIndex) {
  // Added and removed columns do not reorder the fields present in both versions.
  const shared = current.filter(name => oldIndex.has(name));
  return {
    added: current.filter(name => !oldIndex.has(name)),
    removed: earlier.filter(name => !newIndex.has(name)),
    orderChanged: earlier.filter(name => newIndex.has(name)).some((name, index) => name !== shared[index])
  };
}
function compareFiles(previous,current,keyHeader) {
  const earlier = previous?.headers || [];
  const oldIndex = new Map(earlier.map((h,i) => [h,i]));
  const newIndex = new Map(current.headers.map((h,i) => [h,i]));
  const headerChanges = compareHeaders(earlier, current.headers, oldIndex, newIndex);
  function indexed(content) {
    if (!content) return new Map();
    const index = content.headers.indexOf(keyHeader);
    if (index < 0) throw problem(409,'FILE_KEY_CHANGED','已发布版本的标识列与当前配置不一致，请先核对历史衔接');
    return new Map(content.rows.map(row => [row[index].trim().toLocaleLowerCase('en-US'),row]));
  }
  const old = indexed(previous), next = indexed(current);
  const changes = [];
  const fields = [...new Set([...current.headers,...earlier])];
  for (const key of new Set([...next.keys(),...old.keys()])) {
    const before = old.get(key), after = next.get(key);
    const kind = before ? after ? 'changed' : 'removed' : 'added';
    const differences = [];
    for (const field of fields) {
      const a = before?.[oldIndex.get(field)] ?? null, b = after?.[newIndex.get(field)] ?? null;
      if (a !== b) differences.push({field,before:a,after:b});
    }
    if (differences.length) changes.push({kind,key:after?.[newIndex.get(keyHeader)] ?? before[oldIndex.get(keyHeader)],fields:differences});
  }
  return {changes,headerChanges,unchanged:Boolean(previous) && !changes.length && !headerChanges.added.length && !headerChanges.removed.length && !headerChanges.orderChanged};
}
async function parseFile(file,sheetName,category) {
  if (!file?.buffer?.length) throw problem(422,'FILE_REQUIRED','请选择 Excel 或 UTF-8 CSV 文件');
  const filename = spreadsheetOriginalName(file.originalname).split(/[\\/]/).pop();
  if (typeof sheetName !== 'string' || sheetName.length > 128) throw problem(422,'FILE_SHEET_INVALID','工作表名称无效');
  const parsed = await parseSpreadsheet(file.buffer,filename,sheetName,{discoverSheets:true});
  if (parsed.sheets.length > 1 && !sheetName) return {selectSheet:true,sheets:parsed.sheets};
  const {content} = normalizePublication({...parsed,kind:'master_data',title:category.label,sourceFileName:filename,
    keyHeader:category.keyHeader,mapping:{}});
  return {sheets:parsed.sheets,sheetName:parsed.sheetName,filename,content:{headers:content.headers,rows:content.rows,keyHeader:category.keyHeader}};
}
async function inspectFile(db,category,parsed) {
  const [[latest]] = await db.execute(`SELECT version_no,content_json FROM enterprise_editions
    WHERE category_key=? AND object_key=? ORDER BY version_no DESC LIMIT 1`,[category.key,category.objectId]);
  const previousVersion = latest?.version_no || 0;
  const diff = compareFiles(latest && json(latest.content_json),parsed.content,category.keyHeader);
  const check = digest({category,filename:parsed.filename,sheet:parsed.sheetName,previousVersion,content:parsed.content});
  return {check,previousVersion,headers:parsed.content.headers,sheets:parsed.sheets,sheetName:parsed.sheetName,
    keyHeader:category.keyHeader,rowCount:parsed.content.rows.length,...diff};
}
async function previewFile(db,actor,key,file,body) {
  const category = await fileCategory(db,actor,key);
  const parsed = await parseFile(file,body.sheetName || '',category);
  if (parsed.selectSheet) return parsed;
  return inspectFile(db,category,parsed);
}
async function confirmFile(db,actor,key,file,body) {
  const category = await fileCategory(db,actor,key);
  if (body.confirmed !== 'true' || !/^[a-f0-9]{64}$/.test(body.check || '') || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(body.requestId || '')) {
    throw problem(422,'FILE_CONFIRM_REQUIRED','请先核对文件差异，再确认保存');
  }
  const parsed = await parseFile(file,body.sheetName || '',category);
  if (parsed.selectSheet) throw problem(422,'FILE_SHEET_REQUIRED','请选择已核对的工作表');
  const requestHash = digest({key,check:body.check,filename:parsed.filename,sheet:parsed.sheetName,content:parsed.content});
  await serialize(db,'files');
  const [[prior]] = await db.execute(`SELECT r.request_hash,CAST(r.actor_person_id AS CHAR) AS personId,
    CAST(r.actor_account_id AS CHAR) AS accountId,e.id AS editionId,e.version_no AS version
    FROM enterprise_file_requests r JOIN enterprise_editions e ON e.id=r.edition_id WHERE r.request_id=?`,[body.requestId]);
  if (prior) {
    if (prior.request_hash !== requestHash || prior.personId !== actor.personId || prior.accountId !== actor.accountId) {
      throw problem(409,'FILE_REQUEST_REUSED','此确认编号已用于其他文件或操作');
    }
    return {editionId:prior.editionId,version:prior.version};
  }
  const {check,previousVersion,unchanged} = await inspectFile(db,category,parsed);
  if (check !== body.check) throw problem(409,'FILE_PREVIEW_CHANGED','文件、版本或发放依据已变化，请重新核对');
  if (unchanged) throw problem(409,'FILE_UNCHANGED','此文件与已发布版本的业务内容相同');
  const version = previousVersion + 1;
  const editionId = await publish(db,{category:key,objectKey:category.objectId,version,title:category.label,
    content:parsed.content,sourceRef:parsed.filename,actor,reason:JSON.stringify({basis:category.sourceBasis,keyHeader:category.keyHeader,sheetName:parsed.sheetName})});
  await db.execute(`INSERT INTO enterprise_file_requests (request_id,request_hash,actor_person_id,actor_account_id,edition_id)
    VALUES (?,?,?,?,?)`,[body.requestId,requestHash,actor.personId,actor.accountId,editionId]);
  return {editionId,version};
}
module.exports = {fileSetup,fileCategory,previewFile,confirmFile,compareFiles};
