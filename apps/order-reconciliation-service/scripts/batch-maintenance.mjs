import {prepareRecovery} from '../ops-recovery.mjs';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync, readdirSync, realpathSync, rmSync, statfsSync} from 'node:fs';
import {join, resolve} from 'node:path';

const batchTables = [
  'order_check_production_orders', 'order_checks', 'order_check_reviews',
  'chain_production_orders', 'chain_checks', 'chain_reviews',
  'processing_production_orders', 'processing_checks', 'processing_reviews',
  'material_checks', 'material_reviews', 'quantity_reviews', 'unified_reviews',
  'anomaly_statistics_versions', 'anomaly_statistics', 'ledger', 'snapshots'
];
const batchPredicate = table => table === 'material_checks'
  ? 'review_id IN (SELECT id FROM material_reviews WHERE batch_id=?)'
  : 'batch_id=?';
const batchPattern = /^[A-Za-z0-9_-]{1,80}$/;

function exists(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function batchDirectory(root, id) {
  if (!batchPattern.test(id)) throw new Error('INVALID_BATCH_ID');
  const parent = join(root,'batches');
  const info = exists(parent);
  if (info && (!info.isDirectory() || info.isSymbolicLink() || realpathSync(parent) !== parent)) {
    throw new Error('UNEXPECTED_BATCH_DIRECTORY');
  }
  return join(parent,id);
}

function fileUsage(directory) {
  const info = exists(directory);
  if (!info) return {files:0,bytes:0};
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(directory) !== directory) {
    throw new Error('UNEXPECTED_BATCH_DIRECTORY');
  }
  const result = {files:0,bytes:0};
  for (const entry of readdirSync(directory,{withFileTypes:true})) {
    const path = join(directory,entry.name);
    if (entry.isDirectory()) {
      const nested = fileUsage(path);
      result.files += nested.files;
      result.bytes += nested.bytes;
    } else if (entry.isFile()) {
      result.files++;
      result.bytes += lstatSync(path).size;
    } else {
      throw new Error('UNEXPECTED_BATCH_FILE');
    }
  }
  return result;
}

function databaseUsage(db) {
  const pageSize = db.prepare('PRAGMA page_size').get().page_size;
  const pageCount = db.prepare('PRAGMA page_count').get().page_count;
  const freePages = db.prepare('PRAGMA freelist_count').get().freelist_count;
  return {bytes:pageSize * pageCount,reusableBytes:pageSize * freePages};
}

function planBatch(db, root, id) {
  const batch = db.prepare('SELECT id,status,started_at AS startedAt,finished_at AS finishedAt FROM batches WHERE id=?').get(id);
  if (!batch) throw new Error('BATCH_NOT_FOUND');
  const rows = Object.fromEntries(batchTables.map(table => [
    table, db.prepare('SELECT COUNT(*) AS count FROM '+table+' WHERE '+batchPredicate(table)).get(id).count
  ]));
  const savedMaterialReviews = db.prepare("SELECT COUNT(*) AS count FROM material_reviews WHERE batch_id=? AND kind!='full_inventory'").get(id).count;
  const directory = batchDirectory(root,id);
  return {batch,rows,savedMaterialReviews,files:fileUsage(directory)};
}

function listBatches(db, root) {
  const batches = db.prepare(
    'SELECT id,status,started_at AS startedAt,finished_at AS finishedAt FROM batches ORDER BY started_at DESC'
  ).all();
  return batches.flatMap(batch => {
    try {
      const directory = batchDirectory(root,batch.id);
      if (batch.status==='deleted' && !exists(directory)) return [];
      return [{...batch,resultFileBytes:fileUsage(directory).bytes}];
    } catch {
      // A batch's files may change while a new inventory is being collected.
      return [{...batch,resultFileBytes:null}];
    }
  });
}

function requireIdle(db) {
  if (db.prepare("SELECT 1 FROM batches WHERE status='running' LIMIT 1").get()) throw new Error('BATCH_RUNNING');
}

function deleteBatch(db, root, id) {
  db.exec('BEGIN IMMEDIATE');
  let plan;
  try {
    requireIdle(db);
    plan = planBatch(db,root,id);
    if (!['failed','succeeded','deleted'].includes(plan.batch.status)) throw new Error('INVALID_BATCH_STATUS');
    for (const table of batchTables) db.prepare('DELETE FROM '+table+' WHERE '+batchPredicate(table)).run(id);
    const deleted = JSON.stringify({deletedAt:new Date().toISOString(),previousStatus:plan.batch.status});
    db.prepare("UPDATE batches SET status='deleted',rule_version='',rules_json='{}',summary_json=?,reads_json='[]',coverage_json='[]',error=NULL WHERE id=? AND status!='deleted'").run(deleted,id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  // A failed removal can be retried with the same ID after the transaction commits.
  // The brief batch entry prevents future statistics from comparing across a deleted batch.
  const directory = batchDirectory(root,id);
  if (exists(directory)) {
    try {
      rmSync(directory,{recursive:true});
    } catch (error) {
      throw new Error('BATCH_FILE_REMOVAL_INCOMPLETE',{cause:error});
    }
  }
  return {status:'deleted',...plan,database:databaseUsage(db)};
}

function compact(db, root) {
  requireIdle(db);
  const before = databaseUsage(db);
  if (!before.reusableBytes) return {status:'up-to-date',before,after:before};
  const {bavail,bsize} = statfsSync(root);
  if (bavail * bsize < before.bytes * 2) throw new Error('NOT_ENOUGH_FREE_SPACE');
  if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('RESULT_DATABASE_BUSY');
  db.exec('VACUUM');
  if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('RESULT_DATABASE_BUSY');
  return {status:'compacted',before,after:databaseUsage(db)};
}

const [action,rootPath,id,confirmation,...extra] = process.argv.slice(2);
let db;
try {
  if (!['list','preview','delete','compact','inventory'].includes(action) || !rootPath || extra.length) throw new Error('INVALID_ARGUMENTS');
  const readOnly = action === 'list' || action === 'preview';
  if (['preview','delete'].includes(action) && !batchPattern.test(id || '')) throw new Error('INVALID_BATCH_ID');
  if ((action === 'list' && id !== undefined) || (readOnly && confirmation !== undefined)) throw new Error('INVALID_ARGUMENTS');
  if (action === 'inventory' && id !== undefined) throw new Error('INVALID_ARGUMENTS');
  if (action === 'delete' && confirmation !== id) throw new Error('CONFIRMATION_REQUIRED');
  if (action === 'compact' && (id !== 'COMPACT' || confirmation !== undefined)) throw new Error('CONFIRMATION_REQUIRED');
  const root = realpathSync(resolve(rootPath));
  const path = join(root,'results.sqlite');
  const info = exists(path);
  if (!info?.isFile() || info.isSymbolicLink()) throw new Error('RESULT_DATABASE_NOT_FOUND');
  db = new DatabaseSync(path,{readOnly,timeout:5000,defensive:true});
  if (db.prepare('PRAGMA user_version').get().user_version !== 9) throw new Error('UNSUPPORTED_RESULT_SCHEMA');
  db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
  let recoveryId;
  if (!readOnly) {
    requireIdle(db);
    if (action==='delete') planBatch(db,root,id);
    try {
      recoveryId=await prepareRecovery(db,root,action,action==='delete'?id:undefined);
    } catch { throw new Error('RECOVERY_REQUIRED'); }
    if (process.send) {
      // A gateway may have timed out while a large copy was being checked.
      // Never mutate after the parent has abandoned this specific request.
      await new Promise((accept,reject)=>{
        const cancel=()=>{clearTimeout(timeout);reject(new Error('OPERATION_CANCELLED'));};
        const timeout=setTimeout(cancel,15000);
        process.once('disconnect',cancel);
        process.once('message',response=>{
          clearTimeout(timeout);
          process.off('disconnect',cancel);
          if (response?.approved!==true || response.recoveryId!==recoveryId) return cancel();
          accept();
        });
        process.send({recoveryId});
      });
    }
  }
  let result;
  if (action === 'list') {
    result = {database:databaseUsage(db),batches:listBatches(db,root)};
  } else if (action === 'preview') {
    result = planBatch(db,root,id);
  } else if (action === 'inventory') {
    result={recoveryId};
  } else if (action === 'delete') {
    result = deleteBatch(db,root,id);
  } else {
    result = compact(db,root);
  }
  console.log(JSON.stringify(recoveryId ? {...result,recoveryId} : result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db?.close();
}
