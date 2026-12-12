import sql from 'mssql';
import { seedUpstreamFixture, upgradeDeskSalesReferenceFixture } from '../tests/upstream-fixture.mjs';
import { seedQinzheFixture, upgradeDeskQinzheFixture } from '../tests/qinzhe-fixture.mjs';

const env = process.env;
if (env.QUALITY_SYNC_TEST_SERVER !== '127.0.0.1' || !['17322','17323'].includes(env.QUALITY_SYNC_TEST_PORT))
  throw new Error('隔离准备仅适用于本机指定的测试实例。');
const port = Number(env.QUALITY_SYNC_TEST_PORT);
const config = {server:'127.0.0.1',port,user:env.QUALITY_SYNC_TEST_USER,password:env.QUALITY_SYNC_TEST_PASSWORD,
  connectionTimeout:3000,options:{encrypt:port !== 17323,trustServerCertificate:true}};
let master;
for (let i=0; i<50; i++) {
  try {master=await new sql.ConnectionPool({...config,database:'master'}).connect();break;}
  catch {if (i===49) throw new Error('隔离 SQL Server 未就绪。'); await new Promise(ok=>setTimeout(ok,1500));}
}
const opened = [];
try {
  for (const group of ['', 'Joint', 'Desk']) for (const domain of ['U8','KFU','Qinzhe']) {
    const database = 'QualitySyncTest_'+group+domain;
    // The names in this loop are constants. Never accept a database identifier from a request.
    await master.request().query("IF DB_ID(N'"+database+"') IS NULL CREATE DATABASE ["+database+"] COLLATE Chinese_PRC_CI_AS");
  }
  for (const domain of ['U8','KFU','Qinzhe'])
    opened.push(await new sql.ConnectionPool({...config,database:'QualitySyncTest_Desk'+domain}).connect());
  const counts = await Promise.all(opened.map(async p=>Number((await p.request().query(
    'SELECT COUNT(*) AS n FROM sys.tables WHERE is_ms_shipped=0')).recordset[0].n)));
  if (counts[0] === 0 && counts[1] === 0) await seedUpstreamFixture(opened[0],opened[1],sql);
  else if (!counts[0] || !counts[1]) throw new Error('隔离上游库只完成部分初始化，请核对原库。');
  await upgradeDeskSalesReferenceFixture(opened[0]);
  if (counts[2] === 0) await seedQinzheFixture(opened[2],sql);
  await upgradeDeskQinzheFixture(opened[2]);
  console.log('隔离库已就绪。');
} finally {await Promise.allSettled([master,...opened].map(p=>p.close()));}
