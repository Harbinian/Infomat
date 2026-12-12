import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformExportReader, exportDirectoryForPlatform } from '../scripts/platform-export.mjs';

test('将 Windows 导出子目录定位到专用只读挂载，核对和留存使用同一路径',async () => {
  const directory = exportDirectoryForPlatform('本次办理\\证书01');
  assert.equal(directory,'/exports/本次办理/证书01');
  const env = {QUALITY_SYNC_MODE:'isolated'};
  const calls = [];
  const reader = createPlatformExportReader(env, async (args, opts) => {calls.push({args,opts}); return {code:0};});
  const args = ['SC123','rc123',directory];
  await reader(args,{includeImageBytes:true});
  assert.deepEqual(calls,[{args,opts:{includeImageBytes:true,env}}]);
});

test('在读取目录前拒绝越界或含糊的导出路径，并复核台账里的目录',async () => {
  for (const path of ['', '/etc', '../a','a/../b','a//b','.','C:\\secrets','\\\\srv\\share','a:n','con.txt','a.',' a']) {
    assert.throws(()=>exportDirectoryForPlatform(path),{status:400});
  }
  const reader = createPlatformExportReader({},async () => assert.fail('should reject path before reading'));
  for (const path of ['/run/secrets','/exports','/exports/../private','/exports/a/../b','/exports/a\\b'])
    await assert.rejects(reader(['SC123','rc123',path]),{status:400});
});
