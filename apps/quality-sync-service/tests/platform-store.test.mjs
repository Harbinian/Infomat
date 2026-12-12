import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMySqlFixture } from './platform-mysql-fixture.mjs';
import { listQinzheQualityFields } from '../qinzhe.mjs';
import { openPlatformStore } from '../platform-store.mjs';

test('拒绝非专库及缺失凭据，诊断信息不包含连接信息',async () => {
  const address = 'test-host.invalid';
  const config = {QUALITY_PLATFORM_MYSQL_HOST:address,QUALITY_PLATFORM_MYSQL_USER:'test_user',
    QUALITY_PLATFORM_MYSQL_DATABASE:'other',QUALITY_PLATFORM_MYSQL_PASSWORD_FILE:join(tmpdir(),randomUUID())};
  const unavailable = error=>error.status===503 && !error.message.includes(address) && !error.message.includes('test_user');
  await assert.rejects(openPlatformStore(config), unavailable);
  await assert.rejects(openPlatformStore({...config,QUALITY_PLATFORM_MYSQL_DATABASE:'quality_sync_platform_test'}),unavailable);
});

test('勤哲目录与实际适配器共享字段定义，并提供独立副本',() => {
  const catalog = listQinzheQualityFields();
  assert.equal(new Set(catalog.map(s=>s.table+'.'+s.field)).size,catalog.length);
  assert.ok(catalog.some(s=>s.table==='单工序检验_主表' && s.op==='工序工时明细主键'));
  assert.equal(catalog.filter(s=>s.field==='零部件号加质量编号').length,1);
  catalog[0].owners.length=0;
  assert.deepEqual(listQinzheQualityFields()[0].owners,['零件编号']);
});

test('MySQL 8.4 专库保存、账号隔离、并发重试与原卷重启回看', {
  skip:process.env.QUALITY_PLATFORM_DOCKER_TEST!=='1',timeout:220000,
},async t => {
  const fixture = await createMySqlFixture(t);
  let store;
  t.after(async () => { if (store) await store.close(); });
  store = await fixture.open();
  assert.deepEqual(await store.health(),{engine:'mysql',ready:true});
  const catalog = await store.catalog();
  assert.deepEqual(catalog.sources.map(s=>s.id),['u8','kfu','qinzhe']);
  assert.equal(catalog.fields.length,listQinzheQualityFields().length+3);
  assert.ok(catalog.fields.some(f=>f.tableName==='dbo.SO_SODetails' && f.fieldName==='cDefine29' && Array.isArray(f.matchFields)));
  assert.ok(catalog.rules.some(r=>r.id==='qinzhe-history'));
  const part = 'SC90000000012';
  const preview = {part,target:'样件-２',queriedAt:'2026-12-11T01:02:03.456Z',status:'preview',
    domains:['u8','kfu','qinzhe'].map(name=>({name,rows:[{before:null,after:'样件-２'}]}))};
  const owner = 'test-workstation/owner';
  assert.deepEqual(await store.listPreviews(part,owner),[]);
  await assert.rejects(store.savePreview({...preview,queriedAt:'invalid'},owner),e=>e.status===400);
  await assert.rejects(store.listPreviews(part,''),e=>e.status===403);
  const [saved, retried] = await Promise.all([store.savePreview(preview,owner),store.savePreview(preview,owner)]);
  assert.deepEqual(saved,retried);
  assert.equal(saved.queriedAt,preview.queriedAt);
  assert.notEqual(saved.id,(await store.savePreview(preview,'test-workstation/other')).id);
  assert.equal(await store.getPreview(part,saved.id,'test-workstation/other'),null);
  assert.equal(await store.getPreview('SC1',saved.id,owner),null);
  assert.deepEqual(await store.listPreviews(part,owner),[saved]);
  await store.close(); store=null;
  await fixture.restart();
  store = await fixture.open();
  assert.deepEqual(await store.catalog(),catalog);
  assert.deepEqual(await store.getPreview(part,saved.id,owner),{...saved,preview});
  assert.deepEqual(await store.savePreview(preview,owner),saved);
});
