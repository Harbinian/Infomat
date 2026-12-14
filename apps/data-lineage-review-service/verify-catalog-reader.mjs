// Exercise file imports and legacy exports with synthetic bytes only.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (/(?:^|\/)store\.mjs$|^(?:node:)?sqlite$|^(?:mysql2|mssql|better-sqlite3)(?:\/|$)/.test(specifier))
      throw Error('Persistence unavailable in catalog readers');
    return next(specifier, context);
  },
});
let reader, root, file;
try {
  reader = await import('./catalog-reader.mjs');
  for (const file of ['candidates', 'presentation', 'lineage-review', 'lineage-graph']) {
    await import('./' + file + '.mjs');
  }
  const consumer = new URL('../data-platform/sources.mjs', import.meta.url);
  if (existsSync(consumer)) assert.equal(typeof (await import(consumer)).loadSources, 'function');
  root = await mkdtemp(join(tmpdir(), 'map-fields-'));
  file = join(root, 'sample.json');
  const system = '用友U8',
    table = 'dbo.Example',
    name = 'SyntheticCode';
  const body = JSON.stringify({
    format: 'field-lineage-review-v1',
    items: [{ id: 'MO-01', title: 'Synthetic', group: 'key', system, target: table + '.' + name }],
  });
  await writeFile(file, body, { flag: 'wx' });
  const catalog = reader.loadCatalog(file);
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  const key = 'FIELD-' + sha(JSON.stringify([system, table, name]));
  assert.equal(catalog.digest, sha(body));
  assert.equal(catalog.fields.get(key).name, name);
  const metadata = {
    format: 'review-field-metadata-v1',
    reviewCatalogDigest: catalog.digest,
    fields: [{ system, table, name, identity: false, computed: false, primaryKeyOrdinal: 0 }],
  };
  await writeFile(file, JSON.stringify(metadata));
  assert.equal(reader.loadFieldCatalog(file, catalog).fields.get(key).supplemental, false);
  assert.throws(() => reader.loadFieldCatalog(file, { ...catalog, digest: sha('other') }), /does not match/);
} finally {
  hook.deregister();
  if (file && existsSync(file)) await unlink(file);
  if (root) await rmdir(root);
}
const legacy = await import('./store.mjs');
for (const [key, value] of Object.entries(reader)) assert.equal(legacy[key], value, key);
for (const asset of ['.dockerignore', 'Dockerfile'])
  assert.ok((await read(asset)).includes('catalog-reader.mjs'));
console.log('PASS file-only catalog imports, stable identities, digest refusal and compatibility exports');
