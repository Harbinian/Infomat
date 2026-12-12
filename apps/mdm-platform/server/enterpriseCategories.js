const { identityInteger } = require('./sessionSubject');

const builtInCategories = Object.freeze([
  { key: 'employees', label: '员工名录' },
  { key: 'inventory', label: '存货档案' }
]);
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;

// The key follows the permanent directory record, not its name or file settings.
function fileCategoryKey(objectId) {
  const value = String(objectId).toLowerCase();
  if (!uuid.test(value)) throw new TypeError('无效的主数据对象标识');
  return 'file_' + value;
}

function fileCategory(row) {
  const ids = typeof row.publisherPersonIds === 'string' ? JSON.parse(row.publisherPersonIds) : row.publisherPersonIds;
  if (!uuid.test(String(row.objectId).toLowerCase()) || !row.label?.trim() || !row.keyHeader?.trim() ||
      !row.sourceBasis?.trim() || !Array.isArray(ids) || ids.length === 0) return null;
  const people = ids.map(identityInteger);
  if (people.some(id => id === null)) return null;
  return {
    key: fileCategoryKey(row.objectId), label: row.label.trim(), objectId: row.objectId.toLowerCase(),
    keyHeader: row.keyHeader.trim(), sourceBasis: row.sourceBasis.trim(),
    publisherPersonIds: [...new Set(people.map(String))]
  };
}

async function readFileCategories(db, { lock = false, objectIds } = {}) {
  if (objectIds && objectIds.length === 0) return [];
  const objects = objectIds ? ' AND r.record_id IN (' + objectIds.map(() => '?').join(',') + ')' : '';
  const [rows] = await db.execute(`SELECT r.record_id AS objectId, r.payload->>'$.name' AS label,
    f.key_header AS keyHeader, f.source_basis AS sourceBasis, f.publisher_person_ids AS publisherPersonIds
    FROM enterprise_file_categories f JOIN enterprise_registry r ON r.record_id=f.object_id
    WHERE f.enabled=1 AND JSON_TYPE(f.publisher_person_ids)='ARRAY' AND r.record_kind='objects'
      AND JSON_TYPE(r.payload->'$.name')='STRING' AND r.payload->>'$.status'='recognized'` +
    objects + ' ORDER BY r.record_id' + (lock ? ' FOR SHARE' : ''), objectIds || []);
  return rows.map(fileCategory).filter(Boolean);
}

async function availableCategories(db, options) {
  const files = await readFileCategories(db, options);
  return [...builtInCategories, ...files.map(({ key, label }) => ({ key, label }))];
}

async function grantedCategories(db, granted, options) {
  const current = builtInCategories.filter(category => granted.has(category.key));
  const objectIds = [...granted].filter(key => key.startsWith('file_') && uuid.test(key.slice(5))).map(key => key.slice(5));
  if (!objectIds.length) return current;
  const files = await readFileCategories(db, { ...options, objectIds });
  current.push(...files.map(({ key, label }) => ({ key, label })));
  const activeIds = new Set(files.map(file => file.objectId));
  const historicalIds = objectIds.filter(id => !activeIds.has(id));
  if (!historicalIds.length) return current;
  // Turning off a file source stops new editions. Only the supervisor can
  // revoke access to editions already published for this exact object.
  const [rows] = await db.execute(`SELECT r.record_id, r.payload->>'$.name' AS label
    FROM enterprise_registry r WHERE r.record_id IN (${historicalIds.map(() => '?').join(',')})
      AND r.record_kind='objects' AND r.payload->>'$.status'='recognized'
      AND EXISTS (SELECT 1 FROM enterprise_editions e
        WHERE e.category_key=CONCAT('file_',LOWER(r.record_id)) AND e.object_key=r.record_id)
    ORDER BY r.record_id` + (options?.lock ? ' FOR SHARE' : ''), historicalIds);
  return [...current, ...rows.map(row => ({ key:fileCategoryKey(row.record_id), label:row.label, activeSource:false }))];
}

async function managedCategories(db, available) {
  const result = new Map(available.map(category => [category.key, { ...category, grantable: true }]));
  const [historical] = await db.execute(`SELECT DISTINCT g.category_key, r.payload->>'$.name' AS label
    FROM enterprise_category_grants g LEFT JOIN enterprise_registry r ON r.record_kind='objects'
      AND g.category_key=CONCAT('file_',LOWER(r.record_id))`);
  for (const { category_key: key, label } of historical) {
    if (!result.has(key)) result.set(key, { key, label: label ? label + '（已停用）' : '历史类别（名称未记录）', grantable: false });
  }
  return [...result.values()];
}

module.exports = { fileCategoryKey, readFileCategories, availableCategories, grantedCategories, managedCategories, builtInCategories };
