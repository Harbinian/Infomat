import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createCertificateReader } from '../esweb-certificate.mjs';

const main = '产品制造大纲流转卡_主表', trace = '产品制造大纲流转卡临时追溯标识_主表';
const certificate = { templateId:'10.1', rcId:'rc-lab', part:'SC90000000012', component:'LAB-DRAWING', quality:'LAB-Q' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const hash = str => createHash('md5').update(str).digest('hex');
const record = () => ({pageNo:1,total:1,errcode:0,records:[{rcId:certificate.rcId,dts:[
  {dtName:main,datas:[{flds:[{fldName:'零件编号',value:certificate.part},{fldName:'制造大纲编号',value:certificate.component},
    {fldName:'类别质量编号',value:certificate.quality}]}]},
  {dtName:trace,datas:[{flds:[{fldName:'零件编号',value:certificate.part},{fldName:'二维码',value:png},
    {fldName:'零部件号加质量编号二维码',value:png}]}]}]}]});
const indexResponse = (ids = [certificate.rcId], pageNo = 0) => ({
  errcode: 0, total: ids.length, pageNo,
  records: ids.map(rcId => ({ rcId, dts: [
    { dtName: main, datas: [{ flds: [{ fldName: '零件编号', value: certificate.part }] }] }
  ] }))
});
const conditions = [
  { dtName: main, fldName: '零件编号', value: certificate.part, op: '=' },
  { dtName: main, fldName: '制造大纲编号', value: certificate.component, op: '=' }
];
const indexFields = main + '.零件编号';
const imageFields = [indexFields, main + '.制造大纲编号', main + '.类别质量编号',
  trace + '.零件编号', trace + '.二维码', trace + '.零部件号加质量编号二维码'];
let server, env, response, asks, tokens, redirected;
before(async () => {
  server = http.createServer(async (req,res) => {
    const url = new URL(req.url,'http://127.0.0.1');
    if (url.pathname === '/ESWeb/api/GetToken' && req.method === 'GET') {
      ++tokens;
      assert.equal(url.searchParams.get('Sign'), hash('lab-key'+url.searchParams.get('Timestamp')+'lab-secret'));
      res.end(JSON.stringify({errcode:0,access_token:'local-token-'+tokens,expires_in:7200})); return;
    }
    if (url.pathname !== '/ESWeb/api/GetReportData' || req.method !== 'POST') { ++redirected; res.end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    asks.push(JSON.parse(Buffer.concat(chunks)));
    assert.equal(req.headers.sign, hash('lab-key'+'lab-secret'+req.headers.esserver_access_token+req.headers.timestamp));
    response(res, asks.at(-1));
  });
  await new Promise((ok,fail) => { server.once('error',fail); server.listen(0,'127.0.0.1',ok); });
  env = {QUALITY_SYNC_MODE:'isolated',QUALITY_SYNC_ESWEB_BASE_URL:'http://127.0.0.1:'+server.address().port+'/ESWeb',
    QUALITY_SYNC_ESWEB_APP_KEY:'lab-key',QUALITY_SYNC_ESWEB_APP_SECRET:'lab-secret'};
});
after(async () => { await new Promise(ok => server.close(ok)); });
function setup(reply) {
  asks=[]; tokens=0; redirected=0;
  response=reply;
  return createCertificateReader(env);
}
function setupPages(index = indexResponse(), detail = record()) {
  return setup((res, request) => res.end(JSON.stringify(request.outerFields === indexFields ? index : detail)));
}
function assertPageRequests(index, detail, page) {
  for (const request of [index,detail]) {
    assert.equal(request.rtName,'产品制造大纲流转卡');
    assert.deepEqual(request.cond,conditions);
  }
  assert.equal(index.pageNo,1);
  assert.equal(index.pageSize,100);
  assert.equal(index.outerFields,indexFields);
  assert.equal(detail.pageNo,page);
  assert.equal(detail.pageSize,1);
  assert.deepEqual(detail.outerFields.split(',').sort(),[...imageFields].sort());
}

test('固定路由先查完整的单字段实例索引，再读目标实例的六个字段，凭证可复用', async () => {
  const reader=setupPages();
  const result=await reader.read(certificate);
  assert.equal(result.part,certificate.part);
  assert.equal(result.rcId,certificate.rcId);
  assert.deepEqual(result.image,Buffer.from(png,'base64'));
  assert.deepEqual(result.leftImage,result.image);
  await reader.read(certificate);
  assert.equal(tokens,1);
  assert.equal(asks.length,4);
  assertPageRequests(asks[0],asks[1],1);
  assertPageRequests(asks[2],asks[3],1);
  assert.equal(redirected,0);
});

test('同件同大纲两张卡时只取第二张卡的码图，兼容索引返回页号 0 或 1', async () => {
  const ids = ['rc-first',certificate.rcId];
  for (const pageNo of [0,1]) {
    const index = indexResponse(ids,pageNo);
    const detail = { ...record(), pageNo: 2, total: 2 };
    const reader = setup((res,request) => {
      // The first instance has no image fixture. A request for its page must fail.
      const data = request.outerFields === indexFields ? index : request.pageNo === 2 ? detail : { errcode: 400 };
      res.end(JSON.stringify(data));
    });
    const image = await reader.read(certificate);
    assert.equal(image.rcId,certificate.rcId);
    assert.deepEqual(image.image,Buffer.from(png,'base64'));
    assert.equal(asks.length,2);
    assertPageRequests(asks[0],asks[1],2);
  }
});

test('实例索引重复、标识丢失、目标不在索引或响应不完整时，不发出码图请求', async () => {
  for (const index of [
    indexResponse([certificate.rcId,certificate.rcId]),
    indexResponse(['other','other',certificate.rcId]),
    indexResponse([null,certificate.rcId]),
    indexResponse(['other']),
    { ...indexResponse(), total: 2 },
    { ...indexResponse(), records: [] },
    { ...indexResponse(), pageNo: 2 }
  ]) {
    const reader = setupPages(index);
    await assert.rejects(reader.read(certificate),/未取得证书图像/);
    assert.deepEqual(asks.map(req => req.pageNo),[1]);
  }
});

test('读取目标页时拒绝顺序、总数、页号或返回行数变化', async () => {
  const index = indexResponse(['rc-first',certificate.rcId]);
  for (const mutate of [
    data=>{data.records[0].rcId='rc-first';},
    data=>{data.total=3;},
    data=>{data.pageNo=1;},
    data=>{data.records.push(data.records[0]);},
    data=>{data.records=[];}
  ]) {
    const data = { ...record(), pageNo: 2, total: 2 };
    mutate(data);
    const reader = setupPages(index,data);
    await assert.rejects(reader.read(certificate),/未取得证书图像/);
    assert.deepEqual(asks.map(req => req.pageNo),[1,2]);
  }
});

test('五万个同范围实例逐页核对，索引合计超过单次响应上限也能精确取最后一张图', async () => {
  const total = 50_000;
  const reader = setup((res, request) => {
    if (request.outerFields !== indexFields) {
      res.end(JSON.stringify({...record(), pageNo:request.pageNo, total})); return;
    }
    const start = (request.pageNo - 1) * request.pageSize;
    const ids = Array.from({length:Math.min(request.pageSize,total-start)}, (_,i) =>
      start+i === total-1 ? certificate.rcId : 'rc' + String(start+i).padStart(12, '0'));
    res.end(JSON.stringify({...indexResponse(ids,request.pageNo), total}));
  });
  const result = await reader.read(certificate);
  assert.equal(result.rcId,certificate.rcId);
  assert.deepEqual(result.image,Buffer.from(png,'base64'));
  assert.equal(asks.length,501);
  assert.ok(asks.slice(0,-1).every((req,i)=>req.pageNo===i+1 && req.pageSize===100 && req.outerFields===indexFields));
  assert.equal(asks.at(-1).pageNo,total);
  assert.equal(asks.at(-1).pageSize,1);
});

test('服务器缩小首页容量时沿用实际每页行数，即使已找到目标仍核对末页', async () => {
  const ids=['rc-1',certificate.rcId,'rc-3','rc-4','rc-5'];
  const reader=setup((res,req)=>{
    if (req.outerFields !== indexFields) {
      res.end(JSON.stringify({...record(),pageNo:2,total:ids.length})); return;
    }
    const size=Math.min(2,req.pageSize);
    const start=(req.pageNo-1)*size;
    res.end(JSON.stringify({...indexResponse(ids.slice(start,start+size),req.pageNo),total:ids.length}));
  });
  assert.equal((await reader.read(certificate)).rcId,certificate.rcId);
  assert.deepEqual(asks.map(q=>[q.pageNo,q.pageSize]),[[1,100],[2,2],[3,2],[2,1]]);
});

test('跨页重复、漏页、数量变化与超出预算的索引均不能进入取图步骤', async () => {
  const first={...indexResponse([certificate.rcId,'rc-2'],1),total:5};
  const second={...indexResponse(['rc-3','rc-4'],2),total:5};
  for (const invalid of [
    {...second,records:indexResponse(['rc-2','rc-4']).records},
    {...second,records:indexResponse(['rc-3']).records},
    {...second,records:indexResponse(['rc-3','rc-4','rc-5']).records},
    {...second,total:4}, {...second,pageNo:3},
  ]) {
    const reader=setup((res,req)=>res.end(JSON.stringify(req.pageNo===1?first:invalid)));
    await assert.rejects(reader.read(certificate),/未取得证书图像/);
    assert.deepEqual(asks.map(q=>q.pageNo),[1,2]);
    assert.ok(asks.every(q=>q.outerFields===indexFields));
  }
  const oversized=setupPages({...first,total:1_000_000});
  await assert.rejects(oversized.read(certificate),/页数上限/);
  assert.equal(asks.length,1);
});

test('占位文件标识、错误实例、质量变化或明细重复均无法冒充目标码图',async()=>{
  for (const mutate of [
    data=>{data.records[0].dts[1].datas[0].flds[2].value='file-reference';},
    data=>{data.records[0].rcId='rc-another';},
    data=>{data.total=2;}, data=>{data.records[0].dts[0].datas[0].flds[2].value='OTHER';},
    data=>{data.records[0].dts[1].datas.push(data.records[0].dts[1].datas[0]);},
    data=>{data.records[0].dts[1].datas[0].flds.pop();},
    data=>{data.records[0].dts[1].datas[0].flds[0].value='SC90000000013';},
  ]) {
    const data=record(); mutate(data);
    const reader=setupPages(indexResponse(),data);
    await assert.rejects(reader.read(certificate),/未取得证书图像/);
  }
});

test('服务只返回右码像素时，读取器如实省略左码',async()=>{
  const data=record();
  data.records[0].dts[1].datas[0].flds.splice(1,1);
  const reader=setupPages(indexResponse(),data);
  const image=await reader.read(certificate);
  assert.deepEqual(image.image,Buffer.from(png,'base64'));
  assert.equal(image.leftImage,undefined);
});

test('只重试已过期凭证，拒绝重定向和超大响应',async()=>{
  let count=0;
  const reader=setup((res,request)=>res.end(JSON.stringify(++count===1?{errcode:105}:request.outerFields===indexFields?indexResponse():record())));
  await reader.read(certificate);
  assert.equal(tokens,2);
  const redirect=setup(res=>{res.writeHead(302,{Location:'/untrusted'});res.end();});
  await assert.rejects(redirect.read(certificate),/未取得证书图像/);
  assert.equal(redirected,0);
  const oversized=setup(res=>{res.writeHead(200,{'Content-Length':'9000000'});res.end();});
  await assert.rejects(oversized.read(certificate),/未取得证书图像/);
});

test('禁用未配置的读取器，拒绝部分配置和不安全地址',()=>{
  assert.equal(createCertificateReader({}),null);
  assert.throws(()=>createCertificateReader({QUALITY_SYNC_ESWEB_BASE_URL:'https://example.test'}));
  for(const url of ['http://example.test/ESWeb','https://username@example.test/ESWeb','https://example.test/ESWeb?token=x']) {
    assert.throws(()=>createCertificateReader({...env,QUALITY_SYNC_ESWEB_BASE_URL:url}));
  }
  assert.throws(()=>createCertificateReader({...env,QUALITY_SYNC_MODE:'sqlserver'}));
});
