import test from 'node:test';
import assert from 'node:assert/strict';
import { platformSourceSettings, verifySourceIdentity } from '../scripts/platform-source-login.mjs';
import { createScopedWriteAdapters, platformPermissionCache } from '../sqlserver.mjs';

const part = 'SC42';
const settings = {actor:'S-1-5-1001',mesServer:'192.0.2.20',mesPort:1433};
const credentials = {username:'fixtureLogin',password:'main-fixture',qinzheUsername:'separateFixture',qinzhePassword:'mes-fixture'};

function mockLogin(failAt) {
  const connections = [], closed = [];
  return {connections,closed,loadDriver:async () => ({
    ConnectionPool:class {
      constructor(config) { this.config = config; connections.push(config); }
      async connect() {
        if (this.config.database === failAt) throw Object.assign(new Error('fixture-private-driver-message'),{code:'ELOGIN'});
      }
      request() {
        return {query:async sql=>{
          assert.match(sql,/^SELECT DB_NAME\(\)/);
          assert.match(sql,/ORIGINAL_LOGIN\(\)/);
          assert.match(sql,/SUSER_SID\(\)/);
          const {database,user} = this.config;
          return {recordset:[{databaseName:database,loginName:user,currentName:user,loginSid:database==='CXSYSYS'?'0203':'0102'}]};
        }};
      }
      async close() {closed.push(this.config.database);}
    },
  })};
}

test('验证同次登录实际身份，三个业务连接使用所填账号，认证阶段仅读取数据库名及 SQL 身份',async()=>{
  const env = platformSourceSettings(part,settings,credentials,true);
  const probe = mockLogin();
  const identity = await verifySourceIdentity(env,settings.actor,probe);
  assert.deepEqual(probe.connections.map(c=>[c.database,c.user,c.password,c.options.readOnlyIntent]),[
    ['UFDATA_333_2025','fixtureLogin','main-fixture',true],['KFU8QZ','fixtureLogin','main-fixture',true],['CXSYSYS','separateFixture','mes-fixture',true]]);
  assert.equal(probe.closed.length,3);
  assert.equal(identity.identityLabel,'fixtureLogin（勤哲 separateFixture）');
  assert.ok(!JSON.stringify(identity).includes(credentials.password));
  const other = await verifySourceIdentity(env,'S-1-5-1002',mockLogin());
  assert.notEqual(other.actor,identity.actor);
  assert.equal((await verifySourceIdentity(env,settings.actor,mockLogin())).actor,identity.actor);
});

test('共用登录及不完整的勤哲身份输入，错误的首次登录不重复尝试',async()=>{
  const {username,password} = credentials;
  const env = platformSourceSettings(part,settings,{username,password},false);
  assert.equal(env.QUALITY_SYNC_QINZHE_USER,username);
  assert.equal(env.QUALITY_SYNC_QINZHE_PASSWORD,password);
  assert.throws(()=>platformSourceSettings(part,settings,{username,password,qinzheUsername:'missing'},false),{status:400});
  const probe = mockLogin('UFDATA_333_2025');
  await assert.rejects(verifySourceIdentity(env,settings.actor,probe),e=>e.status===401 && !e.message.includes('fixture-private'));
  assert.equal(probe.connections.length,1);
  assert.equal(probe.closed.length,1);
  await assert.rejects(createScopedWriteAdapters(env,part),{status:403});
  await assert.rejects(createScopedWriteAdapters({...env,QUALITY_SYNC_WRITE_ENABLED:'true'},'SC43'),{status:403});
});

test('登录工作台显式开启按所选件办理，缺失办理范围不能隐式放开',()=>{
  const env=platformSourceSettings('selected-part',settings,credentials,true);
  assert.equal(env.QUALITY_PLATFORM_WRITE_SCOPE,'selected-part');
  assert.equal(env.QUALITY_PLATFORM_WRITE_PART,undefined);
  assert.equal(env.QUALITY_SYNC_WRITE_ENABLED,'true');
  assert.throws(()=>platformSourceSettings(undefined,settings,credentials,true),{status:400});
});

test('会话内权限并发核对去重，缓存期满重新读取',async()=>{
  let now=0,checks=0;
  const access=platformPermissionCache(async()=>({allowed:++checks===2}),()=>now);
  const [first,concurrent]=await Promise.all([access(),access()]);
  assert.deepEqual(first,{allowed:false});
  assert.equal(first,concurrent);
  now=29999;
  assert.equal((await access()).allowed,false);
  now=30000;
  assert.equal((await access()).allowed,true);
  assert.equal(checks,2);
});

test('两个子件并发核对权限时，慢返回的第一件不能覆盖第二件，正式提交重新读取权限',{timeout:5000},async()=>{
  const other='SC43',events=[], release=Promise.withResolvers();
  let grant=true;
  const access=platformPermissionCache(async selected=>{
    events.push(selected);
    if (selected===part) await release.promise;
    return {part:selected,allowed:selected===other && grant};
  });
  const first=access(part);
  try {
    assert.deepEqual(await access(other),{part:other,allowed:true});
  } finally {release.resolve();}
  assert.deepEqual(await first,{part,allowed:false});
  assert.deepEqual(await access(other),{part:other,allowed:true});
  grant=false;
  assert.deepEqual(await access(other,undefined,true),{part:other,allowed:false});
  assert.deepEqual(events,[part,other,other]);
});
