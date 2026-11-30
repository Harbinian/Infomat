const { readFileSync } = require('node:fs');
const { startDirectory } = require('./server.cjs');

async function run() {
  const filename = '/run/secrets/directory-mysql-password';
  const password = readFileSync(filename,'utf8').trim();
  if (!password || process.env.DIRECTORY_MYSQL_PASSWORD) throw new Error('A mounted database credential is required');
  const running = await startDirectory({...process.env,DIRECTORY_MYSQL_PASSWORD:password});
  console.log('ORGANIZATION_DIRECTORY_LISTENING port='+running.port);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>running.close());
}

run().catch(error=>{
  console.error('ORGANIZATION_DIRECTORY_STARTUP_FAILED '+(error?.code || 'CONFIG_OR_PEER_UNAVAILABLE'));
  process.exitCode = 1;
});
