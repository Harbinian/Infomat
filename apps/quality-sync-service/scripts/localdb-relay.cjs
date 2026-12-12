'use strict';
const net = require('node:net');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const run = promisify(execFile);
const instance = 'QualitySyncLabLocalDb';
async function getPipe() {
  const {stdout} = await run('sqllocaldb',['info',instance],{windowsHide:true,timeout:8000});
  return stdout.replaceAll('\0','').match(/np:(\\\\\.\\pipe\\LOCALDB#[0-9a-f]+\\tsql\\query)/i)?.[1];
}
// Resolve for each new client. LocalDB may change its pipe name after idle shutdown.
net.createServer(async client => {
  client.on('error',()=>client.destroy());
  try {
    let pipeName = await getPipe();
    if (!pipeName) {
      await run('sqllocaldb',['start',instance],{windowsHide:true,timeout:15000});
      pipeName = await getPipe();
    }
    if (!pipeName || client.destroyed) {client.destroy();return;}
    const pipe=net.connect(pipeName);
    pipe.on('error',()=>client.destroy());
    pipe.on('close',()=>client.destroy());
    client.on('close',()=>pipe.destroy());
    pipe.pipe(client);client.pipe(pipe);
  } catch {client.destroy();}
}).listen(17323,'127.0.0.1');
