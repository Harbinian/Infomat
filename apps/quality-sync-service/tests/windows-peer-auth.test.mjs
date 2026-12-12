import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticateWindowsPeer } from '../scripts/windows-peer-auth.mjs';

const run = promisify(execFile);
const helper = fileURLToPath(new URL('../scripts/windows-peer-auth.ps1', import.meta.url));

test('current Windows user can open a real loopback page and an unconnected tuple is rejected',
  {skip:process.platform !== 'win32', timeout:45000}, async () => {
    const server = createServer(async (req,res) => {
      if (await authenticateWindowsPeer(req,res)) res.end('accepted');
    });
    await new Promise((ok,fail) => { server.once('error',fail); server.listen(0,'127.0.0.1',ok); });
    const port = server.address().port;
    const exe = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const env = Object.fromEntries(['SystemRoot','SystemDrive','TEMP','TMP','USERPROFILE','LOCALAPPDATA']
      .filter(k => process.env[k]).map(k => [k,process.env[k]]));
    const options = {env,windowsHide:true,timeout:20000};
    try {
      const cmd = "$r=[Net.WebRequest]::Create('http://127.0.0.1:"+port+"/'); $r.Proxy=$null; " +
        "$s=$r.GetResponse(); try { (New-Object IO.StreamReader($s.GetResponseStream())).ReadToEnd() } finally { $s.Dispose() }";
      const result = await run(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],options);
      assert.equal(result.stdout.trim(),'accepted');
      // A listening port alone has no established client-side row.
      const idle = createServer();
      await new Promise((ok,fail) => { idle.once('error',fail); idle.listen(0,'127.0.0.1',ok); });
      try {
        await assert.rejects(run(exe,['-NoProfile','-NonInteractive','-File',helper,
          String(idle.address().port),String(port)],options),e => e.code === 1);
      } finally { await new Promise(ok => idle.close(ok)); }
    } finally { server.closeAllConnections(); await new Promise(ok => server.close(ok)); }
  });

test('untrusted connection addresses fail closed even with supplied credentials', async () => {
  const response={writeHead(code){this.code=code;},end(text){this.body=text;}};
  for (const peer of ['10.0.0.1','::ffff:127.0.0.1',undefined]) {
    const req={socket:{remoteAddress:peer,localAddress:'127.0.0.1',remotePort:50001,localPort:17324},
      headers:{authorization:'fake','x-forwarded-for':'127.0.0.1'}};
    assert.equal(await authenticateWindowsPeer(req,response),false);
    assert.equal(response.code,403);
    assert.ok(JSON.parse(response.body).error);
  }
});
