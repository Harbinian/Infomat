// Prepare SELECT-only, whole-object field usage queries from audited local metadata.
// Creates a new query bundle. Never connects to a database or edits a source snapshot.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fieldId } from './store.mjs';
import { usageRule } from './field-usage.mjs';
export { usageRule, classifyUsage } from './field-usage.mjs';

const sources = [
  { source: 'u8', system: '用友U8', database: 'UFDATA_333_2025' },
  { source: 'mes', system: '勤哲', database: 'CXSYSYS' },
  { source: 'kfu', system: 'KFU8QZ', database: 'KFU8QZ' },
];
const hash = value => createHash('sha256').update(value).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const identifier = value => '[' + value.replaceAll(']', ']]') + ']';
const literal = value => "N'" + value.replaceAll("'", "''") + "'";
const location = (system, table, name) => JSON.stringify([system, table.toLowerCase(), name.toLowerCase()]);
const textTypes = new Set(['char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext']);
const binaryTypes = new Set(['binary', 'varbinary', 'image']);

export function buildProfileSql(job) {
  if (job.textPredicate && job.textPredicate !== 'non_whitespace_first') throw new Error('Unknown text predicate');
  const expressions = job.fields.map(field => {
    let value = identifier(field.name);
    if (textTypes.has(field.dataType.toLowerCase())) {
      value = 'CONVERT(nvarchar(max), ' + value + ') COLLATE Latin1_General_100_BIN2';
      const original = value;
      for (const code of usageRule.textWhitespaceCodePoints) {
        value = `REPLACE(${value}, NCHAR(${code}), N'')`;
      }
      value = 'DATALENGTH(' + value + ') > 0';
      if (job.textPredicate === 'non_whitespace_first') {
        // The character class only short-circuits proven values. All other text
        // uses the original exact predicate, including NUL and whitespace cases.
        const pattern = "N'%[^' + " + usageRule.textWhitespaceCodePoints.map(code => `NCHAR(${code})`).join(' + ') + " + N']%'";
        return ` COUNT_BIG(CASE WHEN ${identifier(field.name)} IS NULL OR DATALENGTH(${original}) = 0 THEN NULL ` +
          `WHEN ${original} LIKE (${pattern}) THEN 1 WHEN ${value} THEN 1 END) AS ${identifier(field.resultColumn)}`;
      }
    } else if (binaryTypes.has(field.dataType.toLowerCase())) {
      value = 'DATALENGTH(' + value + ') > 0';
    } else {
      value += ' IS NOT NULL';
    }
    return ` COUNT_BIG(CASE WHEN ${value} THEN 1 END) AS ${identifier(field.resultColumn)}`;
  });
  return `SELECT ${literal(job.database)} AS database_name, ${literal(job.schema)} AS schema_name,\n` +
    ` ${literal(job.object)} AS object_name, COUNT_BIG(*) AS row_count,\n` +
    expressions.join(',\n') + '\nFROM ' + [job.database, job.schema, job.object].map(identifier).join('.') + ';\n';
}

export function prepareUsageQueries(presentationFile, metadataDirectory, outputDirectory) {
  if (existsSync(outputDirectory)) throw new Error('Output directory already exists');
  const presentationBytes = readFileSync(presentationFile);
  const presentation = JSON.parse(presentationBytes.toString('utf8').replace(/^\uFEFF/, ''));
  if (presentation.format !== 'review-field-presentation-v2' || !presentation.fields?.length) {
    throw new Error('A complete presentation snapshot is required');
  }
  const metadata = new Map();
  const proofs = [];
  for (const source of sources) {
    const filename = source.source + '-scope-columns.ndjson';
    const bytes = readFileSync(join(metadataDirectory, filename));
    const proof = json(join(metadataDirectory, filename + '.audit.json'));
    if (proof.status !== 'succeeded' || proof.source !== source.source || proof.sha256 !== hash(bytes) ||
        typeof proof.queryFile !== 'string' || basename(proof.queryFile) !== proof.queryFile ||
        proof.querySha256 !== hash(readFileSync(join(metadataDirectory, 'sql', proof.queryFile)))) {
      throw new Error('Unverified metadata: ' + filename);
    }
    const rows = bytes.toString('utf8').trimEnd().split(/\r?\n/).map(JSON.parse);
    if (rows.length !== proof.count) throw new Error('Metadata count mismatch');
    proofs.push({ file: filename, ...source, sha256: proof.sha256, querySha256: proof.querySha256 });
    for (const row of rows) {
      if (row.database_name !== source.database || row.schema_name !== 'dbo' ||
          !['U', 'V'].includes(row.object_type.trim()) || typeof row.data_type !== 'string') {
        throw new Error('Unexpected metadata target');
      }
      const key = location(source.system, row.schema_name + '.' + row.object_name, row.column_name);
      if (metadata.has(key)) throw new Error('Duplicate metadata field');
      metadata.set(key, { ...row, ...source });
    }
  }
  const jobs = new Map();
  const seen = new Set();
  for (const field of presentation.fields) {
    if (field.id !== fieldId(field.system, field.table, field.name) || seen.has(field.id)) {
      throw new Error('Invalid or duplicate field identity');
    }
    seen.add(field.id);
    const row = metadata.get(location(field.system, field.table, field.name));
    if (!row) throw new Error('Field is absent from verified metadata: ' + field.id);
    const key = location(field.system, field.table, '');
    if (!jobs.has(key)) jobs.set(key, { id: 'object-' + String(jobs.size + 1).padStart(3, '0'),
      source: row.source, system: field.system, database: row.database, schema: row.schema_name,
      object: row.object_name, table: field.table, objectType: row.object_type.trim(), textPredicate: 'non_whitespace_first', fields: [] });
    const job = jobs.get(key);
    job.fields.push({ id: field.id, name: field.name, dataType: row.data_type,
      resultColumn: 'value_' + String(job.fields.length + 1).padStart(4, '0') });
  }
  const queries = [...jobs.values()].map(job => {
    const sql = buildProfileSql(job);
    return { sql, job: { ...job, queryFile: 'sql/' + job.id + '.sql', querySha256: hash(sql),
      resultFile: 'results/' + job.id + '.ndjson' } };
  });
  mkdirSync(join(outputDirectory, 'sql'), { recursive: true });
  mkdirSync(join(outputDirectory, 'results'));
  for (const { job, sql } of queries) writeFileSync(join(outputDirectory, job.queryFile), sql, { flag: 'wx' });
  const plan = { format: 'field-usage-query-plan-v1', preparedAt: new Date().toISOString(),
    state: 'prepared_not_executed', rule: usageRule, presentationDigest: hash(presentationBytes),
    fieldCount: seen.size, objectCount: jobs.size, metadataSources: proofs, jobs: queries.map(query => query.job) };
  writeFileSync(join(outputDirectory, 'query-plan.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  return plan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [presentation, metadataDirectory, outputDirectory] = process.argv.slice(2);
  if (!outputDirectory) throw new Error('Usage: node prepare-field-usage.mjs <presentation> <audited-metadata-directory> <new-output-directory>');
  const plan = prepareUsageQueries(presentation, metadataDirectory, outputDirectory);
  console.log(JSON.stringify({ state: plan.state, objects: plan.objectCount, fields: plan.fieldCount,
    planFile: resolve(outputDirectory, 'query-plan.json') }));
}
