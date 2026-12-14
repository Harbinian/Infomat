// Build the allowlisted portal image. All runtime processes share a fresh network namespace
// with only loopback. Never load a project .env, publish a port, reuse a DB, or tag the live image.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = fileURLToPath(new URL('../../../artifacts/infomat-portal/', import.meta.url));
const source = fileURLToPath(new URL('../../data-platform/corrections/', import.meta.url));
const id = 'changes-' + randomUUID();
const imageTag = 'infomat-local/portal:' + id;
const secret = () => randomBytes(32).toString('hex');
const password = secret(),
  key = secret(),
  restorePassword = secret();
const read = (file) => readFileSync(join(root, file), 'utf8');
const digest = (f) => createHash('sha256').update(read(f)).digest('hex');
function run(args, { input, env = {}, optional = false } = {}) {
  const result = spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    input,
    env: { ...process.env, ...env, COMPOSE_DISABLE_ENV_FILE: '1' },
    timeout: 180000,
  });
  if (result.status !== 0) {
    if (optional) return '';
    // No child environment, private file data or SQL in diagnostics.
    const safe = result.stderr?.match(/REHEARSAL_FAILED [A-Z_0-9]+(?: [A-Z_0-9]+)?/)?.[0];
    throw Error(safe ?? 'SANDBOX_' + args[0].toUpperCase() + '_FAILED');
  }
  return result.stdout.trim();
}
const sql = (input, optional = false) =>
  run(
    [
      'exec',
      '-i',
      id,
      'bash',
      '-ec',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --user=root --protocol=socket --batch --skip-column-names',
    ],
    { input, optional }
  );
const setup = `set -eu
for target in db daas; do
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 \\
    -keyout /ephemeral/$target-key.pem -out /ephemeral/$target-ca.pem 2>/dev/null
done
chown mysql /ephemeral/db-key.pem
chown 1000 /ephemeral/daas-key.pem
exec docker-entrypoint.sh mysqld --ssl-ca=/ephemeral/db-ca.pem --ssl-cert=/ephemeral/db-ca.pem --ssl-key=/ephemeral/db-key.pem`;
const compose = [
  'compose',
  '-f',
  'compose.yaml',
  '-f',
  'compose.gateway.yaml',
  '-f',
  'compose.changes.yaml',
  'config',
  '--format',
  'json',
];
const {
  services: { portal },
} = JSON.parse(
  run(compose, {
    env: {
      PORTAL_GATEWAY_DOMAIN: 'isolation.invalid',
      PORTAL_IDENTITY_ISSUER: 'isolation',
      PORTAL_IDENTITY_KEY_FILE: join(root, 'Dockerfile'),
      CHANGE_IMAGE: imageTag,
      CHANGE_SETTINGS_DIR: root,
      CHANGE_DB_HOST: 'database.invalid',
      CHANGE_DB_PORT: '3306',
      CHANGE_DB_INSTANCE: randomUUID(),
      CHANGE_DAAS_ORIGIN: 'https://daas.invalid',
      CHANGE_MODE: 'preview',
      COMPOSE_PROFILES: '',
    },
  })
);
assert.ok(!portal.build && portal.read_only && portal.pull_policy === 'never' && portal.image === imageTag);
assert.ok(
  portal.ports.length === 1 && portal.ports[0].host_ip === '127.0.0.1' && portal.ports[0].target === 8080
);
assert.ok(portal.volumes.every((v) => v.read_only && v.bind.create_host_path === false));
console.log('Building isolated portal image');
const built = run(['build', '--pull=false', '--quiet', '-t', imageTag, '.']);
const image = run(['image', 'inspect', '--format', '{{.Id}}', imageTag]);
assert.match(image, /^sha256:[a-f0-9]{64}$/);
assert.equal(run(['image', 'inspect', '--format', '{{.Id}}', built]), image);
const mysql = run(['image', 'inspect', '--format', '{{.Id}}', 'mysql:8.4']);
const certificates = run(['volume', 'create', id]);
assert.equal(certificates, id);
let db;
try {
  db = run(
    [
      'run',
      '-d',
      '--pull=never',
      '--rm',
      '--name',
      id,
      '--network',
      'none',
      '--tmpfs',
      '/var/lib/mysql',
      '-v',
      id + ':/ephemeral',
      '-e',
      'MYSQL_ROOT_PASSWORD',
      '--entrypoint',
      'bash',
      mysql,
      '-ec',
      setup,
    ],
    { env: { MYSQL_ROOT_PASSWORD: secret() } }
  );
  assert.match(db, /^[a-f0-9]{64}$/);
  let instance;
  for (let attempt = 0; attempt < 90; attempt++) {
    await delay(500);
    instance = sql('SELECT @@server_uuid WHERE @@skip_networking=0;', true);
    if (instance) break;
  }
  assert.match(instance, /^[0-9a-f-]{36}$/);
  sql(
    "CREATE USER 'change_app'@'%' IDENTIFIED BY '" +
      password +
      "' REQUIRE SSL;\n" +
      read('changes/schema.sql')
  );
  console.log('Checking TLS, issuer, callback, stop and recovery');
  const results = JSON.parse(
    run(
      [
        'run',
        '--pull=never',
        '--rm',
        '-i',
        '--init',
        '--network',
        'container:' + db,
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--tmpfs',
        '/run/changes:uid=1000,gid=1000,mode=0700',
        '-v',
        id + ':/ephemeral:ro',
        '--mount',
        'type=bind,source=' + source + ',target=/simulation,readonly',
        '-e',
        'SANDBOX_PASSWORD',
        '-e',
        'SANDBOX_INSTANCE',
        '-e',
        'SANDBOX_KEY',
        image,
        'node',
        '--input-type=module',
        '-',
      ],
      {
        input: read('scripts/change-sandbox.mjs'),
        env: { SANDBOX_PASSWORD: password, SANDBOX_INSTANCE: instance, SANDBOX_KEY: key },
      }
    )
  );
  const counts = sql('SELECT COUNT(*),SUM(state="COMPLETED") FROM change_control.tickets;');
  assert.equal(counts, '1\t1');
  // The portal is stopped. Restore to a new empty schema, never back over the source.
  console.log('Checking logical restore, evidence decryption and immutable event sequence');
  sql('CREATE DATABASE change_restore_check CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;');
  run([
    'exec',
    db,
    'bash',
    '-ec',
    `set -o pipefail
    export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
    mysqldump --user=root --protocol=socket --single-transaction --no-tablespaces --skip-add-drop-table --hex-blob --set-gtid-purged=OFF change_control |
      mysql --user=root --protocol=socket change_restore_check`,
  ]);
  sql(
    "CREATE USER 'restore_reader'@'%' IDENTIFIED BY '" +
      restorePassword +
      "' REQUIRE SSL;" +
      "GRANT SELECT ON change_restore_check.* TO 'restore_reader'@'%';"
  );
  results.restore = JSON.parse(
    run(
      [
        'run',
        '--pull=never',
        '--rm',
        '-i',
        '--init',
        '--network',
        'container:' + db,
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '-v',
        id + ':/ephemeral:ro',
        '-e',
        'NODE_OPTIONS=--dns-result-order=ipv4first',
        '-e',
        'SANDBOX_PASSWORD',
        '-e',
        'RESTORE_PASSWORD',
        '-e',
        'SANDBOX_KEY',
        image,
        'node',
        '--input-type=module',
        '-',
      ],
      {
        input: read('scripts/change-restore-check.mjs'),
        env: { SANDBOX_PASSWORD: password, RESTORE_PASSWORD: restorePassword, SANDBOX_KEY: key },
      }
    )
  );
  const checksums = Object.fromEntries(
    [
      'Dockerfile',
      '.dockerignore',
      'package-lock.json',
      'portal-catalog.json',
      'changes/schema.sql',
      'changes/daas.openapi.json',
      'compose.yaml',
      'compose.gateway.yaml',
      'compose.changes.yaml',
      'scripts/rehearse-changes.mjs',
      'scripts/change-sandbox.mjs',
      'scripts/change-restore-check.mjs',
    ].map((f) => [f, digest(f)])
  );
  mkdirSync(output, { recursive: true });
  const dir = mkdtempSync(join(output, 'changes-'));
  const report = {
    time: new Date().toISOString(),
    image,
    imageTag,
    mysql,
    network: 'none',
    published: false,
    binding: 'loopback',
    compose_checked: true,
    results,
    checksums,
  };
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Isolated rehearsal passed', dir, image);
} finally {
  if (db && /^[a-f0-9]{64}$/.test(db)) run(['rm', '-f', db]);
  run(['volume', 'rm', certificates]);
}
