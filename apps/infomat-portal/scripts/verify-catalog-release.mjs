// Exercise the real read-only portal and promotion against temporary files on loopback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { createPortalServer } from '../server.mjs';
import { legacyCatalog } from '../catalog.mjs';
import { createIngress } from '../ingress.mjs';
import { revision, auditCatalog, gatewayArgs } from './catalog-check.mjs';
import { promote } from './catalog-release.mjs';

const original = await readFile(new URL('../portal-catalog.json', import.meta.url), 'utf8');
const doc = JSON.parse(original);
const next = structuredClone(doc);
next.entries[0].summary = 'Isolated release test';
const raw = JSON.stringify(next);
const approved = [revision(doc), revision(next)];
const domain = 'qa.invalid';
async function fixture(t, { pinned = false, gatewayDomain, intercept } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'portal-catalog-'));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.match(basename(dir), /^portal-catalog-[a-zA-Z0-9]{6}$/);
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'portal-catalog.json');
  await writeFile(file, original);
  const mounted = pinned ? join(dir, 'previous.json') : file;
  if (pinned) await writeFile(mounted, original);
  const gateway = gatewayDomain
    ? createIngress({
        domain: gatewayDomain,
        host: '127.0.0.1',
        items: legacyCatalog(doc),
        identity: { issuer: 'isolated', key: {} },
      })
    : undefined;
  const requests = [];
  if (gateway) {
    const route = gateway.handle;
    gateway.handle = async (req, res, trace) => {
      requests.push([req.headers.host, req.url]);
      // The fixture must never proxy requests to an application port.
      assert.ok(![...gateway.origins.values()].includes('https://' + req.headers.host));
      if (intercept?.(req, res)) return true;
      return route(req, res, trace);
    };
  }
  const server = createPortalServer({
    directoryOnly: true,
    gateway,
    catalogFile: mounted,
    statusReader: async () => ({ scope: 'webpage', services: [] }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = new URL('http://127.0.0.1:' + server.address().port);
  const mount = async () => ({ file, id: 'isolated' });
  return {
    dir,
    file,
    base,
    mount,
    gateway,
    requests,
    run: (options) => promote({ raw, base, mount, approved, gatewayDomain, ...options }),
  };
}

test('standalone MDM cannot be restored by a stale mount or a catalog-only release', async (t) => {
  const { base, file, run } = await fixture(t);
  const stale = structuredClone(doc);
  stale.entries.push({
    ...stale.entries[0],
    id: 'mdm-platform',
    legacy_id: 'mdm',
    port: 3000,
    base_url: 'http://localhost:3000',
    path: '/app/',
  });
  const old = JSON.stringify(stale);
  await assert.rejects(run({ raw: old, approved: undefined }), /standalone MDM/);
  assert.equal((await fetch(new URL('/api/catalog', base))).status, 200);
  await writeFile(file, old);
  for (const path of ['/api/catalog', '/api/services', '/api/status'])
    assert.equal((await fetch(new URL(path, base))).status, 503);
  await assert.rejects(run({ approved: undefined }), /requires an application release/);
  assert.equal(await readFile(file, 'utf8'), old);
  await writeFile(file, original);
  const { services } = await fetch(new URL('/api/services', base)).then((response) => response.json());
  assert.ok(services.every((e) => e.id !== 'mdm' && e.port !== 3000));
});

test('gateway domain is explicit, DNS only and cannot change the transport target', async (t) => {
  const args = ['--plan'];
  assert.deepEqual(gatewayArgs(args), { args });
  assert.deepEqual(gatewayArgs([...args, '--gateway-domain', domain]), { args, gatewayDomain: domain });
  for (const value of [
    '',
    'example',
    '127.0.0.1',
    'bad.invalid:443',
    'https://qa.invalid',
    'user@qa.invalid',
    'qa.invalid/other',
    'bad..invalid',
    '-qa.invalid',
    'qa.invalid\r\nHost: fake.invalid',
    'a'.repeat(64) + '.invalid',
  ]) {
    assert.throws(() => gatewayArgs([...args, '--gateway-domain', value]), /Invalid gateway domain/);
  }
  assert.throws(() => gatewayArgs(['--plan', '--gateway-domain']), /Append/);
  assert.throws(() => gatewayArgs(['--live', '--gateway-domain=' + domain]), /Append/);
  assert.throws(() => gatewayArgs(['--gateway-domain', domain, '--gateway-domain', domain]), /Append/);
  const { base, requests } = await fixture(t, { gatewayDomain: domain });
  for (const url of [
    'http://other.invalid',
    'https://127.0.0.1',
    'http://user@127.0.0.1',
    'http://127.0.0.1/x',
  ])
    await assert.rejects(auditCatalog(doc, new URL(url), domain), /Only local/);
  await assert.rejects(auditCatalog(doc, base, 'other.invalid:9999'), /Invalid gateway/);
  assert.deepEqual(requests, []);
  const direct = await fixture(t);
  const mismatch = await auditCatalog(doc, direct.base, domain);
  assert.ok(mismatch.healthOk && mismatch.legacyMatches && !mismatch.viewMatches && !mismatch.matches);
});
test('gateway audit uses all three HTTP contracts and independently checks HTTPS destinations', async (t) => {
  const { base, gateway, requests, dir, run } = await fixture(t, { gatewayDomain: domain });
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(import.meta.dirname, 'catalog-sync.mjs'), '--live', base.href, '--gateway-domain', domain],
    { windowsHide: true, timeout: 15000, env: { SystemRoot: process.env.SystemRoot } }
  );
  const report = JSON.parse(stdout.split('\n')[0]);
  assert.equal(report.matches, true);
  assert.equal(report.gatewayDomain, domain);
  assert.equal(report.liveCount, 12);
  assert.ok(report.statuses.every((item) => item.code === 200 && item.digest));
  assert.deepEqual(
    requests.sort(),
    ['/api/catalog', '/api/health', '/api/services'].map((path) => ['portal.' + domain, path])
  );
  assert.equal((await auditCatalog(doc, base)).matches, false);
  assert.equal((await auditCatalog(doc, base, 'wrong.invalid')).matches, false);
  for (const origin of [
    'https://material-readiness.qa.invalid',
    'http://orders.qa.invalid',
    'https://orders.other.invalid',
  ]) {
    gateway.origins.set(9998, origin);
    const result = await auditCatalog(doc, base, domain);
    assert.ok(result.legacyMatches && !result.viewMatches && !result.matches);
  }
  await assert.rejects(run(), /verification failed/);
  assert.deepEqual(await readdir(dir), ['portal-catalog.json']);
});
test('gateway audit refuses redirects and cannot accept an absent revision on one endpoint', async (t) => {
  let redirect = false;
  const { base, requests } = await fixture(t, {
    gatewayDomain: domain,
    intercept(req, res) {
      if (req.url !== '/api/health') return false;
      if (redirect) res.writeHead(302, { location: '/redirected' }).end();
      else
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ status: 'ok', service: 'infomat-portal', version: '1.0.0' }));
      return true;
    },
  });
  const result = await auditCatalog(doc, base, domain);
  assert.ok(result.healthOk && result.legacyMatches && result.viewMatches && !result.matches);
  assert.equal(result.statuses[0].digest, false);
  redirect = true;
  await assert.rejects(auditCatalog(doc, base, domain), /redirect/);
  assert.ok(requests.every(([, path]) => path !== '/redirected'));
});
test('gateway promotion verifies the new view and records the reviewed gateway scope', async (t) => {
  const { run, base, file } = await fixture(t, { gatewayDomain: domain });
  const plan = await run({ approved: null });
  assert.equal(plan.action, 'plan');
  assert.equal(plan.gatewayDomain, domain);
  const result = await run();
  assert.equal(result.action, 'updated');
  assert.equal(await readFile(file, 'utf8'), raw);
  assert.equal(await readFile(join(result.backup, 'portal-catalog.json'), 'utf8'), original);
  assert.equal(
    JSON.parse(await readFile(join(result.backup, 'revision.json'), 'utf8')).gatewayDomain,
    domain
  );
  assert.ok((await auditCatalog(next, base, domain)).matches);
});
test('gateway rollback must verify the original HTTPS view through the same authority', async (t) => {
  const { run, file, base, requests } = await fixture(t, { pinned: true, gatewayDomain: domain });
  await assert.rejects(run(), /restored and verified/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.ok((await auditCatalog(doc, base, domain)).matches);
  assert.ok(requests.every(([host]) => host === 'portal.' + domain));
});

test('plan does not write, promotion produces a byte-identical backup and idempotent live views', async (t) => {
  const { run, dir, file, base } = await fixture(t);
  assert.equal((await run({ approved: null })).action, 'plan');
  assert.deepEqual(await readdir(dir), ['portal-catalog.json']);
  const result = await run();
  assert.equal(result.action, 'updated');
  assert.equal(await readFile(join(result.backup, 'portal-catalog.json'), 'utf8'), original);
  assert.equal(await readFile(file, 'utf8'), raw);
  assert.ok((await auditCatalog(next, base)).matches);
  assert.equal((await run({ approved: [approved[1], approved[1]] })).action, 'aligned');
  assert.equal((await readdir(dir)).length, 2);
});
test('invalid routes, stale reviews and upstream changes never replace the published catalog', async (t) => {
  const { run, dir, file } = await fixture(t);
  for (const pair of [
    [approved[0], approved[0]],
    [approved[1], approved[1]],
  ])
    await assert.rejects(run({ approved: pair }), /Revision changed/);
  const invalid = structuredClone(next);
  invalid.entries[0].actions[0].compatibility = { route: '/ops/', hint: '' };
  await assert.rejects(run({ raw: JSON.stringify(invalid) }), /action/);
  const other = structuredClone(next);
  other.entries[0].path = '/replacement';
  await assert.rejects(
    run({ raw: JSON.stringify(other), approved: [approved[0], revision(other)] }),
    /upstream/
  );
  assert.deepEqual(await readdir(dir), ['portal-catalog.json']);
  assert.equal(await readFile(file, 'utf8'), original);
});
test('mounted file and live directory must match before writing', async (t) => {
  const { run, file } = await fixture(t, { pinned: true });
  await writeFile(file, raw);
  await assert.rejects(run({ raw: original, approved: approved.toReversed() }), /verification failed/);
  assert.equal(await readFile(file, 'utf8'), raw);
});
test('an old inode still served after rename causes verified rollback', async (t) => {
  const { run, file, dir, base } = await fixture(t, { pinned: true });
  await assert.rejects(run(), /restored and verified/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.ok((await auditCatalog(doc, base)).matches);
  assert.ok(!(await readdir(dir)).some((name) => name.endsWith('.lock')));
});
test('refuse competing writes or container replacement without overwriting third-party files', async (t) => {
  const { run, file, mount } = await fixture(t);
  let n = 0;
  await assert.rejects(
    run({ mount: async () => ({ ...(await mount()), id: String(++n) }) }),
    /instance changed/
  );
  assert.equal(await readFile(file, 'utf8'), original);
  let modified = false;
  await assert.rejects(
    run({
      mount: async () => {
        if (modified) await writeFile(file, original + '\n');
        modified = true;
        return mount();
      },
    }),
    /Concurrent catalog edit/
  );
  assert.equal(await readFile(file, 'utf8'), original + '\n');
  await writeFile(file + '.lock', 'another release');
  await assert.rejects(run(), { code: 'EEXIST' });
  assert.equal(await readFile(file + '.lock', 'utf8'), 'another release');
});
test('reject malformed UTF-8 before making any backup or replacement', async (t) => {
  const { run, file, dir } = await fixture(t);
  const bytes = Buffer.from(original);
  bytes[bytes.indexOf('summary')] = 0xff;
  await writeFile(file, bytes);
  await assert.rejects(run(), /valid UTF-8/);
  assert.deepEqual(await readdir(dir), ['portal-catalog.json']);
  assert.deepEqual(await readFile(file), bytes);
});
test('do not overwrite the catalog or remove a lock taken over during preparation', async (t) => {
  const { run, file, mount } = await fixture(t);
  let count = 0;
  await assert.rejects(
    run({
      mount: async () => {
        if (++count === 3) await writeFile(file + '.lock', 'other writer');
        return mount();
      },
    }),
    /lock replaced/
  );
  assert.equal(await readFile(file + '.lock', 'utf8'), 'other writer');
  assert.equal(await readFile(file, 'utf8'), original);
});
test('restored endpoints alone cannot attest a changed mount', async (t) => {
  const { run, file, mount } = await fixture(t, { pinned: true });
  let restoring = false;
  await assert.rejects(
    run({
      mount: async (opts) => {
        if (restoring) await writeFile(file, original + '\n');
        if (opts?.recovering) restoring = true;
        return mount();
      },
    }),
    /restore could not be verified/
  );
  assert.equal(await readFile(file, 'utf8'), original + '\n');
});
