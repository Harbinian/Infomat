import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const archiveRole = 'infomat-approved-review-archive';
const database = 'infomat_approved_reviews';
const defaultContainer = 'infomat-approved-review-archive-mysql';
const sha256 = data => createHash('sha256').update(data).digest('hex');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const hex = data => Buffer.from(data).toString('hex');
const sqlText = value => `CONVERT(X'${hex(value)}' USING utf8mb4)`;
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };

async function readApprovedBatch(source, manifest) {
  const { batchId, outcome, confirmation, materials } = JSON.parse(utf8.decode(await readFile(manifest)));
  requireValue(typeof batchId === 'string' && batchId.isWellFormed() && batchId.trim() === batchId && [...batchId].length > 0 && [...batchId].length <= 190,
    '请明确本次固化的批次标识。');
  requireValue(outcome === 'unanimous' && typeof confirmation === 'string' && confirmation.isWellFormed() && confirmation.trim() &&
    Buffer.byteLength(confirmation) <= 65535, '请提供本批实际全票通过的确认依据。');
  requireValue(Array.isArray(materials) && materials.length > 0, '请明确本批全票通过的原始 JSON。');

  const sourceRoot = await realpath(source);
  requireValue((await stat(sourceRoot)).isDirectory(), '第19周材料根路径应为目录。');
  const versions = new Map();
  for (const entry of materials) {
    const relativePath = entry?.relativePath;
    requireValue(typeof relativePath === 'string' && /\.json$/i.test(relativePath) && !/[\\:"<>|?*\u0000-\u001f]/.test(relativePath) &&
      relativePath.split('/').every(part => part && part !== '.' && part !== '..'), '材料应使用源目录内的 JSON 相对路径。');
    requireValue(typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256), `请核对通过版本的 SHA-256。${relativePath}`);
    const actualPath = await realpath(path.join(sourceRoot, relativePath));
    const actualRelative = path.relative(sourceRoot, actualPath);
    requireValue(actualRelative && !path.isAbsolute(actualRelative) && actualRelative.split(path.sep)[0] !== '..' &&
      (await stat(actualPath)).isFile(), `材料未定位到源目录内的原始文件。${relativePath}`);
    const key = process.platform === 'win32' ? actualRelative.toLowerCase() : actualRelative;
    requireValue(!versions.has(key), `同批材料重复。${relativePath}`);
    const original = await readFile(actualPath);
    requireValue(sha256(original) === entry.sha256, `材料内容已变化，请重新核对通过版本。${relativePath}`);
    try { JSON.parse(utf8.decode(original)); }
    catch { throw new Error(`材料须为有效 UTF-8 JSON。${relativePath}`); }
    versions.set(key, { relativePath: actualRelative.split(path.sep).join('/'), sha256: entry.sha256, original });
  }
  const selected = [...versions.values()].sort((first, second) =>
    first.relativePath < second.relativePath ? -1 : first.relativePath > second.relativePath ? 1 : 0);
  const summaries = selected.map(({ relativePath, sha256, original }) => ({ relativePath, sha256, bytes: original.length }));
  const fingerprint = sha256(JSON.stringify({ batchId, sourceRoot, outcome, confirmation, materials: summaries }));
  return { batchId, sourceRoot, outcome, confirmation, fingerprint, selected, summaries };
}

function docker(args, input) {
  return spawnSync('docker', args, { input, encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 });
}

function archiveClient(container, sourceRoot) {
  const sourceKey = sha256(process.platform === 'win32' ? sourceRoot.toLowerCase() : sourceRoot);
  const target = docker(['inspect', '--type', 'container', '--format',
    '{{.Id}} {{.State.Running}} {{.HostConfig.NetworkMode}} {{index .Config.Labels "infomat.role"}} {{index .Config.Labels "infomat.archive.source"}}', container]);
  const [containerId, running, network, role, configuredSource] = target.stdout?.trim().split(' ') || [];
  requireValue(target.status === 0 && /^[0-9a-f]{64}$/.test(containerId || '') && running === 'true' &&
    network === 'none' && role === archiveRole && configuredSource === sourceKey,
    '请核对独立成果库的运行状态及已指定的材料目录。');

  return sql => {
    const result = docker(['exec', '-i', containerId, 'mysql', '--defaults-extra-file=/run/secrets/client.cnf',
      '--protocol=socket', '--batch', '--raw', '--skip-column-names', '--max-allowed-packet=64M', database], sql);
    if (result.status !== 0) {
      const code = result.stderr?.match(/\bERROR (\d+)/)?.[1];
      throw new Error(code ? `成果库操作失败（MySQL ${code}）。` : '成果库操作失败，请核对本机连接。');
    }
    return result.stdout.trim();
  };
}

function storeApprovedBatch(query, batch) {
  const id = sqlText(batch.batchId);
  const selectBatch = `SELECT batch_sha256, material_count FROM approved_batches WHERE batch_id=${id};`;
  const expectedBatch = `${batch.fingerprint}\t${batch.selected.length}`;
  const existing = query(selectBatch);
  let status = 'already-recorded';
  if (!existing) {
    const inserts = batch.selected.map((material, index) =>
      `INSERT INTO approved_materials (batch_id,ordinal,relative_path,sha256,original_bytes) VALUES (${id},${index+1},${sqlText(material.relativePath)},${sqlText(material.sha256)},X'${hex(material.original)}');`);
    const insertBatch = `INSERT INTO approved_batches (batch_id,source_root,outcome,confirmation,batch_sha256,material_count) VALUES (${id},${sqlText(batch.sourceRoot)},'unanimous',${sqlText(batch.confirmation)},${sqlText(batch.fingerprint)},${batch.selected.length});`;
    try {
      query(['START TRANSACTION;', insertBatch, ...inserts, 'COMMIT;'].join('\n'));
      status = 'recorded';
    } catch (failure) {
      if (!query(selectBatch)) throw failure;
    }
  }
  requireValue(query(selectBatch) === expectedBatch, '该批次标识已有不同的固化记录，请核对原批次和本次通过范围。');
  const stored = query(`SELECT LOWER(HEX(relative_path)), sha256, LOWER(SHA2(original_bytes,256)), OCTET_LENGTH(original_bytes) FROM approved_materials WHERE batch_id=${id} ORDER BY ordinal;`);
  const expected = batch.summaries.map(item => [hex(item.relativePath), item.sha256, item.sha256, item.bytes].join('\t')).join('\n');
  requireValue(stored === expected, '成果库中的原件或摘要与本批核对结果不一致。');
  return status;
}

try {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, batch: { type: 'string' }, container: { type: 'string', default: defaultContainer },
    apply: { type: 'boolean', default: false }
  } });
  requireValue(values.source && values.batch, '请提供第19周原件目录（--source）及已确认的批次文件（--batch）。');
  const batch = await readApprovedBatch(values.source, values.batch);
  const status = values.apply ? storeApprovedBatch(archiveClient(values.container,batch.sourceRoot),batch) : 'validated';
  console.log(JSON.stringify({ status, batchId: batch.batchId, fingerprint: batch.fingerprint, materials: batch.summaries }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
