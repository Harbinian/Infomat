// File-only catalog contract for offline tools and the review service. No persistence driver.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export class ReviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function fieldId(system, table, name) {
  return (
    'FIELD-' +
    createHash('sha256')
      .update(JSON.stringify([system, table, name]))
      .digest('hex')
  );
}

export function fieldsAt(location) {
  const match = /^(dbo\.[^.]+)\.(.+)$/.exec(location);
  if (!match) throw new Error('Invalid catalog field location');
  const [, table, names] = match;
  return names.split(/ \+ |＋/).map((name) => {
    if (!name.trim()) throw new Error('Empty catalog field name');
    return { table, name };
  });
}

export function lineageTarget(item) {
  return item.target.replace(/（[^）]*）$/, '');
}

export function loadCatalog(file) {
  const bytes = readFileSync(file);
  const catalog = JSON.parse(bytes.toString('utf8'));
  const items = new Map();
  if (catalog.format !== 'field-lineage-review-v1' || !Array.isArray(catalog.items)) {
    throw new Error('Unsupported review catalog');
  }
  for (const item of catalog.items) {
    if (
      !/^(?:MO-\d{2}|KEY-[0-9a-f]{16})$/.test(item.id) ||
      items.has(item.id) ||
      !['lineage', 'key'].includes(item.group) ||
      typeof item.title !== 'string'
    ) {
      throw new Error('Invalid or duplicate review item');
    }
    items.set(item.id, item);
  }
  const fields = new Map();
  for (const item of items.values()) {
    const targets =
      item.group === 'key'
        ? [item.target]
        : [lineageTarget(item), ...(item.source.match(/dbo\.[^.\s（）]+\.[^\s（）]+/g) ?? [])];
    for (const target of targets) {
      for (const { table, name } of fieldsAt(target)) {
        const id = fieldId(item.system, table, name);
        const likelyGenerated =
          fields.get(id)?.likelyGenerated || ['系统生成倾向', '系统赋值倾向'].includes(item.kind);
        fields.set(id, { id, system: item.system, table, name, likelyGenerated });
      }
    }
  }
  return { catalog, items, fields, digest: createHash('sha256').update(bytes).digest('hex') };
}

export function loadFieldCatalog(file, review, baseCatalog) {
  const bytes = readFileSync(file);
  const catalog = JSON.parse(bytes.toString('utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const format = baseCatalog ? 'review-field-metadata-addendum-v1' : 'review-field-metadata-v1';
  if (
    catalog.format !== format ||
    catalog.reviewCatalogDigest !== review.digest ||
    (baseCatalog && catalog.fieldCatalogDigest !== baseCatalog.digest) ||
    !Array.isArray(catalog.fields) ||
    !catalog.fields.length
  ) {
    throw new Error('Field metadata does not match the review catalog');
  }
  const fields = new Map();
  for (const field of catalog.fields) {
    const { system, table, name, identity, computed, primaryKeyOrdinal } = field;
    const id = fieldId(system, table, name);
    if (
      !['勤哲', '用友U8', 'KFU8QZ'].includes(system) ||
      typeof table !== 'string' ||
      !table.startsWith('dbo.') ||
      typeof name !== 'string' ||
      !name.trim() ||
      fields.has(id) ||
      baseCatalog?.fields.has(id) ||
      typeof identity !== 'boolean' ||
      typeof computed !== 'boolean' ||
      !Number.isInteger(primaryKeyOrdinal) ||
      primaryKeyOrdinal < 0
    ) {
      throw new Error('Invalid or duplicate field metadata');
    }
    const previous = review.fields.get(id);
    const likelyGenerated =
      Boolean(previous?.likelyGenerated) ||
      (system === '用友U8' && /ID|Id/.test(name)) ||
      (system === '勤哲' && /主键|Id|ID|^编号$/.test(name));
    let businessLabel = '';
    if (system === '用友U8' && table === 'dbo.Inventory' && name === 'cInvCode')
      businessLabel = 'U8存货编码，PDM产品图号或物料编码';
    if (system === '用友U8' && table === 'dbo.SO_SODetails' && name === 'cSOCode')
      businessLabel = '销售订单号';
    fields.set(id, {
      id,
      system,
      table,
      name,
      identity,
      computed,
      primaryKeyOrdinal,
      likelyGenerated,
      businessLabel,
      supplemental: !previous,
      ...(baseCatalog ? { catalogDigest: digest } : {}),
    });
  }
  if (!baseCatalog && [...review.fields.keys()].some((id) => !fields.has(id)))
    throw new Error('Missing existing review fields');
  return { catalog, fields, digest };
}
