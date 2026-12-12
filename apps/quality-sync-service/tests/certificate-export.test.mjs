import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkCertificateExport } from '../scripts/check-certificate-export.mjs';

const ordinary='P20261123000335.png', combined='P20261123000336.png';
const instance='rc20261123013179';
const location={instance,part:'SC90000000012',component:'outline-1',quality:'JOINT-CERT',traceQuality:'JOINT-CERT',
  fieldId:'4066',storedFileName:'P_'+instance+'_'+combined,ordinaryFileName:'P_'+instance+'_'+ordinary};

async function setup(t) {
  const root=await mkdtemp(path.join(await realpath(tmpdir()),'qs-export-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=path.join(root,'原生导出');
  const locator=path.join(root,'定位.jsonl');
  await mkdir(directory);
  const raster=async (source,name)=>{
    const image=await readFile(new URL('./fixtures/'+source+'.png',import.meta.url));
    await writeFile(path.join(directory,name),image);
  };
  await Promise.all([writeFile(locator,JSON.stringify(location)+'\n'),raster('joint-current',combined),raster('joint-left',ordinary)]);
  return {directory,locator,root,raster,check:()=>checkCertificateExport(directory,locator),
    useRow:row=>writeFile(locator,JSON.stringify(row)+'\n')};
}

test('从 SQL 定位的两份导出 PNG 解码，忽略其他文件并保留全部源字节',async t=>{
  const f=await setup(t);
  const right=path.join(f.directory,combined);
  const original=await readFile(right);
  await writeFile(path.join(f.directory,'另一个零件.png'),'不是本证书字段对应的图');
  const r=await f.check();
  assert.equal(r.verified,true);
  assert.equal(r.observedQuality,'JOINT-CERT');
  assert.equal(r.ordinaryPart,location.part);
  assert.equal(r.operationStatusUpdated,false);
  assert.deepEqual(r.images.map(i=>i.fileName),[combined,ordinary]);
  assert.ok(r.images.every(i=>/^[0-9a-f]{64}$/u.test(i.sha256)));
  assert.deepEqual(await readFile(right),original);
  const {ordinaryFileName,...onlyRight}=location;
  await f.useRow(onlyRight);
  const single=await f.check();
  assert.ok(single.verified && single.images.length===1);
  assert.equal(single.images[0].observedWrittenAt,r.images[0].observedWrittenAt);
});

test('每张图分别报告实际创建与改写时间中较晚者，旧文件仍可用于只读核对',async t=>{
  const f=await setup(t);
  const right=path.join(f.directory,combined), left=path.join(f.directory,ordinary);
  const old = new Date('2000-01-01T00:00:00.000Z');
  const newer = new Date(Date.now()+60_000);
  await utimes(right,old,old);
  await utimes(left,newer,newer);
  const stats=await Promise.all([right,left].map(file=>stat(file,{bigint:true})));
  const r=await f.check();
  assert.ok(r.verified);
  assert.deepEqual(r.images.map(i=>i.observedWrittenAt),stats.map(s=>
    new Date(Math.max(s.mtime.getTime(),s.birthtimeNs===0n ? -Infinity : s.birthtime.getTime())).toISOString()));
  assert.ok(r.images[0].observedWrittenAt<r.images[1].observedWrittenAt);
  assert.equal(Object.hasOwn(r,'imageBytes'),false);
});

test('支持短实例号及图片号，逐字校验实例前缀，并比对可选 SQL PicNo',async t=>{
  const f=await setup(t);
  const short={...location,instance:'RC07052500283',storedFileName:'P_RC07052500283_P26.png',
    ordinaryFileName:'P_RC07052500283_P9.png',qualityPictureId:'P26',ordinaryPictureId:'P9'};
  await f.raster('joint-current','P26.png');
  await f.raster('joint-left','P9.png');
  await f.useRow(short);
  assert.equal((await f.check()).verified,true);
  for (const wrong of [{storedFileName:'P_rc07052500283_P26.png'},{ordinaryPictureId:'P26'},{qualityPictureId:'P11'}]) {
    await f.useRow({...short,...wrong});
    await assert.rejects(f.check);
  }
});

test('新鲜度取决于导出当时的实图，旧质量号和错误的普通码不能通过',async t=>{
  const f=await setup(t);
  await f.raster('joint-old',combined);
  const stale=await f.check();
  assert.equal(stale.verified,false);
  assert.equal(stale.observedQuality,'JOINT-2');
  await f.raster('joint-current',combined);
  await f.raster('joint-current',ordinary);
  const wrongPart=await f.check();
  assert.equal(wrongPart.verified,false);
  assert.match(wrongPart.message,/普通零件码/);
});

test('拒绝多条定位、缺字段、不同实例或错列、穿越及双码复用一张图',async t=>{
  const f=await setup(t);
  await writeFile(f.locator,[location,location].map(x=>JSON.stringify(x)).join('\n'));
  await assert.rejects(f.check,/恰好包含一条/);
  await writeFile(f.locator,JSON.stringify(location).replace('{','{"fieldId":"2066",'));
  await assert.rejects(f.check,/重复的字段/);
  for (const change of [{fieldId:2066},{traceQuality:'OTHER'},{instance:''},{component:null},
    {ordinaryFileName:null},{storedFileName:'../'+location.storedFileName},
    {storedFileName:'P_rc20261123013178_'+combined},{ordinaryFileName:location.storedFileName}]) {
    await f.useRow({...location,...change});
    await assert.rejects(f.check);
  }
  await assert.rejects(checkCertificateExport(f.directory+'/../原生导出',f.locator),/上级目录/);
  await assert.rejects(checkCertificateExport('\\\\other-machine\\share',f.locator),/网络地址/);
});

test('只在指定目录直接找已定位图片，拒绝超限文件及目录联接',async t=>{
  const f=await setup(t);
  await rm(path.join(f.directory,ordinary));
  await mkdir(path.join(f.directory,'另一份导出'));
  await f.raster('joint-left',path.join('另一份导出',ordinary));
  await assert.rejects(f.check,/缺少/);
  await f.raster('joint-left',ordinary);
  const linked=path.join(f.root,'链接导出');
  await symlink(f.directory,linked,process.platform==='win32'?'junction':'dir');
  await assert.rejects(checkCertificateExport(linked,f.locator),/符号链接|目录联接/);
  const right=await open(path.join(f.directory,combined),'r+');
  try { await right.truncate(8*1024*1024+1); } finally {await right.close();}
  await assert.rejects(f.check,/大小/);
});
