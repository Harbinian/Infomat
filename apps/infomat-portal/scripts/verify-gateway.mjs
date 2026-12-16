// Run directory-only portal fixtures and the orders server on an isolated loopback network.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
const folder = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const docker = (args, input) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    input,
    timeout: 360000,
    stdio: ['pipe', 'pipe', 'inherit'],
  }).trim();
function build(rel) {
  const image = docker(['build', '--pull=false', '--quiet', folder(rel)]);
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  return image;
}
const portalImage = build('../');
const ordersImage = build('../../order-reconciliation-service/');
const ids = [];
function launch(image, net, env, init, mounts = ['/tmp']) {
  const id = docker([
    'run',
    '--rm',
    '-d',
    '--init',
    '--network',
    net,
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    ...mounts.flatMap((m) => ['--tmpfs', m + ':rw,uid=1000,gid=1000,mode=0700,size=128m']),
    ...Object.entries(env).flatMap(([k, v]) => ['--env', k + '=' + v]),
    '--entrypoint',
    'node',
    image,
    '-e',
    init,
  ]);
  assert.match(id, /^[a-f0-9]{64}$/);
  ids.unshift(id);
  const facts = JSON.parse(docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', id]));
  assert.ok(!facts || Object.values(facts).every((v) => v === null));
  return id;
}
const run = (id, script, data) => docker(['exec', '-i', id, 'node', '-e', script], data);
const startOrders = `
 const p=require('node:child_process').spawn(process.execPath,['server.mjs'],{stdio:'inherit'});
 process.on('SIGTERM',()=>p.kill());
 p.on('exit',code=>process.exit(code??0));
`;
const proofBase = folder('../../../artifacts/infomat-portal/');
mkdirSync(proofBase, { recursive: true });
const out = mkdtempSync(join(proofBase, 'gateway-'));
const manifest = JSON.parse(readFileSync(folder('../portal-catalog.json'), 'utf8'));
try {
  const portal = launch(
    portalImage,
    'none',
    {
      PORTAL_PROBE_HOST: '127.0.0.1',
      PORTAL_GATEWAY_DOMAIN: 'qa.invalid',
      PORTAL_IDENTITY_ISSUER: 'portal-fixture',
      PORTAL_IDENTITY_KEY_FILE: '/tmp/identity.pub',
      PORTAL_OPS_SIGNING_KEY_FILE: '/tmp/gateway.sign',
      ORDER_OPS_ISSUER: 'ops-fixture',
    },
    `
 const {writeFileSync}=require('node:fs');
 for(const name of ['gateway','identity']){
 const pair=require('node:crypto').generateKeyPairSync('ed25519');
 const file='/tmp/'+name;
 writeFileSync(file+'.sign',pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 writeFileSync(file+'.pub',pair.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 }
 import('./server.mjs').then(({ startPortal }) => startPortal({ directoryOnly: true }));
 `
  );
  const pub = run(
    portal,
    "process.stdout.write(require('node:fs').readFileSync('/tmp/gateway.pub','base64'))"
  );
  assert.ok(/^[a-zA-Z0-9+/=]+$/.test(pub));
  const orders = launch(
    ordersImage,
    'container:' + portal,
    {
      ORDER_OPS_ISSUER: 'ops-fixture',
      ORDER_OPS_PUBLIC_KEY_FILE: '/tmp/gateway.pub',
      ORDER_OPS_RECOVERY_DIR: '/recovery/verified',
    },
    `require('node:fs').writeFileSync('/tmp/gateway.pub',Buffer.from('${pub}','base64'));` + startOrders,
    ['/tmp', '/data', '/recovery']
  );
  const scenario = readFileSync(folder('./gateway-scenario.mjs'), 'utf8');
  const check = (phase) =>
    JSON.parse(docker(['exec', '-i', portal, 'node', '--input-type=module', '-', phase], scenario));
  const denied = check('missing');
  assert.equal(denied.rejected, 412);
  run(orders, "require('node:fs').mkdirSync('/recovery/verified',{mode:0o700})");
  const accepted = check('ready');
  assert.equal(accepted.revision, createHash('sha256').update(JSON.stringify(manifest)).digest('hex'));
  const evidence = JSON.parse(
    run(
      orders,
      `
 const fs=require('node:fs'), path='/recovery/verified/';
 const copies=fs.readdirSync(path).map(id=>{
 const m=JSON.parse(fs.readFileSync(path+id+'/manifest.json','utf8'));
 const file=path+id+'/results.sqlite';
 const hash=require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const digestMatches=m.files.some(f=>f.path==='results.sqlite' && f.sha256===hash);
 const db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true});
 const intact=db.prepare('PRAGMA integrity_check').get().integrity_check==='ok' &&
   !db.prepare('PRAGMA foreign_key_check').get() && db.prepare('SELECT count(*) AS n FROM batches').get().n===0;
 db.close();
 return {id:m.recoveryId,action:m.action,verifiedAt:m.verifiedAt,count:m.files.length,digestMatches,intact};
 });
 console.log(JSON.stringify(copies));
 `
    )
  );
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].action, 'compact');
  assert.equal(evidence[0].id, accepted.recoveryId);
  assert.ok(evidence[0].count > 0);
  assert.ok(evidence[0].digestMatches && evidence[0].intact);
  const result = {
    time: new Date().toISOString(),
    portalImage,
    ordersImage,
    network: 'none + shared loopback',
    directoryOnly: true,
    storage: 'tmpfs',
    denied,
    accepted,
    evidence,
  };
  writeFileSync(join(out, 'verification.json'), JSON.stringify(result, null, 2));
  console.log('Verified packaged portal and orders gateway', out);
} finally {
  for (const id of ids) {
    try {
      docker(['stop', '-t', '4', id]);
    } catch {
      await delay(200);
      if (docker(['ps', '-q', '--no-trunc', '--filter', 'id=' + id])) process.exitCode = 1;
    }
  }
}
