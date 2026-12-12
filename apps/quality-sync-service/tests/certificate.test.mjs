import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createWorkflow, systems } from '../workflow.mjs';
import { checkCertificates,decodePng } from '../certificate.mjs';

// Synthetic, independently encoded QR images for the SC model and model 180.
const fixtures={
  "left": "iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAAAAAB0L9x7AAABN0lEQVR42u2bUa7DIAwE2ar3v/L2N0IYTKqnV5Php2kI0ki7MbZR5Pb/49WAAAIIIIAAAggggAACiIMh3tGEJot8mffleSfWIUddT0QaauCLnXXIUdsTvZbu7vvym12HHPU9sRozXyDH8zyhZBxAjrM84c377YZPkKOOJ7SYc5BXCDkqQ+ibuM/e8ez+hCfxoY8do7pD9CeOyicU/NfAK5E3jBzlPRHFgFke0W7WpchRI5/IvN+zeLDjFeSok2NqkA9E5xqzvWLlL+Sok094cO2N3kXmbAQ56tYdveYO3v+dc1LkqB0nZjXqKpdAjrNqUSU9MqtJhRxHeSKTf7ZFj4L+xDM8MYoNTngDOep7Yqc/4Rt+QI5ansjUDErsHStvIMdPQYhvA4EAAggggAACCCCAAAKIPx4f1IFcG1ekh+4AAAAASUVORK5CYII=",
  "old": "iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAAAAAB0L9x7AAABM0lEQVR42u2aQQrDMAwEs6X//7J6KgRjK2vn0MqZnAqJYGC2smJHcfz+eh1AAAEEEEAAAQQQQAABxMYQ79ENJUVxeqb97dSho2YmRg6V5MGpQ0ftTLQuW+/fLMREHTrqZyLLyqhPoOOZmYhkLUHH3pkIc02RWYeO2pmQkRct1KHjryF09wxMi70BHfUyIbMvtHNFNHsVYcwa6KixdjiurzLj5AEdNfvE1X+/d28mF+io996ROT/7jk5fcXKBjlozppI5Qsla08sFOvZ+79BCNugTtdcO53wzkvXl6owUHTXniTD6Q8/97J4FOmrNmCO/7tzAPLFfJpzMRDKX0ieel4leLs59gz2rPfcn7jzjfGOBjjqZkJkFdWaNmJg10bHH/gQ6gAACCCCAAAIIIIAAAgjz+gDI4GASdrgkVgAAAABJRU5ErkJggg==",
  "new": "iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAAAAAB0L9x7AAABL0lEQVR42u2Zyw7DMAgEQ9X//+XtqRcLbOweKvDkklQx0ki75RXT8//r9QABBBBAAAEEEEAAAQQQjSHe0QubBGk4p+GeiUOOep6INLTBC7txyFHbE6OWmpzRQRxy1PTEKocokTeQ4w5PGHJc64nMf1+HcchRzxOW8ILXcxpyVIaw0x7gl/4BOWrvJxTkAAXzRfRbyNGqx5Tz/PXJuK+K7shRv3bYpH/Qxn4iM6siR81+ItI0ygVeHUGOPp6woDeIakWUb8gT/eeOnT0EtaPP3DHrOaP6YIv+Aznqzh1K5Aclew7k6DOLWsIj4z7Tm1/5Vt5rP/Ek84UFZ8gTd3jC+9ahxV4DOXp4YrXT8nyR9QJy1POEHfrF8wg7q/77CeQAAggggAACCCCAAAIIIJLXB3dsVRYiDhvJAAAAAElFTkSuQmCC",
  "other": "iVBORw0KGgoAAAANSUhEUgAAAIQAAACECAAAAAB0L9x7AAABKUlEQVR42u2ZywoCQQwEt8X//+V4EmQgjxkPmmztSXADBd0knazs+v3zuIAAAggggAACCCCAAAKIwRBP7w8FRfbxzvq7UoccPT3haajAD5U65OjtiVXLVfe3F2yjDjn6eyLyitcnkOOenrBgliDHbE9YcaaoWIccvT2hgl90UIccfw2hb7+B6bA3IEc/T6jYF9ZcYcutwgpZAzn65ols1zDHQ+yic2aHir0hyhb0iZm7qC2zwcsR3p078wVy9OoT3vzwdM+8hBxz9w45+TK6X9Anes+One+iWY9Ajjl5wgrzJLtZGXKMy5gK9tIsc17kibF7x2nWEH3idp7w9oodPyBHP0/s7qonPQM5+nhCG73CEh+QJ+bfJ5ADCCCAAAIIIIAAAggggCg+L/eQWhGTMVyBAAAAAElFTkSuQmCC"
};
const image=key=>Buffer.from(fixtures[key],'base64');
const cert={id:'10.1/unit',templateId:'10.1',part:'SC90000000012',rcId:'unit',component:'DRAW-2',quality:'OLD'};
test('check source pixels, instance, part and component; retain four literal spaces',async()=>{
  assert.equal(decodePng(image('new')),'DRAW-2    NEW');
  let actual={rcId:'unit',part:cert.part,image:image('new'),leftImage:image('left')};
  const read={read:async()=>actual};
  const verify=async()=>(await checkCertificates([cert],read,'NEW'))[0];
  assert.equal((await verify()).verified,true);
  actual.image=image('old');assert.equal((await verify()).quality,'OLD');
  actual.image=image('other');assert.equal((await verify()).read,false);
  actual.image=image('new');actual.leftImage=image('other');assert.equal((await verify()).read,false);
  actual.leftImage=image('left');actual.rcId='other';assert.equal((await verify()).verified,false);
});
test('after commit an active certificate keeps the operation pending until the source image reads the new number',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'qs-cert-'));let source=image('old');
  const values=['OLD','OLD','OLD'];let writes=0;
  const read={read:async c=>({part:c.part,rcId:c.rcId,image:source,leftImage:image('left')})};
  const adapters=systems.map((name,i)=>({name,async inspect(){return {
    rows:[{id:name,label:name,value:values[i],sourceKey:'333/7001/7102'}],issues:[],
    certificates:name==='qinzhe'?[{...cert,quality:values[i]}]:[]};},
    async apply(p,target){writes++;values[i]=target;return this.inspect();}}));
  const open=(reader,writeEnabled)=>createWorkflow({directory:dir,adapters,operator:'test',dataset:'test',writeEnabled,certificateReader:reader});
  let flow=open(null,true);t.after(()=>{flow.close();rmSync(dir,{force:true,recursive:true});});
  assert.equal((await flow.preview(cert.part,'NEW')).status,'blocked');
  flow.close();flow=open(read,true);
  const p=await flow.preview(cert.part,'NEW');assert.equal(p.status,'preview');assert.equal(p.certificateChecks[0].quality,'OLD');
  const incomplete=await flow.execute(p.id);assert.equal(incomplete.status,'certificate_pending');
  assert.equal(incomplete.certificateChecks[0].verified,false);assert.deepEqual(values,['NEW','NEW','NEW']);
  flow.close();flow=open(read,false);
  assert.equal((await flow.execute(p.id)).status,'certificate_pending');
  source=image('new');const done=await flow.execute(p.id);
  assert.equal(done.status,'complete');assert.equal(done.certificateChecks[0].quality,'NEW');
  assert.equal(writes,3);assert.ok(flow.detail(done.id).events.some(e=>e.status==='certificate_pending'));
});

function activeCertificate(rcId) {
  return {
    ...cert, id: '10.1/' + rcId, rcId, rowNo: '1', label: '产品合格证',
    ordinaryFieldId: 2066, qualityFieldId: 4066,
    ordinaryPictureId: rcId + '-left', qualityPictureId: rcId + '-right',
  };
}

function multiCertificateFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'qs-two-certificates-'));
  const state = {
    values: ['OLD', 'OLD', 'OLD'],
    certificates: ['first', 'second'].map(activeCertificate),
    pictures: new Map([['first', 'new'], ['second', 'old']]),
    writes: [], reads: [], pictureReads: [], unavailable: null, duringFinalImage: null,
  };
  const adapters = systems.map((name, index) => ({
    name,
    async inspect() {
      if (state.unavailable === name) throw new Error('测试域暂时不可读');
      return {
        rows: [{id:name,label:name,value:state.values[index],sourceKey:'333/7001/7102'}],
        issues: [],
        certificates: name === 'qinzhe'
          ? state.certificates.map(item => ({...item, quality:state.values[index]})) : [],
      };
    },
    async apply(_part, target) {
      state.writes.push(name);
      state.values[index] = target;
      return this.inspect();
    },
  }));
  const certificateReader = {async read(item) {
    const picture = state.pictures.get(item.rcId);
    const pixels = Buffer.isBuffer(picture) ? picture : image(picture);
    state.reads.push(item.rcId);
    state.pictureReads.push(item.qualityPictureId);
    if (item.rcId === 'second' && state.values.every(value => value === 'NEW') && state.duringFinalImage) {
      const change = state.duringFinalImage;
      state.duringFinalImage = null;
      change();
    }
    return {part:item.part, rcId:item.rcId, image:pixels, leftImage:image('left')};
  }};
  const open = writeEnabled => createWorkflow({directory, adapters, certificateReader, writeEnabled,
    operator:'test', dataset:'multi-certificate-test'});
  let flow = open(true);
  t.after(() => { flow.close(); rmSync(directory, {recursive:true,force:true}); });
  return {
    state,
    get flow() { return flow; },
    reopenReadOnly() { flow.close(); flow=open(false); },
  };
}

test('同件两张活动证书须各自扫到新号，重启后只读补验不重复写三库', async t => {
  const fixture = multiCertificateFixture(t);
  const {state} = fixture;
  const plan = await fixture.flow.preview(cert.part,'NEW');
  const pending = await fixture.flow.execute(plan.id);
  assert.equal(pending.status,'certificate_pending');
  assert.deepEqual(pending.certificateChecks.map(c => [c.rcId,c.quality,c.verified]),[
    ['first','NEW',true], ['second','OLD',false],
  ]);
  assert.deepEqual(state.writes,systems);
  fixture.reopenReadOnly();
  state.pictures.set('second','new');
  state.reads.length=0;
  const done = await fixture.flow.execute(plan.id);
  assert.equal(done.status,'complete');
  assert.deepEqual(new Set(state.reads),new Set(['first','second']));
  assert.ok(done.certificateChecks.every(check => check.verified));
  assert.deepEqual(state.writes,systems);
});

for (const change of ['U8原值被外部改动','新增一张活动证书']) {
  test('最后一张证扫码期间'+change+'时不能完成',async t => {
    const {flow,state} = multiCertificateFixture(t);
    state.pictures.set('second','new');
    const plan = await flow.preview(cert.part,'NEW');
    let changed=false;
    state.duringFinalImage=()=>{
      changed=true;
      if (change==='U8原值被外部改动') state.values[0]='EXTERNAL';
      else {
        state.certificates.push(activeCertificate('third'));
        state.pictures.set('third','old');
      }
    };
    const result = await flow.execute(plan.id);
    assert.equal(changed,true);
    assert.notEqual(result.status,'complete');
    assert.equal(flow.get(plan.id).verifiedAt,undefined);
    assert.deepEqual(state.writes,systems);
  });
}

test('读第二张证时第一张的图片引用被替换，须用新引用重读后才完成',async t => {
  const fixture = multiCertificateFixture(t);
  const {state} = fixture;
  state.pictures.set('second','new');
  const plan=await fixture.flow.preview(cert.part,'NEW');
  state.duringFinalImage=()=>{ state.certificates[0].qualityPictureId='first-replacement'; };
  const stale=await fixture.flow.execute(plan.id);
  assert.equal(stale.status,'certificate_pending');
  fixture.reopenReadOnly();
  state.reads.length=0;
  state.pictureReads.length=0;
  const done=await fixture.flow.execute(plan.id);
  assert.equal(done.status,'complete');
  assert.ok(state.reads.includes('first'));
  assert.ok(state.pictureReads.includes('first-replacement'));
  assert.deepEqual(state.writes,systems);
});

for (const kind of ['旧质量编号','同号重新编码']) {
  test('末次核验同一图片编号下首证变为'+kind+'时保留待核验，再次只读扫码可办结',async t=>{
    const fixture=multiCertificateFixture(t);
    const {state}=fixture;
    const alternate=kind==='旧质量编号' ? image('old') :
      PNG.sync.write(PNG.sync.read(image('new')), {colorType:6,deflateLevel:0});
    assert.notDeepEqual(alternate,image('new'));
    state.pictures.set('second','new');
    const plan=await fixture.flow.preview(cert.part,'NEW');
    state.duringFinalImage=()=>{state.pictures.set('first',alternate);};
    const changed=await fixture.flow.execute(plan.id);
    assert.equal(changed.status,'certificate_pending');
    assert.equal(changed.verifiedAt,undefined);
    assert.ok(changed.sqlVerifiedAt);
    const [first,second]=changed.certificateChecks;
    assert.equal(first.rcId,'first');
    assert.equal(first.quality,kind==='旧质量编号'?'OLD':'NEW');
    assert.equal(first.verified,false);
    if (kind==='同号重新编码') assert.match(first.message,/图片内容已变化/);
    assert.ok(second.verified);
    assert.deepEqual(state.writes,systems);
    fixture.reopenReadOnly();
    state.pictures.set('first','new');
    state.reads.length=0;
    const done=await fixture.flow.execute(plan.id);
    assert.equal(done.status,'complete');
    assert.deepEqual(state.reads,['first','second','first','second']);
    assert.deepEqual(state.writes,systems);
  });
}

test('只读补验时域连接失败，恢复完成后不保留该域的失败状态',async t => {
  const fixture=multiCertificateFixture(t);
  const {state}=fixture;
  const plan=await fixture.flow.preview(cert.part,'NEW');
  assert.equal((await fixture.flow.execute(plan.id)).status,'certificate_pending');
  fixture.reopenReadOnly();
  state.unavailable='kfu';
  const lost=await fixture.flow.execute(plan.id);
  assert.notEqual(lost.status,'complete');
  assert.ok(lost.domains.find(domain=>domain.name==='kfu').error);
  state.unavailable=null;
  state.pictures.set('second','new');
  const done=await fixture.flow.execute(plan.id);
  assert.equal(done.status,'complete');
  assert.ok(done.domains.every(domain=>domain.status==='complete' && !domain.error));
  assert.deepEqual(state.writes,systems);
});

for (const unavailable of ['kfu','qinzhe']) {
  test('最后一张合格证扫码后 '+unavailable+' 暂不可读，原单能只读重试', async t => {
    const fixture=multiCertificateFixture(t);
    const {state}=fixture;
    state.pictures.set('second','new');
    const plan=await fixture.flow.preview(cert.part,'NEW');
    state.duringFinalImage=()=>{state.unavailable=unavailable;};
    const interrupted=await fixture.flow.execute(plan.id);
    assert.equal(interrupted.status,'partial');
    assert.ok(interrupted.sqlVerifiedAt);
    assert.equal(interrupted.verifiedAt,undefined);
    assert.deepEqual(interrupted.domains.map(d=>d.status),systems.map(name=>name===unavailable?'failed':'complete'));
    assert.match(interrupted.domains.find(d=>d.name===unavailable).error,/暂时不可读/);
    fixture.reopenReadOnly();
    state.unavailable=null;
    const resumed=await fixture.flow.execute(plan.id);
    assert.equal(resumed.status,'complete');
    assert.ok(resumed.domains.every(d=>d.status==='complete' && !d.error));
    assert.deepEqual(resumed.domains.map(d=>d.confirmedAt),interrupted.domains.map(d=>d.confirmedAt));
    assert.deepEqual(state.writes,systems);
  });
}
