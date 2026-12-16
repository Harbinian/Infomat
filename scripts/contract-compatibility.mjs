// Preserve published directory, maintenance and integration clients. Never use live API data.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
const paths = [
  'apps/infomat-portal/portal.openapi.json',
  'apps/order-reconciliation-service/ops.openapi.json',
  'packages/foundation/source-read.schema.json',
];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
const catalog = 'apps/infomat-portal/services.json';
function legacyDestinations(before, after) {
  assert.ok(Array.isArray(before) && Array.isArray(after));
  const byId = new Map(after.map((row) => [row.id, row]));
  assert.equal(byId.size, after.length, 'Duplicate legacy identifiers');
  assert(!after.some((row) => row.id === 'mdm' || row.port === 3000), 'MDM must remain standalone');
  let preserved = 0;
  for (const old of before) {
    // Only the former standalone login destination was withdrawn from the directory.
    if (
      old.id === 'mdm' &&
      old.port === 3000 &&
      old.path === '/app/' &&
      old.access === 'host' &&
      old.host === undefined
    )
      continue;
    const current = byId.get(old.id);
    assert.ok(current, 'Missing legacy entry ' + old.id);
    for (const key of ['access', 'host', 'port', 'path']) {
      assert.equal(current[key], old[key], 'Preserve the v1 destination for ' + old.id + ' (' + key + ')');
    }
    preserved++;
  }
  return preserved;
}
function compare(before, after) {
  if (!before.openapi) {
    assert.deepEqual(
      after,
      before,
      'Keep the existing source-read protocol available. Introduce a separate version for changes.'
    );
    return;
  }
  assert.equal(after.openapi, before.openapi);
  for (const [k, v] of Object.entries(before.components || {}))
    for (const [id, definition] of Object.entries(v))
      assert.deepEqual(after.components?.[k]?.[id], definition, 'Preserve component ' + id);
  assert.deepEqual(after.security, before.security, 'Preserve the declared access requirements');
  for (const [path, methods] of Object.entries(before.paths))
    for (const [method, op] of Object.entries(methods)) {
      assert.deepEqual(
        after.paths?.[path]?.[method],
        op,
        'Keep existing client operation ' + method + ' ' + path + ' and introduce a versioned route'
      );
    }
  const version = (spec) => {
    assert.match(spec.info.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    return spec.info.version.split('.').map(Number);
  };
  const p = version(before),
    n = version(after);
  const delta = n.map((v, i) => v - p[i]).find((d) => d !== 0) ?? 0;
  assert(delta >= 0 && (same(before, after) || delta > 0), 'Contract version must increase');
}
const args = process.argv.slice(2);
if (args[0] === '--self-test') {
  const first = [{ id: 'sample', port: 8080, path: '/reference-data/', access: 'portal' }];
  const newRow = { id: 'second', port: 3001, path: '/workbench/', access: 'host' };
  const mdm = { id: 'mdm', port: 3000, path: '/app/', access: 'host' };
  assert.equal(legacyDestinations([...first, mdm], first), 1);
  assert.throws(() => legacyDestinations(first, [...first, mdm]), /standalone/);
  assert.throws(() => legacyDestinations(first, [...first, { ...mdm, id: 'other' }]), /standalone/);
  assert.throws(() => legacyDestinations([{ ...mdm, path: '/other' }], first), /Missing legacy/);
  assert.equal(legacyDestinations(first, [newRow, { ...first[0], name: 'New label' }]), 1);
  assert.throws(() => legacyDestinations(first, [newRow]), /Missing legacy/);
  assert.throws(() => legacyDestinations(first, [first[0], first[0]]), /Duplicate/);
  for (const key of ['access', 'host', 'port', 'path'])
    assert.throws(() => legacyDestinations(first, [{ ...first[0], [key]: 'changed' }]), /v1 destination/);
  for (const path of paths.slice(0, 2)) {
    const old = JSON.parse(readFileSync(path, 'utf8'));
    const fresh = structuredClone(old);
    fresh.paths['/api/v3/example'] = { get: { operationId: 'getExample' } };
    assert.throws(() => compare(old, fresh), /version/);
    fresh.info.version = '10.0.0';
    compare(old, fresh);
    const schema = Object.values(fresh.components.schemas)[0];
    schema.additionalProperties = 'incompatible';
    assert.throws(() => compare(old, fresh), /component/);
    delete fresh.paths[Object.keys(old.paths)[0]];
    fresh.components = old.components;
    assert.throws(() => compare(old, fresh), /operation/);
  }
  console.log('Contract compatibility fixtures passed');
} else {
  const staged = args[0] === '--staged';
  const working = args[0] === '--working' && args[1] === '--base' && args.length === 3;
  if (!staged && !working && args[0] !== '--base')
    throw Error('Use --base REF, --working --base REF, --staged or --self-test');
  const before = staged
    ? 'HEAD'
    : git('rev-parse', '--verify', '--end-of-options', args[working ? 2 : 1] + '^{commit}').trim();
  const candidate = (path) =>
    JSON.parse(working ? readFileSync(path, 'utf8') : git('show', (staged ? '' : 'HEAD') + ':' + path));
  if (git('ls-tree', '--name-only', before, '--', catalog).trim()) {
    const count = legacyDestinations(JSON.parse(git('show', before + ':' + catalog)), candidate(catalog));
    console.log('Preserved v1 entry destinations:', count);
  }
  let checked = 0;
  for (const path of paths) {
    if (!git('ls-tree', '--name-only', before, '--', path).trim()) continue;
    compare(JSON.parse(git('show', before + ':' + path)), candidate(path));
    checked++;
  }
  console.log('Preserved published contracts:', checked, 'new baselines:', paths.length - checked);
}
