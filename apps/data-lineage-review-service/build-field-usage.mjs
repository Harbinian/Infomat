// Verify local whole-object aggregate results and create a new immutable usage snapshot.
// No database connections, credentials, runtime changes or review-record writes.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyUsage, usageRule } from './field-usage.mjs';
import { buildProfileSql } from './prepare-field-usage.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const nested = (root, file) => {
  const path = resolve(root, file);
  if (!path.startsWith(resolve(root) + sep)) {
    throw new Error('Unsafe aggregate path');
  }
  return path;
};

export function buildFieldUsage(planFile, outputFile, retryPlanFile) {
  const planBytes = readFileSync(planFile), plan = json(planFile), root = dirname(planFile);
  // Compare semantic JSON properties: the prepared plan may use different property order.
  if (plan.format !== 'field-usage-query-plan-v1' || plan.rule.id !== usageRule.id ||
      !Array.isArray(plan.jobs) || plan.objectCount !== plan.jobs.length) throw new Error('Invalid usage plan');
  const overrides = new Map();
  if (retryPlanFile) {
    const retry = json(retryPlanFile);
    if (retry.parentPlanDigest !== hash(planBytes) || retry.presentationDigest !== plan.presentationDigest) throw new Error('Retry plan does not match original scope');
    for (const job of retry.jobs) {
      const original = plan.jobs.find(item => item.id === job.id);
      if (!original || overrides.has(job.id) || job.textPredicate !== 'non_whitespace_first' ||
          ['source', 'system', 'database', 'schema', 'object', 'table', 'objectType'].some(key => original[key] !== job[key]) ||
          JSON.stringify(original.fields) !== JSON.stringify(job.fields)) throw new Error('Retry changed the object or field scope');
      overrides.set(job.id, job);
    }
  }
  const fields = [], objects = [];
  const seen = new Set();
  for (const originalJob of plan.jobs) {
    const job = overrides.get(originalJob.id) ?? originalJob;
    const query = readFileSync(nested(root, job.queryFile));
    if (hash(query) !== job.querySha256 || query.toString('utf8') !== buildProfileSql(job)) throw new Error('Aggregate query changed');
    const proof = json(nested(root, job.resultFile + '.audit.json'));
    if (proof.jobId !== job.id || proof.source !== job.source || proof.database !== job.database ||
        proof.table !== job.table || proof.querySha256 !== job.querySha256 ||
        !['succeeded', 'failed'].includes(proof.status)) throw new Error('Aggregate audit mismatch');
    let row = null;
    if (proof.status === 'succeeded') {
      const bytes = readFileSync(nested(root, job.resultFile));
      const rows = bytes.toString('utf8').trimEnd().split(/\r?\n/).map(JSON.parse);
      if (hash(bytes) !== proof.sha256 || proof.count !== 1 || rows.length !== 1) throw new Error('Invalid aggregate results');
      [row] = rows;
      if (row.database_name !== job.database || row.schema_name !== job.schema || row.object_name !== job.object ||
          Object.keys(row).length !== job.fields.length + 4) throw new Error('Aggregate target or coverage mismatch');
    }
    objects.push({ id: job.id, system: job.system, database: job.database, table: job.table,
      status: proof.status, rowCount: row?.row_count ?? null, fieldCount: job.fields.length,
      startedAt: proof.startedAt, finishedAt: proof.finishedAt, querySha256: proof.querySha256,
      resultSha256: row ? proof.sha256 : null, errorCode: proof.errorCode ?? null });
    objects.at(-1).textPredicate = job.textPredicate ?? 'exact_replace';
    for (const field of job.fields) {
      if (seen.has(field.id)) throw new Error('Duplicate aggregate field');
      seen.add(field.id);
      const valueCount = row ? row[field.resultColumn] : null;
      fields.push({ id: field.id, system: job.system, table: job.table, name: field.name,
        objectId: job.id, valueCount, status: row ? classifyUsage(row.row_count, valueCount) : 'unknown' });
    }
  }
  if (fields.length !== plan.fieldCount) throw new Error('Incomplete aggregate coverage');
  const catalog = { format: 'review-field-usage-v1', snapshotAt: new Date().toISOString(), rule: usageRule,
    presentationDigest: plan.presentationDigest, planDigest: hash(planBytes),
    startedAt: objects.map(object => object.startedAt).sort()[0],
    finishedAt: objects.map(object => object.finishedAt).sort().at(-1), objects, fields };
  writeFileSync(outputFile, JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' });
  return catalog;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [plan, output, retry] = process.argv.slice(2);
  if (!output) throw new Error('Usage: node build-field-usage.mjs <query-plan.json> <new-snapshot.json> [retry-plan.json]');
  const catalog = buildFieldUsage(plan, output, retry);
  console.log(JSON.stringify({ fields: catalog.fields.length, objects: catalog.objects.length,
    allEmpty: catalog.fields.filter(field => field.status === 'all_empty').length,
    unknown: catalog.fields.filter(field => field.status === 'unknown').length }));
}
