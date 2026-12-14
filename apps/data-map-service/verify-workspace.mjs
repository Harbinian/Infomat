// Verify the public navigation contract without opening a snapshot or a database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { snapshotLink } from '../data-lineage-review-service/public/field-presentation.js';

const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const [shell, matrix, map, review, image] = await Promise.all([
  read('public/shell.html'),
  read('../data-lineage-review-service/public/matrix.html'),
  read('server.mjs'),
  read('../data-lineage-review-service/web.mjs'),
  read('prepare-image.mjs'),
]);
assert.ok(image.includes("'catalog-reader.mjs'"));
for (const file of ['tokens.css', 'components.css']) {
  for (const html of [shell, matrix]) assert.ok(html.includes('href="/foundation/' + file + '"'), file);
  for (const source of [map, review]) assert.ok(source.includes("'/foundation/" + file + "'"), file);
  assert.ok(image.includes("'" + file + "'"), file);
  const shared = await read('public/foundation/' + file);
  assert.ok(shared.length > 0);
  assert.equal(shared, await read('../data-lineage-review-service/public/foundation/' + file));
}
for (const route of ['/atlas', '/overview', '/legacy-map', '/trace', '/governance', '/matrix']) {
  assert.ok(shell.includes('href="' + route + '"'), route);
}
for (const html of [shell, matrix]) {
  assert.ok(html.includes('id="population-analysis"'));
  assert.ok(html.includes('字段职责评审'));
}
const base = 'http://example.invalid:9997';
const snapshot = 'http://example.invalid:8080/reference-data/';
const field = { system: '用友U8', table: 'dbo.example', name: 'raw name + &', displayName: '示例' };
const href = snapshotLink(field, base);
for (const area of ['data-map', 'lineage-review']) {
  assert.equal(
    new URL(snapshotLink(field, 'https://' + area + '.example.invalid')).origin,
    'https://portal.example.invalid'
  );
}
assert.equal(href, snapshot + '?field=raw+name+%2B+%26&object=dbo.example');
assert.equal(snapshotLink({ ...field, name: '示例', technicalName: field.name }, base), href);
const id = 'FIELD-' + 'a'.repeat(64);
assert.equal(snapshotLink({ ...field, id }, base), href + '&fieldId=' + id);
assert.equal(snapshotLink({ ...field, id: 'not-a-catalog-id' }, base), href);
for (const candidate of [
  undefined,
  { ...field, name: '' },
  { ...field, table: '' },
  { ...field, jsonKind: 'data_field' },
  { ...field, id, jsonKind: 'data_field' },
  { ...field, system: 'unknown' },
]) {
  assert.equal(snapshotLink(candidate, base), snapshot);
}
console.log('PASS map perspectives, governance links, snapshot identity and shared frontend assets');
// Never inherit snapshot paths, data roots, access settings or API origins.
const edge = process.argv.includes('--edge');
const desktop = edge
  ? ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'PLAYWRIGHT_MODULE']
  : [];
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'TMP', 'TEMP', 'TMPDIR', ...desktop]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]])
);
execFileSync(
  process.execPath,
  [fileURLToPath(new URL('../../architecture/contracts/verify-handoffs.mjs', import.meta.url))],
  {
    env: {
      ...env,
      MAP_SYNTHETIC_TEST: '1',
      MAP_EDGE_TEST: edge ? '1' : '0',
      MAP_CONTRACTS: process.argv.includes('--contracts') ? '1' : '0',
    },
    windowsHide: true,
    stdio: 'inherit',
    timeout: edge ? 90000 : 30000,
  }
);
