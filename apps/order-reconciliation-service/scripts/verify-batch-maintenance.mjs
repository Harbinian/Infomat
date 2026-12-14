import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Store} from '../store.mjs';

const worker = fileURLToPath(new URL('./batch-maintenance.mjs',import.meta.url));
const inserts = {
  snapshots: '?,0,0,null,?,\'hash\',null',
  ledger: "?,0,'matched',0,'',?",
  anomaly_statistics: '?,?',
  anomaly_statistics_versions: '?,2,?',
  quantity_reviews: '?,?',
  unified_reviews: '?,?',
  order_check_reviews: '?,?',
  order_checks: "?,0,'','','','',?",
  order_check_production_orders: "?,0,''",
  chain_reviews: '?,?',
  chain_checks: "?,0,'','','','',?",
  chain_production_orders: "?,0,''",
  processing_reviews: '?,?',
  processing_checks: "?,0,'','','','',0,?",
  processing_production_orders: "?,0,''",
  material_reviews: "? || '-review',?,'preserved_review','',?",
  material_checks: "? || '-review',0,'','','','',?"
};

function createFixture(t) {
  const workspace = mkdtempSync(join(tmpdir(),'infomat-batch-maintenance-'));
  const root=join(workspace,'results'), recovery=join(workspace,'recover');
  mkdirSync(root);
  mkdirSync(recovery);
  t.after(async () => {
    const {rm} = await import('node:fs/promises');
    assert(workspace.startsWith(join(tmpdir(),'infomat-batch-maintenance-')));
    await rm(workspace,{recursive:true,force:true});
  });
  const path = join(root,'results.sqlite');
  const store = new Store(path);
  for (const id of ['previous','target']) {
    store.begin(id,{version:'isolated'});
    store.db.prepare("UPDATE batches SET status='succeeded' WHERE id=?").run(id);
    for (const [table,values] of Object.entries(inserts)) {
      const parameters = [id];
      if (table==='material_reviews') parameters.push(id);
      if (!table.endsWith('_production_orders')) parameters.push(table==='snapshots' ? 'x'.repeat(1024*1024) : '{}');
      store.db.prepare('INSERT INTO '+table+' VALUES('+values+')').run(...parameters);
    }
    const folder = join(root,'batches',id,'unified-statistics');
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'results.sqlite'),'batch artifact');
  }
  mkdirSync(join(root,'backups'));
  writeFileSync(join(root,'backups','retained.sqlite'),'backup');
  writeFileSync(join(root,'supply-trace.sqlite'),'retained supplemental database');
  store.close();
  const run = (action,...args) => spawnSync(process.execPath,[worker,action,root,...args],{encoding:'utf8',env:{...process.env,ORDER_OPS_RECOVERY_DIR:recovery}});
  return {root,path,run};
}

test('previews, deletes and compacts one batch without changing adjacent history or backups', t => {
  const {root,path,run} = createFixture(t);
  const preview = run('preview','target');
  assert.equal(preview.status,0,preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.deepEqual(Object.values(plan.rows),Array(Object.keys(inserts).length).fill(1));
  assert.equal(plan.savedMaterialReviews,1);
  assert.equal(plan.files.files,1);
  const listed = run('list');
  assert.equal(listed.status,0,listed.stderr);
  assert.equal(JSON.parse(listed.stdout).batches.find(batch=>batch.id==='target').resultFileBytes,plan.files.bytes);

  const denied = run('delete','target','previous');
  assert.equal(denied.status,1);
  assert.match(denied.stderr,/CONFIRMATION_REQUIRED/);
  assert.equal(run('delete','../backups','../backups').status,1);
  assert(existsSync(join(root,'batches','target')));

  const applied = run('delete','target','target');
  assert.equal(applied.status,0,applied.stderr);
  assert.equal(JSON.parse(applied.stdout).status,'deleted');
  assert(!existsSync(join(root,'batches','target')));
  assert(existsSync(join(root,'batches','previous')));
  assert(existsSync(join(root,'backups','retained.sqlite')));
  assert(existsSync(join(root,'supply-trace.sqlite')));

  const store = new Store(path);
  try {
    assert.deepEqual(store.list().map(row=>row.id),['previous']);
    assert.equal(store.get('target'),null);
    for (const table of Object.keys(inserts)) {
      assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM '+table).get().count,1,table);
    }
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    store.begin('following',{version:'isolated'});
    assert.equal(store.unified.persistenceContext('following',{}).previous.status,'deleted');
    store.fail('following','isolated');
  } finally {
    store.close();
  }
  const compacted = run('compact','COMPACT');
  assert.equal(compacted.status,0,compacted.stderr);
  const result = JSON.parse(compacted.stdout);
  assert(result.after.bytes < result.before.bytes);
  assert.equal(result.after.reusableBytes,0);
});

test('rejects maintenance during a run and resumes files left after a committed deletion', t => {
  const {root,path,run} = createFixture(t);
  const store = new Store(path);
  store.begin('active',{version:'isolated'});
  store.close();
  const blocked = run('delete','target','target');
  assert.equal(blocked.status,1);
  assert.match(blocked.stderr,/BATCH_RUNNING/);
  assert(existsSync(join(root,'batches','target')));
  const interrupted = new Store(path);
  interrupted.recoverInterrupted();
  interrupted.close();
  assert.equal(run('delete','target','target').status,0);

  const target = join(root,'batches','target');
  mkdirSync(target,{recursive:true});
  writeFileSync(join(target,'partial.ndjson'),'pending');
  const pending = run('list');
  assert.equal(pending.status,0,pending.stderr);
  assert(JSON.parse(pending.stdout).batches.some(row=>row.id==='target'&&row.status==='deleted'&&row.resultFileBytes===7));
  const resumed = run('delete','target','target');
  assert.equal(resumed.status,0,resumed.stderr);
  assert(!existsSync(target));
});
