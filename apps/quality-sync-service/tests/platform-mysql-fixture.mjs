import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { openPlatformStore } from '../platform-store.mjs';

const run = promisify(execFile);
const docker = (args) => run('docker',args,{windowsHide:true,timeout:90000}).then(result=>result.stdout.trim());

export async function createMySqlFixture(t) {
  const nonce = randomUUID();
  const container = 'quality-platform-store-test-'+nonce;
  const label = 'quality-platform-store-test='+nonce;
  const volume = container+'-data';
  const directory = await mkdtemp(join(tmpdir(),'quality-platform-store-test-'));
  const passwordFile = join(directory,'mysql-password');
  const mount = `type=bind,source=${passwordFile},target=/run/secrets/quality_mysql_password,readonly`;
  await writeFile(passwordFile, randomBytes(24).toString('hex'), {mode:0o600});
  t.after(async () => {
    const ownContainers = await docker(['ps','-aq','--filter','label='+label]);
    if (ownContainers) await docker(['rm','-f',...ownContainers.split(/\s+/)]);
    const ownVolumes = await docker(['volume','ls','-q','--filter','label='+label]);
    if (ownVolumes===volume) await docker(['volume','rm',volume]);
    await rm(passwordFile,{force:true});
    await rmdir(directory);
  });
  await docker(['volume','create','--label',label,volume]);
  await docker(['run','--pull=never','--detach','--name',container,'--label',label,
    '--publish','127.0.0.1::3306','--mount',mount,'--volume',volume+':/var/lib/mysql',
    '--env','MYSQL_RANDOM_ROOT_PASSWORD=yes','--env','MYSQL_DATABASE=quality_sync_platform_test',
    '--env','MYSQL_USER=platform_test','--env','MYSQL_PASSWORD_FILE=/run/secrets/quality_mysql_password','mysql:8.4']);
  async function openWhenReady() {
    const port = (await docker(['port',container,'3306/tcp'])).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
    assert.ok(port);
    const config = {QUALITY_PLATFORM_MYSQL_HOST:'127.0.0.1',QUALITY_PLATFORM_MYSQL_PORT:port,
      QUALITY_PLATFORM_MYSQL_USER:'platform_test',QUALITY_PLATFORM_MYSQL_DATABASE:'quality_sync_platform_test',
      QUALITY_PLATFORM_MYSQL_PASSWORD_FILE:passwordFile};
    for (let attempt=0;attempt<90;attempt++) {
      try { return await openPlatformStore(config); }
      catch(error) { if (attempt===89) throw error; await delay(400); }
    }
  }
  return {open:openWhenReady,restart:()=>docker(['restart',container])};
}
