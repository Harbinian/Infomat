// Build the local portal only. No published port, external network, database, or real identities.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateManifest, legacyCatalog, visibleCatalog } from '../catalog.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const output = fileURLToPath(new URL('../../../artifacts/infomat-portal/', import.meta.url));
mkdirSync(output, { recursive: true });
const proof = mkdtempSync(join(output, 'isolated-'));
const catalog = join(proof, 'portal-catalog.json');
const doc = validateManifest(JSON.parse(readFileSync(join(root, 'portal-catalog.json'), 'utf8')));
const save = (data) => writeFileSync(catalog, JSON.stringify(data));
save(doc);
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 180000 }).trim();
const image = docker('build', '--pull=false', '--quiet', root);
assert.match(image, /^sha256:[a-f0-9]{64}$/);
const id = docker(
  'run',
  '-d',
  '--rm',
  '--init',
  '--network',
  'none',
  '--read-only',
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--mount',
  'type=bind,source=' + catalog + ',target=/app/portal-catalog.json,readonly',
  image,
  'node',
  '--input-type=module',
  '-e',
  "import { startPortal } from './server.mjs'; await startPortal({ directoryOnly: true });"
);
assert.match(id, /^[a-f0-9]{64}$/);
const probe = `
 const get=async path=>{
  const r=await fetch('http://127.0.0.1:8080'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
  return {code:r.status,digest:r.headers.get('x-portal-catalog'),payload:await r.json()};
 };
 const data={};
 for (const path of ['/api/health','/api/catalog','/api/services']) data[path]=await get(path);
 const html=await fetch('http://127.0.0.1:8080/');
 data.home=html.ok&&(await html.text()).includes('id="applications"');
 console.log(JSON.stringify(data));
`;
const check = async (data, invalid = false) => {
  const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  for (let round = 0; round < 20; round++) {
    try {
      const result = JSON.parse(docker('exec', id, 'node', '--input-type=module', '-e', probe));
      assert(result.home);
      for (const [path, item] of Object.entries(result))
        if (path.startsWith('/api/')) {
          assert.equal(item.code, invalid ? 503 : 200);
          if (!invalid) assert.equal(item.digest, digest);
        }
      if (!invalid) {
        assert.equal(result['/api/health'].payload.service, 'infomat-portal');
        assert.deepEqual(result['/api/catalog'].payload, visibleCatalog(data));
        assert.deepEqual(
          result['/api/services'].payload.services,
          legacyCatalog(data).map(({ pageMarker: _m, ...item }) => item)
        );
      }
      return invalid ? '503' : digest;
    } catch (e) {
      if (round >= 19) throw e;
      await delay(150);
    }
  }
};
try {
  await delay(450);
  const initial = await check(doc);
  const copy = structuredClone(doc);
  copy.entries[0].summary = 'Isolated configuration revision';
  save(copy);
  const updated = await check(copy);
  assert.notEqual(initial, updated);
  save({});
  const invalid = await check({}, true);
  save(doc);
  const restored = await check(doc);
  assert.equal(initial, restored);
  const result = {
    date: new Date().toISOString(),
    image,
    port: 8080,
    network: 'none',
    directoryOnly: true,
    published: false,
    entries: doc.entries.length,
    ordinary: visibleCatalog(doc).entries.length,
    initial,
    updated,
    invalid,
    restored,
  };
  writeFileSync(join(proof, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('Container verified', proof, JSON.stringify(result));
} finally {
  docker('stop', '--time', '5', id);
}
