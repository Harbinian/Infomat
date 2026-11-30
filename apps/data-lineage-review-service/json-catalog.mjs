import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

export const jsonFieldId = (materialId, sha256, pointer) => 'json:' + createHash('sha256')
  .update(JSON.stringify([materialId, sha256, pointer])).digest('hex').slice(0, 28);

/** Independent read-only catalog: adding JSON occurrences never changes an older catalog's identity. */
export function loadJsonCatalog(file, reviewDigest) {
  if (!file) return null;
  const bytes = readFileSync(file), catalog = JSON.parse(bytes.toString('utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const check = (value, message) => { if (!value) throw new Error(message); };
  check(catalog.format === 'review-json-fields-v1' && catalog.reviewCatalogDigest === reviewDigest &&
    /^[a-f0-9]{64}$/.test(catalog.processExportDigest) && Array.isArray(catalog.sources) &&
    Array.isArray(catalog.tables) && Array.isArray(catalog.fields) && Array.isArray(catalog.batches), 'JSON catalog identity mismatch');
  const sources = new Map(catalog.sources.map(source => [source.materialId, source]));
  const tables = new Map(catalog.tables.map(table => [table.id, table]));
  check(sources.size === catalog.sources.length && tables.size === catalog.tables.length, 'Duplicate JSON source or table');
  const fields = new Map(), references = new Map();
  for (const field of catalog.fields) {
    const source = sources.get(field.materialId), table = tables.get(field.table);
    check(source && table && table.materialId === field.materialId && source.sha256 === field.sourceSha256 &&
      /^[a-f0-9]{64}$/.test(field.sourceSha256) && ['data_field', 'form_item'].includes(field.jsonKind) &&
      field.system === '流程JSON' && field.usageStatus === 'json_unconfirmed' &&
      field.id === jsonFieldId(field.materialId, field.sourceSha256, field.sourcePointer) && !fields.has(field.id) &&
      [field.name, field.displayName, field.tableLabel, field.sourceFile, field.sourcePointer, field.sourceLocation].every(x => typeof x === 'string' && x.trim()) &&
      Array.isArray(field.evidence) && Array.isArray(field.jsonRelations) && Array.isArray(field.behaviorLinks) &&
      Array.isArray(field.objectSourceRelations), 'Invalid JSON field identity');
    const refs = catalog.references?.[field.id];
    check(Array.isArray(refs) && refs.length === 1 && refs.every(r => [r.id, r.title, r.source, r.pending].every(x => typeof x === 'string' && x.trim())), 'Missing JSON review requirement');
    fields.set(field.id, {...field, supplemental: true, catalogDigest: digest});
    references.set(field.id, refs);
  }
  for (const field of fields.values()) for (const relation of field.jsonRelations) {
    if (!relation.targetFieldId) continue;
    const target = fields.get(relation.targetFieldId);
    check(target && target.materialId === field.materialId && target.sourceSha256 === field.sourceSha256, 'JSON reference escapes its source snapshot');
  }
  const assigned = new Set(), batchIds = new Set();
  for (const batch of catalog.batches) {
    check(/^json-[-a-z0-9]+$/.test(batch.id) && !batchIds.has(batch.id) && typeof batch.name === 'string' && Array.isArray(batch.fieldIds), 'Invalid JSON batch');
    batchIds.add(batch.id);
    for (const id of batch.fieldIds) { check(fields.has(id) && !assigned.has(id), 'Duplicate or unknown JSON batch field'); assigned.add(id); }
  }
  check(assigned.size === fields.size && Object.keys(catalog.references).length === fields.size &&
    catalog.summary.materials === sources.size && catalog.summary.fields === fields.size &&
    catalog.summary.dataFields + catalog.summary.formItems === fields.size, 'Incomplete JSON catalog coverage');
  return {catalog, digest, fields, references};
}
