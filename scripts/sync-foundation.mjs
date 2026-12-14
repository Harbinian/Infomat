// Deterministic distribution into self-contained build contexts. No install or network.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const check = process.argv.includes('--check');
const clients = [
  'apps/infomat-portal/public',
  ...(existsSync(resolve(root, 'apps/data-platform/public/index.html')) ? ['apps/data-platform/public'] : []),
  'apps/mdm-platform/frontend/src',
  'apps/organization-directory-service/public',
  'apps/process-review-service/public',
  'pmo/gantt-react/public',
  'apps/order-reconciliation-service/public',
  'apps/data-map-service/public',
  'apps/data-lineage-review-service/public',
];
function sync(name, dest) {
  const source = readFileSync(resolve(root, 'packages/foundation', name), 'utf8').replaceAll('\r\n', '\n');
  const path = resolve(root, dest, name);
  if (existsSync(path) && readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === source) return;
  if (check) throw new Error('Run npm run sync:foundation: ' + dest + '/' + name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}
for (const client of clients)
  for (const file of ['tokens.css', 'components.css', 'ui.js']) sync(file, client + '/foundation');
for (const service of ['infomat-portal', 'order-reconciliation-service'])
  sync('shared-kernel.mjs', 'apps/' + service);
for (const service of ['order-reconciliation-service', 'u8-stock-order-query']) {
  if (service === 'u8-stock-order-query' && !existsSync(resolve(root, 'apps', service, 'package.json')))
    continue;
  for (const file of ['source-read.mjs', 'source-read.schema.json', 'source-read.validator.cjs'])
    sync(file, 'apps/' + service);
}
