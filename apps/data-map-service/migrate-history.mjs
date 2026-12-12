import { DatabaseSync } from 'node:sqlite';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Reads a consistent SQLite backup. Target must already be initialized by the candidate.
// Exact record bytes, keys, versions and idempotency tokens survive a repeated or incremental import.
export function migrateHistory(sourceFile,targetFile,{apply=false}={}) {
  const sourcePath=realpathSync(sourceFile),targetPath=realpathSync(targetFile);
  if(path.relative(sourcePath,targetPath)==='') throw new Error('源库和目标库必须分开。');
  const source=new DatabaseSync(sourcePath,{readOnly:true}), target=new DatabaseSync(targetPath,{readOnly:!apply});
  const result={apply,catalogs:{existing:0,added:0},events:{existing:0,added:0}};
  try {
    source.exec('BEGIN');
    target.exec(apply?'PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE':'BEGIN');
    if(source.prepare('PRAGMA quick_check').get().quick_check!=='ok' || source.prepare('PRAGMA foreign_key_check').get()) throw new Error('原评审快照未通过完整性校验。');
    const existingCatalog=target.prepare('SELECT content FROM catalogs WHERE digest=?');
    const insertCatalog=apply && target.prepare('INSERT INTO catalogs(digest,content) VALUES(?,?)');
    for(const row of source.prepare('SELECT digest,content FROM catalogs').iterate()) {
      const found=existingCatalog.get(row.digest);
      if(found) {
        if(found.content!==row.content) throw new Error('已有目录与来源摘要的内容冲突。');
        result.catalogs.existing++;
      } else {
        if(apply) insertCatalog.run(row.digest,row.content);
        result.catalogs.added++;
      }
    }
    const existing=target.prepare('SELECT * FROM review_events WHERE catalog_digest=? AND item_id=? AND version=?');
    const token=target.prepare('SELECT version FROM review_events WHERE catalog_digest=? AND item_id=? AND submission_id=?');
    const insert=apply && target.prepare('INSERT INTO review_events(catalog_digest,item_id,version,submission_id,saved_at,record) VALUES(?,?,?,?,?,?)');
    let lastDigest,lastId,lastVersion;
    for(const row of source.prepare('SELECT * FROM review_events ORDER BY catalog_digest,item_id,version').iterate()) {
      if(lastDigest!==row.catalog_digest||lastId!==row.item_id){lastVersion=0; lastDigest=row.catalog_digest;lastId=row.item_id;}
      if(row.version!==lastVersion+1) throw new Error('来源修订版本不连续。');
      lastVersion=row.version;
      const found=existing.get(row.catalog_digest,row.item_id,row.version);
      if(found) {
        if(found.record!==row.record||found.submission_id!==row.submission_id||found.saved_at!==row.saved_at) throw new Error('目标已有不同修订。请先核对分歧。');
        result.events.existing++;
      } else {
        if(token.get(row.catalog_digest,row.item_id,row.submission_id)) throw new Error('目标存在不一致的提交编号。');
        if(apply) insert.run(row.catalog_digest,row.item_id,row.version,row.submission_id,row.saved_at,row.record);
        result.events.added++;
      }
    }
    target.exec('COMMIT');source.exec('COMMIT');
    return result;
  } finally { target.close(); source.close(); }
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [source,target,mode]=process.argv.slice(2);
  if(!source||!target||mode && mode!=='--apply') throw new Error('用法：node migrate-history.mjs <离线源备份> <候选目标库> [--apply]');
  console.log(JSON.stringify(migrateHistory(source,target,{apply:mode==='--apply'})));
}
