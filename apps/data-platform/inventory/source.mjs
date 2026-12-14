import { randomUUID } from 'node:crypto';

const editionKeys = [
  'id',
  'category',
  'objectKey',
  'title',
  'version',
  'publishedAt',
  'rowCount',
  'previousEditionId',
  'headers',
  'rows',
];
const fixed = ['存货编码', '存货名称', '存货分类', '规格型号', '计量单位', '档案状态', '别名', '原档代码'];
const statuses = new Map([
  ['启用', 'enabled'],
  ['停用', 'disabled'],
]);
const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const clean = (value, max) =>
  typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value);
const text = (value, max) => clean(value, max) && value.length > 0 && value.trim() === value;
const shape = (obj, keys) =>
  obj &&
  typeof obj === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(obj)) &&
  Object.keys(obj).length === keys.length &&
  keys.every((key) => Object.hasOwn(obj, key));

export function exampleEdition({
  code = '0001',
  version = 1,
  id = randomUUID(),
  previousEditionId = null,
  publishedAt = new Date().toISOString(),
  name = '合成存货',
  category = '原料',
  unit = '件',
  specification = '合成规格',
  status = '启用',
} = {}) {
  return {
    id,
    category: 'inventory',
    objectKey: code,
    title: name,
    version,
    publishedAt,
    rowCount: 1,
    previousEditionId,
    headers: [...fixed],
    rows: [[code, name, category, specification, unit, status, '', '']],
  };
}

function requireSource(ok, reason) {
  if (!ok) throw Object.assign(new Error('存货来源校验未通过。'), { code: 'INVENTORY_' + reason });
}

// The input is the JSON download, not the edition list or the stock maintenance object.
export function normalizeEdition(edition, units) {
  requireSource(shape(edition, editionKeys) && edition.category === 'inventory', 'EDITION');
  const { id, previousEditionId, publishedAt, version, headers, rows } = edition;
  requireSource(uuid(id) && Number.isInteger(version) && version >= 1 && version <= 4294967295, 'VERSION');
  requireSource(
    version === 1 ? previousEditionId === null : uuid(previousEditionId) && previousEditionId !== id,
    'PREVIOUS'
  );
  requireSource(
    typeof publishedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(publishedAt) &&
      !publishedAt.startsWith('0000') &&
      Number.isFinite(Date.parse(publishedAt)) &&
      new Date(publishedAt).toISOString() === publishedAt,
    'TIME'
  );
  requireSource(
    Array.isArray(headers) &&
      headers.length >= fixed.length &&
      headers.length <= fixed.length + 128 &&
      new Set(headers).size === headers.length &&
      fixed.every((key) => headers.includes(key)),
    'HEADERS'
  );
  requireSource(
    edition.rowCount === 1 &&
      Array.isArray(rows) &&
      rows.length === 1 &&
      Array.isArray(rows[0]) &&
      rows[0].length === headers.length,
    'ROWS'
  );

  // Numeric identity names may precede the stock code in Object.keys(). Never bind by position alone.
  const values = new Map();
  for (const [i, key] of headers.entries()) {
    const value = rows[0][i];
    requireSource(text(key, 128) && !['__proto__', 'constructor', 'prototype'].includes(key), 'HEADERS');
    if (fixed.includes(key)) values.set(key, value);
    else requireSource(clean(value, 255) && value.trim(), 'ATTRIBUTE');
  }
  const code = values.get('存货编码'),
    name = values.get('存货名称'),
    category = values.get('存货分类');
  const specification = values.get('规格型号'),
    unit = values.get('计量单位');
  const status = statuses.get(values.get('档案状态'));
  requireSource(
    text(code, 128) && code === edition.objectKey && text(name, 255) && name === edition.title,
    'IDENTITY'
  );
  requireSource(
    text(category, 128) &&
      clean(specification, 255) &&
      clean(values.get('别名'), 32767) &&
      clean(values.get('原档代码'), 128),
    'FIELD'
  );
  requireSource(
    text(unit, 64) && Array.isArray(units) && units.every((u) => text(u, 64)) && units.includes(unit),
    'UNIT'
  );
  requireSource(status !== undefined, 'STATUS');
  return {
    id,
    previousEditionId,
    publishedAt,
    item: {
      code,
      name,
      category,
      specification: specification.trim() ? specification : null,
      unit,
      status,
      version,
    },
  };
}

const systems = new Set(['erp', 'production', 'customer']);
const key = (...parts) => JSON.stringify(parts);

// This is a trusted maintenance object. Expose only the restricted resolver to a consumer.
export function buildCrosswalk(items, links) {
  requireSource(Array.isArray(items) && Array.isArray(links), 'MAPPING');
  const categories = new Map(),
    matches = new Map(),
    erpCodes = new Set();
  for (const item of items) {
    requireSource(text(item?.code, 128) && text(item.category, 128) && !categories.has(item.code), 'CATALOG');
    categories.set(item.code, item.category);
  }
  const records = [];
  for (const link of links) {
    requireSource(shape(link, ['system', 'scope', 'externalCode', 'code', 'basis']), 'MAPPING');
    const { system, scope, externalCode, code, basis } = link;
    requireSource(
      systems.has(system) &&
        text(scope, 128) &&
        text(externalCode, 128) &&
        text(basis, 255) &&
        categories.has(code),
      'MAPPING'
    );
    const identity = key(system, scope, externalCode);
    requireSource(!matches.has(identity), 'MAPPING_CONFLICT');
    if (system === 'erp') {
      const reverse = key(scope, code);
      requireSource(!erpCodes.has(reverse), 'MAPPING_CONFLICT');
      erpCodes.add(reverse);
    }
    matches.set(identity, code);
    records.push(Object.freeze({ system, scope, externalCode, code, basis }));
  }
  function resolve(system, scope, externalCode) {
    if (!systems.has(system) || !text(scope, 128) || !text(externalCode, 128)) return null;
    return matches.get(key(system, scope, externalCode)) ?? null;
  }
  function forAccess(grants) {
    requireSource(Array.isArray(grants), 'GRANT');
    const allowed = new Set();
    for (const grant of grants) {
      requireSource(
        shape(grant, ['system', 'scope', 'categories']) &&
          systems.has(grant.system) &&
          text(grant.scope, 128) &&
          Array.isArray(grant.categories),
        'GRANT'
      );
      for (const category of grant.categories) {
        requireSource(text(category, 128), 'GRANT');
        allowed.add(key(grant.system, grant.scope, category));
      }
    }
    return Object.freeze({
      resolve(system, scope, externalCode) {
        const code = resolve(system, scope, externalCode);
        return code && allowed.has(key(system, scope, categories.get(code))) ? code : null;
      },
    });
  }
  return Object.freeze({ links: Object.freeze(records), resolve, forAccess });
}
