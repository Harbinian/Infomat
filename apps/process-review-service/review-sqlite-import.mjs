import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { intakeFiles } from './intake.mjs';
import { decodeReviewState } from './store.mjs';

const rowsFor = (db, table, columns, order) => db.prepare(`SELECT ${columns} FROM ${table} ORDER BY ${order}`).all()
  .map(row => ({ ...row }));
const contentHash = value => createHash('sha256').update(value, 'utf8').digest('hex');

// Run against an explicitly prepared, empty candidate. Source access stays read-only.
export async function importReviewSqlite(store, sourcePath) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  let value, materials, audit;
  try {
    source.exec('BEGIN');
    if (source.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('SQLITE_REVIEW_INTEGRITY_FAILED');
    value = source.prepare('SELECT value FROM state WHERE id=1').get()?.value;
    materials = rowsFor(source, 'materials', 'id,source_path,sha256,raw_text', 'id');
    audit = rowsFor(source, 'audit', 'CAST(sequence AS TEXT) AS sequence,id,actor_id,time,operation,detail', 'audit.sequence');
    const state = decodeReviewState(value, audit);
    const allFiles = [...state.materials, ...intakeFiles(state)];
    const metadata = new Map(allFiles.map(record => [record.id, record]));
    if (metadata.size !== materials.length || metadata.size !== allFiles.length || materials.some(record => {
      const item = metadata.get(record.id);
      return item?.sourcePath !== record.source_path || item.sha256 !== record.sha256 || contentHash(record.raw_text) !== record.sha256;
    })) throw new Error('SQLITE_REVIEW_MATERIAL_MISMATCH');
  } finally {
    source.close();
  }

  return store.inTransaction(async db => {
    const [[target]] = await db.execute('SELECT value FROM state WHERE id=1 FOR UPDATE');
    const [[counts]] = await db.execute('SELECT (SELECT COUNT(*) FROM materials) AS materials,(SELECT COUNT(*) FROM audit) AS audit');
    if (!target || JSON.parse(target.value).revision !== 0 || Number(counts.materials) || Number(counts.audit)) {
      throw new Error('MYSQL_REVIEW_TARGET_NOT_EMPTY');
    }
    for (const row of materials) await db.execute('INSERT INTO materials(id,source_path,sha256,raw_text) VALUES (?,?,?,?)',
      [row.id,row.source_path,row.sha256,row.raw_text]);
    for (const row of audit) await db.execute('INSERT INTO audit(sequence,id,actor_id,time,operation,detail) VALUES (?,?,?,?,?,?)',
      [row.sequence,row.id,row.actor_id,row.time,row.operation,row.detail]);
    await db.execute('UPDATE state SET value=? WHERE id=1', [value]);
    const [[state]] = await db.execute('SELECT value FROM state WHERE id=1');
    const [copiedMaterials] = await db.execute('SELECT id,source_path,sha256,raw_text FROM materials ORDER BY id');
    const [copiedAudit] = await db.execute('SELECT CAST(sequence AS CHAR) AS sequence,id,actor_id,time,operation,detail FROM audit ORDER BY audit.sequence');
    if (state.value !== value || !isDeepStrictEqual(copiedMaterials, materials) || !isDeepStrictEqual(copiedAudit, audit)) {
      throw new Error('MYSQL_REVIEW_IMPORT_VERIFICATION_FAILED');
    }
    return { revision: JSON.parse(value).revision, materials: materials.length, audit: audit.length };
  });
}
