import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const usageRule = {
  id: 'all-records-empty-v1', scope: 'all_rows',
  empty: ['null', 'empty_text', 'text_with_only_spaces_tabs_or_line_breaks', 'zero_length_binary'],
  textWhitespaceCodePoints: [9, 10, 11, 12, 13, 32, 160, 12288],
  zeroAndFalseHaveValues: true, emptyObjects: 'unknown', failedQueries: 'unknown',
};

export function classifyUsage(rowCount, valueCount) {
  const count = value => {
    if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new Error('Invalid usage count');
    const result = BigInt(value);
    if (result > 9223372036854775807n) throw new Error('Usage count exceeds SQL bigint');
    return result;
  };
  const rows = count(rowCount), values = count(valueCount);
  if (values > rows) throw new Error('Value count exceeds object row count');
  return rows === 0n ? 'unknown' : values === 0n ? 'all_empty' : 'has_values';
}

export function loadFieldUsage(file, fields, presentation) {
  if (!file) return null;
  const bytes = readFileSync(file);
  const catalog = JSON.parse(bytes.toString('utf8'));
  if (catalog.format !== 'review-field-usage-v1' || catalog.presentationDigest !== presentation?.digest ||
      JSON.stringify(catalog.rule) !== JSON.stringify(usageRule) || !Array.isArray(catalog.fields) ||
      catalog.fields.length !== fields.length || !Array.isArray(catalog.objects) ||
      !/^[a-f0-9]{64}$/.test(catalog.planDigest) || !Number.isFinite(Date.parse(catalog.snapshotAt))) {
    throw new Error('Invalid or outdated field usage snapshot');
  }
  const byId = new Map(fields.map(field => [field.id, field]));
  const objects = new Map();
  const counts = new Map();
  for (const object of catalog.objects) {
    if (objects.has(object.id) || !['succeeded', 'failed'].includes(object.status) ||
        !/^[a-f0-9]{64}$/.test(object.querySha256) || !Number.isFinite(Date.parse(object.finishedAt))) {
      throw new Error('Invalid usage object');
    }
    if (object.status === 'succeeded') {
      classifyUsage(object.rowCount, '0');
      if (!/^[a-f0-9]{64}$/.test(object.resultSha256)) throw new Error('Missing aggregate digest');
    } else if (object.rowCount !== null) throw new Error('Failed usage object has a row count');
    objects.set(object.id, object);
    counts.set(object.id, 0);
  }
  const entries = new Map();
  for (const entry of catalog.fields) {
    const field = byId.get(entry.id), object = objects.get(entry.objectId);
    if (!field || !object || entries.has(entry.id) ||
        ['system', 'table', 'name'].some(key => field[key] !== entry[key]) ||
        object.system !== field.system || object.table !== field.table) throw new Error('Usage field identity mismatch');
    const state = object.status === 'succeeded' ? classifyUsage(object.rowCount, entry.valueCount) : 'unknown';
    if (entry.status !== state || (object.status === 'failed' && entry.valueCount !== null)) {
      throw new Error('Usage classification mismatch');
    }
    entries.set(entry.id, { ...entry, rowCount: object.rowCount });
    counts.set(object.id, counts.get(object.id) + 1);
  }
  if ([...objects].some(([id, object]) => counts.get(id) !== object.fieldCount || !object.fieldCount)) {
    throw new Error('Usage object coverage mismatch');
  }
  const systems = [...new Set(fields.map(field => field.system))].map(system => {
    const subset = catalog.fields.filter(field => field.system === system);
    const excluded = subset.filter(field => field.status === 'all_empty').length;
    return { system, physical: subset.length, excluded, reviewable: subset.length - excluded,
      unknown: subset.filter(field => field.status === 'unknown').length };
  });
  return { catalog, entries, digest: createHash('sha256').update(bytes).digest('hex'),
    summary: { snapshotAt: catalog.snapshotAt, physical: fields.length,
      excluded: systems.reduce((sum, system) => sum + system.excluded, 0),
      reviewable: systems.reduce((sum, system) => sum + system.reviewable, 0),
      unknown: systems.reduce((sum, system) => sum + system.unknown, 0),
      failedObjects: catalog.objects.filter(object => object.status === 'failed').length,
      emptyObjects: catalog.objects.filter(object => object.rowCount === '0').length, systems } };
}

export function filterUsageAudit(audit, fields, usage) {
  if (!usage || !audit) return audit;
  const ids = new Set(fields.filter(field => usage.entries.get(field.id)?.status !== 'all_empty').map(field => field.id));
  const pendingFields = audit.pendingFields.filter(field => ids.has(field.id));
  const summary = audit.catalog.summary.map(system => {
    const eligible = fields.filter(field => field.system === system.system && ids.has(field.id));
    return { ...system, physicalFields: system.fields, fields: eligible.length,
      excludedFields: usage.summary.systems.find(item => item.system === system.system).excluded,
      namesPending: pendingFields.filter(field => field.system === system.system).length };
  });
  return { ...audit, pendingFields, catalog: { ...audit.catalog, summary, usage: usage.summary } };
}
