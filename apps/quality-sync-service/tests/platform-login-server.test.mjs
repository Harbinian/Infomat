import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createLoginGateway} from '../platform-login-server.mjs';

async function testGateway(t) {
  let clock = 0, attempts = 0, closed = 0;
  const app = createLoginGateway({
    authenticate: req=>req.headers.authorization==='test-peer',
    health:async()=>({ready:true,engine:'mysql'}),
    clock:()=>clock,
    async login(input) {
      attempts++;
      if (input.password!=='synthetic-password') throw new Error('sensitive detail from driver');
      const name=input.username;
      return {app:createServer((_req,res)=>res.end(JSON.stringify({currentUser:name}))),close:()=>{closed++;}};
    },
  });
  app.listen(0,'127.0.0.1'); await once(app,'listening');
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const request=(path,{body,cookie,headers={}}={})=>fetch('http://127.0.0.1:'+app.address().port+path,{
    headers:{authorization:'test-peer',...(cookie && {cookie}),...(body!==undefined && {'content-type':'application/json','x-requested-with':'quality-sync'}),...headers},
    method:body===undefined?'GET':'POST',body:typeof body==='string'?body:JSON.stringify(body),
  });
  return {request,attempts:()=>attempts,closed:()=>closed,advance:ms=>{clock+=ms;}};
}
const body={username:'local-test',password:'synthetic-password'};
test('业务接口要求 SQL 登录，登录和退出轮换会话并保持网关身份校验',async t=>{
  const {request,attempts} = await testGateway(t);
  assert.deepEqual(await (await request('/api/status')).json(),{authRequired:true,authenticated:false});
  assert.match(await (await request('/transfer.html')).text(),/登录质量编号工作台/);
  for (const url of ['/api/lookup','/api/platform/catalog','/api/platform/evidence/example','/api/platform/execute',
    '/api/platform/transfer-occupied','/api/platform/transfer-preview','/api/platform/transfer-execute','/transfer.js'])
    assert.equal((await request(url)).status,401);
  assert.equal((await request('/api/login',{body,headers:{origin:'http://unrelated.invalid'}})).status,403);
  assert.equal((await request('/api/login',{body,headers:{authorization:'untrusted'}})).status,401);
  const invalid=await request('/api/login',{body:{...body,password:'wrong'}});
  assert.equal(invalid.status,401);
  assert.doesNotMatch(await invalid.text(),/sensitive detail|wrong/);
  assert.equal((await request('/api/login',{body:'{"username":"a","password":"wrong","username":"b"}'})).status,400);
  assert.equal(attempts(),1);
  const response=await request('/api/login',{body});
  const header=response.headers.get('set-cookie');
  assert.match(header,/HttpOnly/);assert.match(header,/SameSite=Strict/);assert.equal(response.status,200);
  const cookie=header.split(';')[0];
  const transferPage=await (await request('/transfer.html',{cookie})).text();
  assert.match(transferPage,/<h1>转入订单改号<\/h1>/);
  assert.match(transferPage,/src="\/transfer\.js"/);
  assert.deepEqual(await (await request('/api/platform/catalog',{cookie})).json(),{currentUser:'local-test'});
  const second=await request('/api/login',{body:{...body,username:'different-user'},cookie});
  const other=second.headers.get('set-cookie').split(';')[0];
  assert.notEqual(other,cookie);
  assert.equal((await request('/api/platform/catalog',{cookie})).status,401);
  assert.equal((await request('/api/platform/catalog',{cookie:other,headers:{authorization:'untrusted'}})).status,401);
  assert.equal((await request('/api/logout',{cookie:other,body:{}})).status,200);
  assert.equal((await request('/api/platform/catalog',{cookie:other})).status,401);
});
test('会话空闲到期和重复登录失败在读写入口之前处理',async t=>{
  const {request,advance,attempts} = await testGateway(t);
  const logged=await request('/api/login',{body});
  const cookie=logged.headers.get('set-cookie').split(';')[0];
  advance(30*60*1000+1);
  assert.equal((await request('/api/platform/execute',{cookie,body:{}})).status,401);
  for(let i=0;i<6;i++) assert.equal((await request('/api/login',{body:{...body,password:'invalid'}})).status,401);
  assert.equal((await request('/api/login',{body})).status,429);
  assert.equal(attempts(),7);
  advance(61000);
  assert.equal((await request('/api/login',{body})).status,200);
});
