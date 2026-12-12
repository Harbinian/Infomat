import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createLookupApp } from '../server.mjs';
import { openPlatformStore } from '../platform-store.mjs';
import { createPlatform } from '../platform.mjs';
import { connectionTargets, createLookupAdapters, createScopedWriteAdapters, createTransferCorrectionConnection, platformPermissionCache, inspectPlatformWritePermissions } from '../sqlserver.mjs';
import { createPlatformExportReader } from './platform-export.mjs';
import { platformSourceSettings, verifySourceIdentity } from './platform-source-login.mjs';
import { createLoginGateway } from '../platform-login-server.mjs';

const secret = name => readFile('/run/secrets/' + name, 'utf8');
const digest = text => createHash('sha256').update(text).digest();
let store;
try {
  const setting = process.env.QUALITY_PLATFORM_WRITE_ENABLED ?? 'false';
  if (!['true','false'].includes(setting)) throw new Error('中台写入开关无效。');
  const writeEnabled = setting === 'true';
  const settings = JSON.parse(await secret('quality_source_settings'));
  const token = await secret('quality_gateway_token');
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid gateway configuration');
  const authorized = digest('Bearer ' + token);
  const authenticate = req => timingSafeEqual(authorized,digest(req.headers.authorization || ''));
  store = await openPlatformStore(process.env,{writeEnabled});
  async function login(credentials) {
    const env = platformSourceSettings('selected-part',settings,credentials,writeEnabled);
    const {actor,identityLabel} = await verifySourceIdentity(env,settings.actor);
    const writeAccess = writeEnabled ? platformPermissionCache((part,snapshot)=>inspectPlatformWritePermissions(env,part,snapshot)) : undefined;
    const dataset=digest(JSON.stringify(connectionTargets(env))).toString('hex');
    const operations = writeEnabled ? {
      scope:'selected-part',dataset,
      connectWrite:selected => createScopedWriteAdapters(env,selected),
      connectRead:() => createLookupAdapters(env),
      readExport:createPlatformExportReader(env),
    } : undefined;
    const transfer={dataset,writeEnabled,connect:(part,write)=>createTransferCorrectionConnection(env,part,write)};
    const app = createLookupApp(env, {allowPartSelection:true,previewScope:'selected-part',writeEnabled,writeAccess,
      platform:createPlatform(store,actor,{operations,transfer}),currentUser:identityLabel,authenticate});
    return {app,identityLabel};
  }
  const app = createLoginGateway({authenticate,login,health:()=>store.health()});
  await new Promise((ok,fail) => {app.once('error',fail);app.listen(3010,'0.0.0.0',ok);});
  console.log(writeEnabled ? '质量编号中台已启动，正式改号须通过本件字段权限核对。' : '质量编号中台已启动，业务数据连接为只读。');
  const stop = () => app.close(() => store.close().then(() => process.exit(0), () => process.exit(1)));
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
} catch {
  console.error('中台启动失败，请核对专用 MySQL、数据源配置和启动参数。');
  await store?.close();
  process.exitCode = 1;
}
