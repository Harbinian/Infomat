// Explicit local promotion only. Resolve the running mount, compare both approved revisions,
// keep a byte-for-byte copy, replace atomically, and require the server to serve the new view.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { validateManifest, legacyCatalog, visibleCatalog } from '../catalog.mjs';
import { validateCatalog, validateServices } from '../public/contracts.js';
import { auditCatalog, gatewayArgs, revision } from './catalog-check.mjs';

const source = fileURLToPath(new URL('../portal-catalog.json', import.meta.url));
const releaseRoot = fileURLToPath(new URL('../../../artifacts/portal-cutover/', import.meta.url));
const live = new URL('http://127.0.0.1:8080/');
const parse = (raw, options) => {
  const doc = validateManifest(JSON.parse(raw), options);
  const services = legacyCatalog(doc).map(({ pageMarker: _p, ...rest }) => rest);
  if (
    !validateServices({ services }) ||
    !validateCatalog(visibleCatalog(doc)) ||
    !validateCatalog(visibleCatalog(doc, ['admin', 'developer']))
  )
    throw Error('Invalid directory contract');
  return doc;
};

async function productionMount({ recovering = false } = {}) {
  const format = [
    '{{.Id}}',
    '{{.State.Health.Status}}',
    '{{.Config.Image}}',
    '{{range .Mounts}}{{if eq .Destination "/app/portal-catalog.json"}}{{.Type}}|{{.RW}}|{{.Source}}{{end}}{{end}}',
  ].join('|');
  const output = execFileSync(
    'docker',
    ['--context', 'desktop-linux', 'container', 'inspect', '--format', format, 'infomat-portal-portal-1'],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  ).trim();
  const [id, state, image, kind, writable, file, ...extra] = output.split('|');
  const tag = /^infomat-lan\/portal:directory-(\d{8}-\d{6}-[0-9a-f]{6})$/.exec(image);
  if (
    extra.length ||
    !file ||
    !tag ||
    !/^[a-f0-9]{64}$/.test(id) ||
    (state !== 'healthy' && !recovering) ||
    kind !== 'bind' ||
    writable !== 'false'
  )
    throw Error('Unexpected portal deployment');
  const expected = resolve(releaseRoot, tag[1], 'portal-catalog.json');
  if (
    resolve(file) !== expected ||
    (await realpath(expected)) !== expected ||
    (await readFile(join(dirname(file), 'active-portal.id'), 'utf8')).trim() !== id
  )
    throw Error('Unrecognized portal mount');
  return { file: expected, id };
}
const upstream = (doc) =>
  doc.entries
    .map(({ id, legacy_id, port, path, access, host, base_url }) => ({
      id,
      legacy_id,
      port,
      path,
      access,
      host,
      base_url,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
async function checkFile(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || basename(file) !== 'portal-catalog.json')
    throw Error('Not a standalone catalog file');
  const bytes = await readFile(file);
  const raw = bytes.toString('utf8');
  if (!Buffer.from(raw, 'utf8').equals(bytes)) throw Error('Catalog is not valid UTF-8');
  return raw;
}
async function replace(file, expected, raw, recheck) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, raw, { flag: 'wx', flush: true });
  try {
    for (let attempt = 0; ; attempt++) {
      await recheck();
      if ((await checkFile(file)) !== expected) throw Error('Concurrent catalog edit');
      try {
        await rename(tmp, file);
        return;
      } catch (error) {
        if (attempt >= 2 || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
        await delay(100);
      }
    }
  } catch (e) {
    await unlink(tmp);
    throw e;
  }
}
async function verify(doc, base, gatewayDomain) {
  let reason;
  for (let i = 0; i < 5; i++) {
    try {
      if ((await auditCatalog(doc, base, gatewayDomain)).matches) return;
    } catch (error) {
      reason = error;
    }
    if (i < 4) await delay(200);
  }
  throw Error('Live catalog verification failed', { cause: reason });
}
export async function promote({ raw, base, mount, approved, gatewayDomain }) {
  const next = parse(raw);
  const target = await mount();
  const previous = await checkFile(target.file);
  const current = parse(previous, { historical: true });
  const from = revision(current),
    to = revision(next);
  if (approved && (approved[0] !== from || approved[1] !== to)) throw Error('Revision changed since review');
  if (!isDeepStrictEqual(upstream(current), upstream(next)))
    throw Error('Changed upstream requires an application release');
  await verify(current, base, gatewayDomain);
  const change = {
    from,
    to,
    entries: next.entries.length,
    instance: target.id,
    ...(gatewayDomain === undefined ? {} : { gatewayDomain }),
  };
  if (!approved || from === to) return { ...change, action: from === to ? 'aligned' : 'plan' };
  const lock = target.file + '.lock';
  const lease = JSON.stringify({ ...change, owner: randomUUID() });
  const ours = async () => {
    const stat = await lstat(lock);
    return stat.isFile() && stat.nlink === 1 && (await readFile(lock, 'utf8')) === lease;
  };
  await writeFile(lock, lease, { flag: 'wx', flush: true });
  try {
    const stillOurs = async (recovering = false) => {
      if (!isDeepStrictEqual(await mount({ recovering }), target)) throw Error('Portal instance changed');
      if (!(await ours())) throw Error('Catalog lock replaced');
    };
    await stillOurs();
    const backup = join(dirname(target.file), 'catalog-' + randomUUID());
    await mkdir(backup);
    const copy = join(backup, 'portal-catalog.json');
    await writeFile(copy, previous, { flag: 'wx', flush: true });
    if ((await checkFile(copy)) !== previous) throw Error('Backup mismatch');
    await writeFile(join(backup, 'revision.json'), JSON.stringify(change, null, 2) + '\n', {
      flag: 'wx',
      flush: true,
    });
    await replace(target.file, previous, raw, stillOurs);
    try {
      await verify(next, base, gatewayDomain);
      await stillOurs();
      if ((await checkFile(target.file)) !== raw) throw Error('Unexpected mounted content');
      return { ...change, action: 'updated', backup };
    } catch (e) {
      try {
        await replace(target.file, raw, previous, () => stillOurs(true));
        await verify(current, base, gatewayDomain);
        await stillOurs();
        if ((await checkFile(target.file)) !== previous)
          throw Error('Unexpected restored content', { cause: e });
      } catch {
        throw Error('Automatic restore could not be verified. Review backup ' + backup, { cause: e });
      }
      throw Error('Catalog activation failed. Previous revision restored and verified.', { cause: e });
    }
  } finally {
    if (
      await ours().catch((err) => {
        if (err.code === 'ENOENT') return false;
        throw err;
      })
    )
      await unlink(lock);
  }
}

if (import.meta.main) {
  const { args, gatewayDomain } = gatewayArgs(process.argv.slice(2));
  const apply =
    args.length === 3 && args[0] === '--apply' && args.slice(1).every((x) => /^[0-9a-f]{64}$/.test(x));
  if (!apply && !(args.length === 1 && args[0] === '--plan'))
    throw Error(
      'Use --plan or --apply FROM_SHA256 TO_SHA256, optionally followed by --gateway-domain DOMAIN'
    );
  const raw = await checkFile(source);
  execFileSync(process.execPath, [join(import.meta.dirname, 'catalog-sync.mjs')], {
    windowsHide: true,
    stdio: 'inherit',
  });
  if ((await checkFile(source)) !== raw) throw Error('Workspace changed during validation');
  console.log(
    JSON.stringify(
      await promote({
        raw,
        base: live,
        mount: productionMount,
        approved: apply ? args.slice(1) : null,
        gatewayDomain,
      })
    )
  );
}
