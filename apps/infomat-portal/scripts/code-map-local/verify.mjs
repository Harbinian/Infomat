// Use only the pinned image and synthetic input. No production directories or keys.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { issueAssertion } from '../../shared-kernel.mjs';

const image = process.argv[2];
assert.match(image || '', /^sha256:[a-f0-9]{64}$/);
const dir = await mkdtemp(join(tmpdir(), 'infomat-map-fixture-'));
const base = import.meta.dirname;
const sid = 'S-1-5-21-1-2-3-1001';
const expected = { metadata: { snapshot: 'isolated', counts: { files: 0 } }, files: [] };
const bootstrap =
  "import {writeFileSync} from 'node:fs';writeFileSync('/data/map.json'," +
  JSON.stringify(JSON.stringify(expected)) +
  ",{flag:'wx'});await import('/opt/portal/gateway.mjs')";
const pair = generateKeyPairSync('ed25519');
const iat = Math.floor(Date.now() / 1000);
const issue = (data = {}, key = pair.privateKey, time = iat) =>
  issueAssertion(
    { sub: sid, iss: 'infomat-local-windows', aud: 'infomat-portal', roles: ['developer'], ...data },
    key,
    time
  );
const good = issue();
const cases = [
  ['anonymous', undefined, 401],
  ['invalid', 'invalid', 401],
  ['expired', issue({}, pair.privateKey, iat - 61), 401],
  ['other issuer', issue({ iss: 'external' }), 401],
  ['other audience', issue({ aud: 'infomat-ops-gateway' }), 401],
  ['wrong signature', issue({}, generateKeyPairSync('ed25519').privateKey), 401],
  ['other Windows user', issue({ sub: sid + '2' }), 403],
  ...['employee', 'operator', 'admin'].map((role) => [role, issue({ roles: [role] }), 403]),
  ['mixed', issue({ roles: ['developer', 'admin'] }), 403],
  ['write', good, 403, '/api/map', 'POST'],
  ['outside map', good, 403, '/ops/'],
  ['developer', good, 200, '/'],
  ['snapshot', good, 200, '/api/map'],
];
try {
  await copyFile(join(base, 'gateway.mjs'), join(dir, 'gateway.mjs'));
  for (const name of [
    'shared-kernel.mjs',
    'ingress.mjs',
    'private-transport.mjs',
    'app-assets.mjs',
    'map-links.mjs',
    'lan-entry.mjs',
    'portal-session.mjs',
    'scripts/prepare-code-map-socket.mjs',
  ])
    await copyFile(join(base, '../..', name), join(dir, name.split('/').at(-1)));
  await writeFile(join(dir, 'policy.json'), JSON.stringify({ sid }), { flag: 'wx' });
  const name = 'infomat-map-test-' + process.pid;
  const args = ['--context', 'desktop-linux'];
  const child = spawn(
    'docker',
    [
      ...args,
      'run',
      '--rm',
      '--interactive',
      '--init',
      '--pull',
      'never',
      '--name',
      name,
      '--network',
      'none',
      '--log-driver',
      'none',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '1000:1000',
      '--mount',
      'type=bind,source=' + dir + ',target=/opt/portal,readonly',
      '--tmpfs',
      '/run/infomat:rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000',
      '--tmpfs',
      '/data:rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000',
      '--entrypoint',
      'node',
      image,
      '--input-type=module',
      '-e',
      bootstrap,
    ],
    { windowsHide: true }
  );
  const exit = once(child, 'close');
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const send = async (row) => {
    child.stdin.write(JSON.stringify(row) + '\n');
    const result = await lines.next();
    assert.ok(!result.done, 'No gateway response');
    return JSON.parse(result.value);
  };
  const timer = setTimeout(() => child.stdin.end(), 60000);
  try {
    assert.ok((await send({ key: pair.publicKey.export({ format: 'jwk' }) })).ready);
    for (const [id, assertion, status, path = '/api/map', method = 'GET'] of cases) {
      const r = await send({ id, assertion, path, method });
      assert.equal(r.status, status, id);
      if (status !== 200) assert.equal(r.body, '');
      if (id === 'snapshot') assert.deepEqual(JSON.parse(Buffer.from(r.body, 'base64')), expected);
      console.log(id, status);
    }
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    const [code] = await exit;
    assert.equal(code, 0);
  }
  assert.equal(
    execFileSync('docker', [...args, 'ps', '--all', '--quiet', '--filter', 'name=^/' + name + '$'], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
    ''
  );
  console.log('PASS', cases.length, 'checks; fixture removed');
} finally {
  for (const name of [
    'policy.json',
    'shared-kernel.mjs',
    'ingress.mjs',
    'private-transport.mjs',
    'app-assets.mjs',
    'map-links.mjs',
    'lan-entry.mjs',
    'portal-session.mjs',
    'prepare-code-map-socket.mjs',
    'gateway.mjs',
  ])
    await rm(join(dir, name), { force: true });
  const { rmdir } = await import('node:fs/promises');
  await rmdir(dir);
}
