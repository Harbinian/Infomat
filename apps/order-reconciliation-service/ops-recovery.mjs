import { backup, DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

async function digest(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

function outside(root, path) {
  const rel = relative(root, path);
  return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
}

async function backupBatch(root, destination, prefix, files) {
  const directory = join(root, prefix);
  if ((await realpath(directory)) !== directory || !(await lstat(directory)).isDirectory())
    throw new Error('UNSAFE_DIRECTORY');
  await mkdir(join(destination, prefix), { recursive: true, mode: 0o700 });
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) {
      await backupBatch(root, destination, path, files);
    } else {
      const from = join(root, path),
        to = join(destination, path);
      if (!entry.isFile() || !(await lstat(from)).isFile()) throw new Error('UNSAFE_FILE');
      await copyFile(from, to, constants.COPYFILE_EXCL);
      const sha256 = await digest(to);
      if (sha256 !== (await digest(from))) throw new Error('COPY_MISMATCH');
      files.push({ path, sha256 });
    }
  }
}

// Run while the result writer is reserved. Never use an operator-supplied
// "backup complete" flag or a path from the request as recovery evidence.
export async function prepareRecovery(db, root, action, batchId) {
  const base = process.env.ORDER_OPS_RECOVERY_DIR;
  if (!base || !isAbsolute(base) || !(await lstat(base)).isDirectory()) throw new Error('NO_RECOVERY_VOLUME');
  const safe = await realpath(base);
  if (!outside(root, safe) || !outside(safe, root)) throw new Error('OVERLAPPING_RECOVERY_VOLUME');
  const recoveryId = randomUUID(),
    output = join(safe, recoveryId);
  await mkdir(output, { mode: 0o700 });
  const file = join(output, 'results.sqlite');
  const version = db.prepare('PRAGMA data_version').get().data_version;
  await backup(db, file);
  const check = new DatabaseSync(file, { readOnly: true, defensive: true });
  try {
    if (
      check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      check.prepare('PRAGMA foreign_key_check').get() ||
      check.prepare('PRAGMA user_version').get().user_version !== 9 ||
      check.prepare('SELECT COUNT(*) AS n FROM batches').get().n !==
        db.prepare('SELECT COUNT(*) AS n FROM batches').get().n ||
      (action === 'delete' && !check.prepare('SELECT id FROM batches WHERE id=?').get(batchId))
    ) {
      throw new Error('RECOVERY_CHECK_FAILED');
    }
  } finally {
    check.close();
  }
  const files = [{ path: 'results.sqlite', sha256: await digest(file) }];
  if (action === 'delete') {
    const prefix = join('batches', batchId);
    const info = await lstat(join(root, prefix)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (info) await backupBatch(root, output, prefix, files);
  }
  if (db.prepare('PRAGMA data_version').get().data_version !== version) throw new Error('RESULTS_CHANGED');
  const manifest = { recoveryId, action, batchId, verifiedAt: new Date().toISOString(), files };
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  return recoveryId;
}
