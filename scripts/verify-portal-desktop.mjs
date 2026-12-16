// Windows desktop regressions only. Each suite owns its ephemeral servers,
// synthetic identities, browser profile and artifacts. Never forward application settings.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
function playwright() {
  if (process.env.PLAYWRIGHT_MODULE) return require.resolve(process.env.PLAYWRIGHT_MODULE);
  try {
    return require.resolve('playwright');
  } catch {
    if (!process.env.APPDATA) throw Error('Set PLAYWRIGHT_MODULE to the Playwright entry file');
    return require.resolve(
      join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright/index.mjs')
    );
  }
}
const runtime = playwright();
const env = Object.fromEntries(
  [
    'PATH',
    'SystemRoot',
    'ComSpec',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
  ]
    .filter((key) => process.env[key])
    .map((key) => [key, process.env[key]])
);
const suites = [
  ['login', 'architecture/contracts/verify-portal-login.mjs'],
  ['portal', 'apps/infomat-portal/scripts/verify-desktop.mjs'],
  ['links', 'apps/infomat-portal/scripts/verify-deep-links.mjs'],
  ['editions', 'apps/mdm-platform/verify-edition-access.mjs'],
  ['warehouse', 'architecture/contracts/verify-warehouse-edge.mjs'],
  ['compatibility', 'apps/structured-output-service/scripts/test-import-compatibility.js'],
  ['draft', 'architecture/contracts/verify-draft-edge.mjs'],
  ['quantity', 'apps/order-reconciliation-service/scripts/verify-ops-edge.mjs', '--quantity-only'],
  ['fields', 'apps/data-map-service/verify-workspace.mjs', '--edge'],
];
if (process.argv.includes('--images'))
  suites.push(['reference', 'architecture/contracts/verify-reference-edge.mjs']);
const parent = join(root, 'artifacts', 'infomat-portal');
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, 'suite-'));
console.log('Desktop evidence', output);
const result = { scope: 'loopback-synthetic', started: new Date().toISOString(), suites: [] };
for (const [name, script, ...args] of suites) {
  const start = Date.now();
  const record = { name, script, args, passed: false, log: name + '.log' };
  try {
    const log = execFileSync(process.execPath, [script, ...args], {
      cwd: root,
      env: { ...env, PLAYWRIGHT_MODULE: runtime, ORDER_PLAYWRIGHT_PACKAGE: runtime },
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await writeFile(join(output, record.log), log, { flag: 'wx' });
    record.passed = true;
    console.log('PASS Edge', name);
  } catch (error) {
    if (error.stdout) await writeFile(join(output, record.log), error.stdout, { flag: 'wx' });
    throw new Error('Desktop regression failed: ' + script, { cause: error });
  } finally {
    record.elapsedMs = Date.now() - start;
    result.suites.push(record);
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  }
}
