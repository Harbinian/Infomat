const { problem, digest, json, serialize, publish } = require('./enterpriseEditions');

const columns = {name:'存货名称',categoryName:'存货分类',specification:'规格型号',unit:'计量单位',status:'档案状态'};
const statusLabels = {active:'启用',stopped:'停用'};
const rulesSql = `SELECT rule_ref AS ruleRef, category_name AS categoryName, basis, baseline_basis AS baselineBasis,
  DATE_FORMAT(effective_from,'%Y-%m-%d %H:%i:%s') AS effectiveFrom,DATE_FORMAT(effective_until,'%Y-%m-%d %H:%i:%s') AS effectiveUntil,
  identity_fields AS identityFields,CAST(first_serial AS CHAR) AS firstSerial,
  code_prefix AS prefix,code_suffix AS suffix,serial_width AS width,CAST(next_serial AS CHAR) AS nextSerial,
  CAST(last_serial AS CHAR) AS lastSerial FROM enterprise_inventory_rules`;
const effective = 'effective_from <= CURRENT_TIMESTAMP AND (effective_until IS NULL OR effective_until > CURRENT_TIMESTAMP)';
const stockSql = `SELECT code,name,category_name AS categoryName,specification,unit,identity_values AS identityValues,
  aliases_json AS aliases,replaces_code AS replacesCode,status,version_no AS version,rule_ref AS ruleRef FROM enterprise_inventory`;
const missingRule = () => problem(409,'INVENTORY_RULE_PENDING','此存货分类尚无唯一且可用的生效编码规则，请核对规则及依据');
const denied = () => problem(403,'INVENTORY_ACCESS_DENIED','当前账号无权办理此项存货操作');
function stringField(value, label, max, optional=false, preserve=false) {
  if (optional && (value == null || value === '')) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim()) || /[\u0000-\u001f]/.test(value)) {
    throw problem(422,'INVENTORY_INPUT_INVALID',label + '的内容无效');
  }
  return preserve ? value : value.trim();
}
function canMap(actor, env) {
  const ids = String(env.ENTERPRISE_ERP_MAPPING_PERSON_IDS || '').split(',').map(id => id.trim());
  return Boolean(actor.personId && ids.includes(actor.personId));
}
function canMaintainRules(actor, env) {
  return Boolean(actor.personId && String(env.ENTERPRISE_INVENTORY_RULE_PERSON_IDS || '').split(',').map(id => id.trim()).includes(actor.personId));
}
function validateRule(row) {
  if (!row?.basis?.trim()) throw missingRule();
  const identityFields = json(row.identityFields);
  if (!Array.isArray(identityFields) || new Set(identityFields).size !== identityFields.length ||
      identityFields.some(key => typeof key !== 'string' || !key.trim() || key.length > 128 ||
        [...Object.values(columns),'存货编码','别名','原档代码','__proto__','constructor','prototype'].includes(key)) ||
      !Number.isInteger(row.width) || row.width < 1 || row.width > 30 ||
      row.prefix.length + row.width + row.suffix.length > 128 || /[\/\\\u0000-\u001f]/.test(row.prefix+row.suffix) ||
      !/^\d+$/.test(row.lastSerial) || row.lastSerial.length > row.width || !row.baselineBasis?.trim()) throw missingRule();
  return {...row,identityFields};
}
async function stockSetup(db, actor, env) {
  const canRegisterMapping = canMap(actor,env);
  const ruleDuty = canMaintainRules(actor,env);
  if (!actor.canConfirmInventory) return {rules:[],canRegisterMapping,canMaintainRules:ruleDuty};
  const [rows] = await db.query(rulesSql + ' WHERE ' + effective + ' ORDER BY category_name,rule_ref');
  const rules = [];
  for (const row of rows) {
    if (rows.filter(other => other.categoryName === row.categoryName).length !== 1) continue;
    try {
      const {ruleRef,categoryName,basis,identityFields} = validateRule(row);
      rules.push({ruleRef,categoryName,basis,identityFields});
    } catch (err) { if (err.code !== 'INVENTORY_RULE_PENDING') throw err; }
  }
  return {rules,canRegisterMapping,canMaintainRules:ruleDuty};
}
function stock(row) {return row && {...row,identityValues:json(row.identityValues),aliases:json(row.aliases)};}
async function searchStocks(db, actor, env, query) {
  if (!actor.canConfirmInventory && !canMap(actor,env)) throw denied();
  const q = stringField(query,'查询内容',255,true);
  const [rows] = await db.execute(stockSql + ` WHERE ?='' OR LOCATE(?,code)>0 OR LOCATE(?,name)>0
    OR LOCATE(?,specification)>0 OR LOCATE(?,category_name)>0 OR LOCATE(?,CAST(aliases_json AS CHAR))>0
    ORDER BY code LIMIT 200`,Array(6).fill(q));
  return {rows:rows.map(stock)};
}
async function findStock(db, code) {
  const [[row]] = await db.execute(stockSql + ' WHERE code=?',[code]);
  if (!row) throw problem(404,'INVENTORY_NOT_FOUND','未找到该存货档案');
  return stock(row);
}
function stockInput(input) {
  const code = stringField(input?.code,'存货编码',128,true);
  if (code && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) {
    throw problem(422,'INVENTORY_VERSION_REQUIRED','更正时需要提供原档案版本');
  }
  const attrs = input.identityValues ?? {};
  if (typeof attrs !== 'object' || Array.isArray(attrs) || Object.keys(attrs).length > 128) {
    throw problem(422,'INVENTORY_INPUT_INVALID','请核对识别属性');
  }
  const identityValues = Object.fromEntries(Object.keys(attrs).sort().map(key =>
    [stringField(key,'属性名称',128),stringField(attrs[key],key,255,false,true)]));
  const status = input.status ?? null;
  if (status !== null && !Object.hasOwn(statusLabels,status)) throw problem(422,'INVENTORY_INPUT_INVALID','存货状态无效');
  const aliases = input.aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 128) throw problem(422,'INVENTORY_INPUT_INVALID','请核对存货别名');
  return {code, name:stringField(input.name,'存货名称',255),categoryName:stringField(input.categoryName,'存货分类',128),
    specification:input.specification == null ? null : stringField(input.specification,'规格型号',255,true,true), unit:stringField(input.unit,'计量单位',64),
    aliases:input.aliases == null ? null : [...new Set(aliases.map(alias => stringField(alias,'别名',255)))].sort(),
    replacesCode:input.replacesCode == null ? null : stringField(input.replacesCode,'原档代码',128,true),
    identityValues, status, reason:stringField(input.reason,'建档或更正依据',1000),expectedVersion:code ? input.expectedVersion : null};
}
function flatten(item) {
  const values = Object.entries(columns).map(([key,label]) => [label,key === 'status' ? statusLabels[item.status] : item[key]]);
  return {...Object.fromEntries(values),'别名':item.aliases.join('；'),'原档代码':item.replacesCode || '',...item.identityValues};
}
function stockChanges(before, after) {
  const previous = before ? flatten(before) : {};
  const current = flatten(after);
  return Array.from(new Set([...Object.keys(previous),...Object.keys(current)]))
    .filter(k => previous[k] !== current[k]).map(field => ({field,before:previous[field] ?? '',after:current[field] ?? ''}));
}
function normalized(value) {return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();}
function matchCandidate(item, candidate) {
  const same = field => normalized(item[field]) === normalized(candidate[field]);
  const entries = Object.entries(item.identityValues);
  const attributes = entries.length > 0 && entries.every(([key,val]) => normalized(val) === normalized(candidate.identityValues[key]));
  const sameSpec = Boolean(item.specification) && same('specification');
  // Folded values can locate a candidate. A definite match uses the original identifiers.
  const exactAttributes = entries.length > 0 && entries.every(([key,val]) => candidate.identityValues[key] === val);
  const exact = item.categoryName === candidate.categoryName && item.unit === candidate.unit &&
    item.specification === candidate.specification && Object.keys(candidate.identityValues).length === entries.length &&
    (exactAttributes || (!entries.length && item.specification && item.name === candidate.name));
  const names = new Set([item.name,...(item.aliases || [])].map(normalized));
  const matchedName = [candidate.name,...(candidate.aliases || [])].some(name => names.has(normalized(name)));
  return exact ? 'exact' : (matchedName || attributes || sameSpec ? 'similar' : '');
}
async function inspectStock(db, data) {
  const previous = data.code ? await findStock(db,data.code) : null;
  data.status ??= previous?.status || 'active';
  data.aliases ??= previous?.aliases || [];
  data.specification ??= previous?.specification || '';
  data.replacesCode ??= previous?.replacesCode || '';
  if (previous && (previous.replacesCode || '') !== data.replacesCode) throw problem(409,'INVENTORY_ORIGINAL_IMMUTABLE','原档关联需要保留');
  if (!previous && data.replacesCode) await findStock(db,data.replacesCode);
  if (previous && previous.version !== data.expectedVersion) throw problem(409,'INVENTORY_STALE','档案已有新版，请重新查看后更正');
  const [rules] = await db.execute(rulesSql + ' WHERE category_name=? AND ' + effective,[data.categoryName]);
  // An existing code stays valid on correction even when its issue rule has expired.
  if (!rules.length && previous?.categoryName === data.categoryName) {
    const [original] = await db.execute(rulesSql + ' WHERE rule_ref=?',[previous.ruleRef]);
    rules.push(...original);
  }
  if (rules.length !== 1) throw missingRule();
  const rule = validateRule(rules[0]);
  if (Object.keys(data.identityValues).length !== rule.identityFields.length ||
      rule.identityFields.some(key => !Object.hasOwn(data.identityValues,key))) {
    throw problem(422,'INVENTORY_IDENTITY_FIELDS','请按此分类的规则填写全部识别属性');
  }
  const [records] = await db.execute(stockSql + ' ORDER BY (category_name=?) DESC, code',[data.categoryName]);
  const candidates = [];
  for (const row of records) {
    const candidate = stock(row);
    if (candidate.code === data.code) continue;
    const match = matchCandidate(data,candidate);
    if (match) candidates.push({...candidate,match});
  }
  const changes = stockChanges(previous,data);
  const {nextSerial,...ruleDefinition} = rule;
  const check = digest({data, previousVersion:previous?.version || 0, ruleDefinition, candidates:candidates.map(c => [c.code,c.version,c.match])});
  return {check,rule,previous,candidates,changes};
}
async function preview(db, actor, input) {
  if (!actor.canConfirmInventory) throw denied();
  const {check,rule,candidates,changes} = await inspectStock(db, stockInput(input));
  return {check,ruleRef:rule.ruleRef,candidates,changes};
}
async function issueCode(db, rule) {
  if (BigInt(rule.nextSerial) > BigInt(rule.lastSerial)) throw problem(409,'INVENTORY_RULE_EXHAUSTED','此规则可发放的流水号已用完');
  const code = rule.prefix + rule.nextSerial.padStart(rule.width,'0') + rule.suffix;
  const [[existing]] = await db.execute('SELECT code FROM enterprise_inventory WHERE code=?',[code]);
  if (existing) throw problem(409,'INVENTORY_CODE_OCCUPIED','规则将生成已使用的编码，请核对规则范围与现有编码');
  await db.execute('UPDATE enterprise_inventory_rules SET next_serial=next_serial+1 WHERE rule_ref=?',[rule.ruleRef]);
  return code;
}
async function confirm(db, actor, input) {
  if (!actor.canConfirmInventory || !actor.personId) throw denied();
  if (input?.confirmed !== true || !/^[a-f0-9]{64}$/.test(input.check || '') ||
      typeof input.requestId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(input.requestId)) {
    throw problem(422,'INVENTORY_CONFIRM_REQUIRED','请先核对预检结果并确认保存');
  }
  const data = stockInput(input);
  const distinctReason = stringField(input.distinctReason,'相似档案区分依据',1000,true);
  const requestHash = digest({data,distinctReason,check:input.check});
  await serialize(db,'inventory');
  const [[receipt]] = await db.execute(`SELECT r.request_hash, CAST(r.actor_person_id AS CHAR) AS personId,
    CAST(r.actor_account_id AS CHAR) AS accountId,e.id AS editionId,e.version_no AS version,e.object_key AS code
    FROM enterprise_inventory_requests r JOIN enterprise_editions e ON e.id=r.edition_id WHERE r.request_id=?`,[input.requestId]);
  if (receipt) {
    if (receipt.personId !== actor.personId || receipt.accountId !== actor.accountId || receipt.request_hash !== requestHash) {
      throw problem(409,'INVENTORY_REQUEST_REUSED','此请求编号已用于另一项确认');
    }
    return {code:receipt.code, version:receipt.version, editionId:receipt.editionId};
  }
  const {rule,previous,candidates,changes,check} = await inspectStock(db,data);
  if (check !== input.check) throw problem(409,'INVENTORY_PREVIEW_CHANGED','规则或查重结果已变化，请重新预检');
  if (candidates.some(candidate => candidate.match === 'exact')) throw problem(409,'INVENTORY_DUPLICATE','已有相同识别信息的档案，请核对现有存货');
  if (candidates.length && !distinctReason) throw problem(422,'INVENTORY_DISTINCTION_REQUIRED','请填写与相似存货的区分依据');
  if (previous && !changes.length) throw problem(409,'INVENTORY_UNCHANGED','确认的业务字段没有变化');
  const code = previous?.code || await issueCode(db,rule);
  const version = (previous?.version || 0) + 1;
  const fields = [data.name,data.categoryName,data.specification,data.unit,JSON.stringify(data.identityValues),
    JSON.stringify(data.aliases),data.replacesCode || null,data.status,version,rule.ruleRef,code];
  if (previous) await db.execute(`UPDATE enterprise_inventory SET name=?,category_name=?,specification=?,unit=?,identity_values=?,
    aliases_json=?,replaces_code=?,status=?,version_no=?,rule_ref=? WHERE code=?`,fields);
  else await db.execute(`INSERT INTO enterprise_inventory (name,category_name,specification,unit,identity_values,aliases_json,replaces_code,status,version_no,rule_ref,code)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,fields);
  const values = {'存货编码':code,...flatten(data)};
  const editionId = await publish(db,{category:'inventory',objectKey:code,title:data.name,version,
    content:{headers:Object.keys(values),rows:[Object.values(values)]},sourceRef:rule.ruleRef,actor,
    reason:JSON.stringify({reason:data.reason,distinctReason,candidates:candidates.map(c => [c.code,c.version])})});
  await db.execute(`INSERT INTO enterprise_inventory_requests
    (request_id,request_hash,actor_person_id,actor_account_id,edition_id) VALUES (?,?,?,?,?)`,
    [input.requestId,requestHash,actor.personId,actor.accountId,editionId]);
  return {code,version,editionId};
}
async function mappings(db, actor, env, code) {
  if (!actor.canConfirmInventory && !canMap(actor,env)) throw denied();
  await findStock(db,code);
  const [rows] = await db.execute(`SELECT account_set AS accountSet,erp_code AS erpCode,basis FROM enterprise_inventory_erp
    WHERE inventory_code=? ORDER BY account_set`,[code]);
  return {rows};
}
async function mappings333(db, actor, env, code) {
  if (!actor.canConfirmInventory && !canMap(actor,env)) throw denied();
  const key = stringField(code,'存货编码',128);
  const [[item]] = await db.execute('SELECT code FROM enterprise_inventory WHERE code=?',[key]);
  if (key !== code || item?.code !== code) {
    throw problem(404,'INVENTORY_NOT_FOUND','未找到该存货档案');
  }
  // Compare exact bytes even on collations that ignore trailing spaces.
  const [rows] = await db.execute(`SELECT m.inventory_code AS code,m.account_set AS accountSet,m.erp_code AS erpCode,m.basis,
    (SELECT COUNT(*) FROM enterprise_inventory_erp x
      WHERE x.account_set=CAST(m.account_set AS BINARY) AND x.erp_code=m.erp_code) AS reverseCount
    FROM enterprise_inventory_erp m
    WHERE m.inventory_code=CAST(? AS BINARY) AND m.account_set=CAST(? AS BINARY)`,[code,'333']);
  if (Array.isArray(rows) && rows.length === 0) return {code,rows:[]};
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  const {accountSet,erpCode,basis,reverseCount} = row ?? {};
  const exact = (value,max) => typeof value === 'string' && value.length > 0 && value.length <= max &&
    value === value.trim() && !/[\u0000-\u001f]/.test(value);
  if (row?.code !== code || accountSet !== '333' || ![1,'1'].includes(reverseCount) ||
      !exact(erpCode,128) || !exact(basis,255)) {
    throw problem(409,'ERP_MAPPING_CONFLICT','请核对 333 账套的存货对应关系及登记依据');
  }
  return {code,rows:[{accountSet,erpCode,basis}]};
}
async function registerMapping(db, actor, env, code, input) {
  if (!canMap(actor,env)) throw denied();
  const accountSet = stringField(input?.accountSet,'账套',128);
  const erpCode = stringField(input.erpCode,'用友存货编码',128);
  const basis = stringField(input.basis,'登记依据',255);
  await serialize(db,'inventory');
  await findStock(db,code);
  const [existing] = await db.execute(`SELECT inventory_code,erp_code,basis FROM enterprise_inventory_erp
    WHERE account_set=? AND (inventory_code=? OR erp_code=?)`,[accountSet,code,erpCode]);
  if (existing.length) {
    if (existing.length !== 1 || existing[0].inventory_code !== code || existing[0].erp_code !== erpCode || existing[0].basis !== basis) {
      throw problem(409,'ERP_MAPPING_CONFLICT','此账套已登记该存货或用友编码，请核对原记录');
    }
  } else {
    await db.execute(`INSERT INTO enterprise_inventory_erp(account_set,inventory_code,erp_code,basis,actor_person_id,actor_account_id)
      VALUES (?,?,?,?,?,?)`,[accountSet,code,erpCode,basis,actor.personId,actor.accountId]);
  }
  return {accountSet,erpCode,basis};
}
function publicRule(row) {
  const {nextSerial,...rule} = row;
  return {...rule,identityFields:json(rule.identityFields)};
}
async function listRules(db,actor,env) {
  if (!canMaintainRules(actor,env)) throw denied();
  const [rows] = await db.query(rulesSql + ' ORDER BY category_name,effective_from DESC');
  return {rows:rows.map(publicRule)};
}
function ruleTime(value) {
  if (typeof value === 'string') {
    const normalized = value.replace('T',' ').replace(/^(\d{4}-\d\d-\d\d \d\d:\d\d)$/,'$1:00');
    if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(normalized)) {
      const date = new Date(normalized.replace(' ','T') + 'Z');
      if (Number.isFinite(date.getTime()) && date.toISOString().slice(0,19).replace('T',' ') === normalized) return normalized;
    }
  }
  throw problem(422,'INVENTORY_RULE_DATE','请填写有效的规则生效和截止时间');
}
async function recordRule(db,actor,env,input) {
  if (!canMaintainRules(actor,env)) throw denied();
  if (input.confirmed !== true) throw problem(422,'RULE_CONFIRM_REQUIRED','请确认所登记的规则版本和生效依据');
  const rule = {
    ruleRef:stringField(input.ruleRef,'规则版本',128),categoryName:stringField(input.categoryName,'存货分类',128),
    basis:stringField(input.basis,'规则生效依据',255),baselineBasis:stringField(input.baselineBasis,'已有编码衔接依据',255),
    effectiveFrom:ruleTime(input.effectiveFrom),effectiveUntil:input.effectiveUntil ? ruleTime(input.effectiveUntil) : null,
    prefix:stringField(input.prefix,'编码前段',96,true),suffix:stringField(input.suffix,'编码后段',32,true),
    firstSerial:input.firstSerial,lastSerial:input.lastSerial,width:input.width,identityFields:input.identityFields
  };
  if (!Array.isArray(rule.identityFields) || typeof rule.firstSerial !== 'string' || typeof rule.lastSerial !== 'string' ||
      !/^(0|[1-9]\d{0,29})$/.test(rule.firstSerial) || !/^(0|[1-9]\d{0,29})$/.test(rule.lastSerial) ||
      BigInt(rule.firstSerial) > BigInt(rule.lastSerial) || (rule.effectiveUntil && rule.effectiveUntil <= rule.effectiveFrom)) {
    throw problem(422,'INVENTORY_RULE_RANGE','请核对起止流水和规则有效期');
  }
  validateRule(rule);
  await serialize(db,'inventory');
  const [[existing]] = await db.execute(rulesSql + ' WHERE rule_ref=?',[rule.ruleRef]);
  if (existing) {
    const recorded = publicRule(existing);
    if (Object.keys(rule).every(key => JSON.stringify(rule[key]) === JSON.stringify(recorded[key]))) return recorded;
    throw problem(409,'INVENTORY_RULE_IMMUTABLE','此规则版本已登记，更正细则请登记新版本');
  }
  const [overlaps] = await db.execute(`SELECT rule_ref AS ruleRef,DATE_FORMAT(effective_from,'%Y-%m-%d %H:%i:%s') AS effectiveFrom,
    effective_from < CURRENT_TIMESTAMP AS started, ? >= CURRENT_TIMESTAMP AS prospective FROM enterprise_inventory_rules
    WHERE category_name=? AND (? IS NULL OR effective_from < ?) AND (effective_until IS NULL OR effective_until > ?)`,
    [rule.effectiveFrom,rule.categoryName,rule.effectiveUntil,rule.effectiveUntil,rule.effectiveFrom]);
  if (overlaps.length) {
    const prior = overlaps[0];
    if (overlaps.length !== 1 || input.supersedesRuleRef !== prior.ruleRef || rule.effectiveFrom <= prior.effectiveFrom ||
        (prior.started && !prior.prospective)) {
      throw problem(409,'INVENTORY_RULE_OVERLAP','同一分类的生效时段重叠，请核对时间和被替代的规则版本');
    }
    await db.execute('UPDATE enterprise_inventory_rules SET effective_until=? WHERE rule_ref=?',[rule.effectiveFrom,prior.ruleRef]);
  }
  await db.execute(`INSERT INTO enterprise_inventory_rules (rule_ref,category_name,basis,baseline_basis,effective_from,effective_until,
    code_prefix,code_suffix,serial_width,first_serial,next_serial,last_serial,identity_fields,actor_account_id,actor_person_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[rule.ruleRef,rule.categoryName,rule.basis,rule.baselineBasis,rule.effectiveFrom,rule.effectiveUntil,
    rule.prefix,rule.suffix,rule.width,rule.firstSerial,rule.firstSerial,rule.lastSerial,JSON.stringify(rule.identityFields),actor.accountId,actor.personId]);
  return rule;
}
module.exports = {stockSetup,searchStocks,preview,confirm,mappings,mappings333,registerMapping,matchCandidate,listRules,recordRule};
