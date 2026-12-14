// Content-addressed snapshots. A reader never observes a partially populated version.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildCatalog, digest, HubError, isDigest } from './catalog.mjs';
import { runJob } from './jobs.mjs';

export const runtime = fileURLToPath(new URL('../../artifacts/data-platform/runtime/', import.meta.url));

function identifiers(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isDigest(e.name))
    .map((e) => e.name)
    .sort();
}
function load(directory, version, file) {
  if (!isDigest(version)) throw new HubError('请提供完整的版本或批次摘要。');
  const path = join(directory, version, file);
  if (!existsSync(path)) throw new HubError('本机缺少指定版本或批次。', 404);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new HubError('本机批次文件无法完整读取。');
  }
}
function persist(directory, key, file, payload) {
  if (!isDigest(key)) throw new HubError('摘要无效。');
  const destination = join(directory, key);
  if (existsSync(destination)) return;
  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(join(directory, '.pending-'));
  writeFileSync(join(staging, file), JSON.stringify(payload), { flag: 'wx', mode: 0o600, flush: true });
  // Windows can hold the just-flushed file briefly. Never replace a concurrent writer.
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(staging, destination);
      return;
    } catch (error) {
      if (existsSync(destination)) return;
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
}

export function openRepository(root = runtime) {
  const catalogs = join(root, 'versions');
  const versions = () => identifiers(catalogs);
  function read(version) {
    if (version === undefined) {
      const known = versions();
      if (known.length !== 1)
        throw new HubError(known.length ? '有多个目录版本，请显式指定版本。' : '请先构建目录版本。');
      [version] = known;
    }
    const stored = load(catalogs, version, 'catalog.json');
    const catalog = buildCatalog(stored);
    if (catalog.version !== version || !isDeepStrictEqual(stored, catalog))
      throw new HubError('目录摘要或版本不符。');
    return catalog;
  }
  function ingest(data) {
    const catalog = buildCatalog(data);
    persist(catalogs, catalog.version, 'catalog.json', catalog);
    return read(catalog.version);
  }
  const results = join(root, 'batches');
  const batches = () => identifiers(results);
  function batch(key) {
    const saved = load(results, key, 'result.json');
    if (saved.batch !== key || digest(JSON.stringify(saved.record)) !== key)
      throw new HubError('结果批次摘要不符。');
    return { batch: key, ...saved.record };
  }
  function run(contract, inputs) {
    const catalog = read(contract?.version);
    const result = runJob({ catalog, contract, inputs });
    const record = {
      format: 'infomat-product-v1',
      contract,
      inputDigests: contract.inputs.map(({ id }) => ({ id, digest: digest(JSON.stringify(inputs[id])) })),
      result,
    };
    const key = digest(JSON.stringify(record));
    persist(results, key, 'result.json', { batch: key, record });
    return batch(key);
  }
  const warehouse = join(root, 'releases');
  const releases = () => identifiers(warehouse);
  function release(key) {
    const { revision, ...record } = load(warehouse, key, 'warehouse.json');
    if (revision !== key || digest(JSON.stringify(record)) !== key) throw new HubError('分层批次摘要不符。');
    read(record.version);
    return { revision, ...record };
  }
  function saveRelease(data) {
    const { revision, ...record } = data;
    if (digest(JSON.stringify(record)) !== revision) throw new HubError('分层批次内容已变化。');
    read(record.version);
    persist(warehouse, revision, 'warehouse.json', data);
    return release(revision);
  }
  return { versions, read, ingest, batches, batch, run, releases, release, saveRelease };
}

function delta(previous, current, identify) {
  const a = new Map(previous.map((row) => [identify(row), row]));
  const b = new Map(current.map((row) => [identify(row), row]));
  const added = [],
    removed = [],
    changed = [];
  for (const [id, row] of a) {
    if (!b.has(id)) removed.push(id);
    else if (!isDeepStrictEqual(row, b.get(id))) changed.push(id);
  }
  for (const id of b.keys()) if (!a.has(id)) added.push(id);
  return { added, removed, changed };
}

export function compareCatalogs(previous, current) {
  const id = (item) => item.id;
  return {
    from: previous.version,
    to: current.version,
    sources: delta(previous.sources, current.sources, id),
    nodes: delta(previous.nodes, current.nodes, id),
    edges: delta(previous.edges, current.edges, id),
    gaps: delta(previous.gaps, current.gaps, (gap) => digest(JSON.stringify(gap))),
  };
}
