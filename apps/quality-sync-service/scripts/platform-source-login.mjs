import { createHash } from 'node:crypto';
import { connectionTargets, connectionConfig, sqlDriver } from '../sqlserver.mjs';
import { RequestError, validatePart } from '../workflow.mjs';

export function platformSourceSettings(scope, settings, credentials, writeEnabled) {
  if (scope !== 'selected-part') validatePart(scope);
  const mesServer = settings.mesServer;
  if (typeof mesServer !== 'string' || !/^192\.0\.2\.20(?:\\[\p{L}\p{Nd}_$-]+)?$/u.test(mesServer) ||
      !Number.isInteger(settings.mesPort) || settings.mesPort < 1 || settings.mesPort > 65535 ||
      !/^S-1-[0-9-]+$/.test(settings.actor)) throw new Error('正式数据源配置无效。');
  const {username,password,qinzheUsername,qinzhePassword} = credentials;
  const validUser = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
    value.length <= 128 && !/[\x00-\x1f\x7f]/u.test(value);
  const validPassword = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0');
  const alternate = qinzheUsername !== undefined || qinzhePassword !== undefined;
  if (!validUser(username) || !validPassword(password) || (alternate && (!validUser(qinzheUsername) || !validPassword(qinzhePassword)))) {
    throw new RequestError(400,'请填写完整的业务登录账号和密码。');
  }
  const env = {QUALITY_SYNC_MODE:'sqlserver', QUALITY_SYNC_SQL_DRIVER:'tedious', QUALITY_SYNC_WRITE_ENABLED:String(writeEnabled),
    QUALITY_PLATFORM_QINZHE_FACTORY_TLS:'true',
    ...(scope === 'selected-part' ? {QUALITY_PLATFORM_WRITE_SCOPE:scope} : {QUALITY_PLATFORM_WRITE_PART:scope})};
  function source(domain,server,port,database,user,secret) {
    const prefix = 'QUALITY_SYNC_' + domain + '_';
    for (const [key,value] of Object.entries({SERVER:server,PORT:String(port),DATABASE:database,USER:user,PASSWORD:secret,TRUST_SERVER_CERTIFICATE:'true'}))
      env[prefix + key] = value;
  }
  source('U8','192.0.2.10',1433,'UFDATA_333_2025',username,password);
  source('KFU','192.0.2.10',1433,'KFU8QZ',username,password);
  source('QINZHE',mesServer,settings.mesPort,'CXSYSYS',alternate?qinzheUsername:username,alternate?qinzhePassword:password);
  return env;
}

export async function verifySourceIdentity(env, windowsSid, {loadDriver = sqlDriver} = {}) {
  const sql = await loadDriver(env);
  const identities = [];
  // U8 and KFU share one SQL Server. Reject an invalid U8 login immediately,
  // without trying the same rejected password on the other databases.
  for (const [domain,label] of [['U8','用友'],['KFU','KFU'],['QINZHE','勤哲']]) {
    const config = connectionConfig(domain,env,true);
    const pool = new sql.ConnectionPool(config);
    try {
      await pool.connect();
      const {recordset} = await pool.request().query(`SELECT DB_NAME() AS databaseName,
        ORIGINAL_LOGIN() AS loginName,SUSER_SNAME() AS currentName,CONVERT(varchar(172),SUSER_SID(),2) AS loginSid`);
      const row = recordset[0];
      if (recordset.length !== 1 || row.databaseName !== config.database || typeof row.loginName !== 'string' || !row.loginName ||
          row.currentName !== row.loginName || !/^(?:[A-F0-9]{2})+$/i.test(row.loginSid || '')) {
        throw new RequestError(403,label+' 登录身份或目标数据库未通过核对。');
      }
      identities.push({name:row.loginName,sid:row.loginSid.toUpperCase()});
      if (domain==='KFU' && identities[0].sid !== identities[1].sid) throw new RequestError(403,'用友与 KFU 返回了不同的登录身份。');
    } catch (e) {
      if (e instanceof RequestError) throw e;
      if (e?.code === 'ELOGIN') throw new RequestError(401,label+' 登录失败，请核对账号、密码和该库的访问权限。');
      throw new RequestError(503,label+' 暂时无法核验业务登录，请稍后重试。');
    } finally {
      await pool.close().catch(()=>{});
    }
  }
  const identityLabel = identities[0].name === identities[2].name ? identities[0].name :
    identities[0].name + '（勤哲 ' + identities[2].name + '）';
  const fingerprint = createHash('sha256').update(JSON.stringify([windowsSid,connectionTargets(env),identities.map(i=>i.sid)])).digest('hex');
  return {identityLabel,actor:identityLabel + ' [' + fingerprint + ']'};
}
