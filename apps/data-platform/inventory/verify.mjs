// Local release checks. No production adapters, scheduled OS tasks or external connections.
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyLock } from './contracts/version.mjs';
import { exercise } from './exercise.mjs';
import { benchmark } from '../projections/benchmark.mjs';
import { fileJournal, exerciseWorkshop } from '../projections/index.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dir = join(repo, 'artifacts/data-platform/qualification');
mkdirSync(dir, { recursive: true });
const run = mkdtempSync(join(dir, 'inventory-'));
const save = (file, object) =>
  writeFileSync(join(run, file), JSON.stringify(object, null, 2), { flag: 'wx' });
const path = 'apps/data-platform/';
function gate(pass, message) {
  if (!pass) throw new Error(message);
}
function execute(command, args, file) {
  const result = spawnSync(command, args, {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 4000000,
  });
  writeFileSync(join(run, file), result.stdout ?? '', { flag: 'wx' });
  gate(result.status === 0, '本机检查失败，请核对运行环境和 ' + file);
  return result.stdout;
}

async function main() {
  const contract = verifyLock();
  const inventory = await exercise(run);
  gate(inventory.pass, '存货本机接口或时效未通过。');
  const validations = JSON.parse(
    execute(
      'python',
      [path + 'inventory/contracts/validate.py', join(run, 'contracts.json')],
      'validation.json'
    )
  );
  gate(validations.ok, '供数契约未通过。');
  const projections = benchmark({ log: fileJournal(join(run, 'projection.ndjson')) });
  save('projections.json', projections);
  gate(projections.pass, '读模型时效未通过。');
  const workshop = exerciseWorkshop();
  save('workshop.json', workshop);
  gate(
    workshop.replayed &&
      workshop.duplicates === 2 &&
      workshop.states.at(-1) === 'closed' &&
      workshop.resourceEvents === 400 &&
      workshop.inspections.length === 2,
    '执行与追溯重放未通过。'
  );
  // Keep the lock and wire checks available on source-only distributions.
  if (process.argv.length === 3 && process.argv[2] === '--contracts') {
    return { scope: 'contracts-and-synthetic-exercise', contract: contract.version, validations };
  }
  const tests = readdirSync(join(repo, path, 'test')).filter((n) =>
    /^(inventory-|projections).*\.test\.mjs$/.test(n)
  );
  for (const scope of [
    'api',
    'client',
    'delivery',
    'ledger',
    'lineage',
    'pilot',
    'reconcile',
    'source',
    'store',
    'version',
    'walk',
  ])
    gate(tests.includes('inventory-' + scope + '.test.mjs'), '缺少本机测试 ' + scope);
  gate(
    tests.includes('projections.test.mjs') && tests.includes('projections-workshop.test.mjs'),
    '缺少读模型测试。'
  );
  const coverage = execute(
    process.execPath,
    [
      '--experimental-test-coverage',
      '--test-coverage-lines=80',
      '--test-coverage-include=' + path + 'inventory/*.mjs',
      '--test-coverage-include=' + path + 'inventory/contracts/*.mjs',
      '--test-coverage-include=' + path + 'projections/*.mjs',
      '--test-coverage-exclude=' + path + 'projections/benchmark.mjs',
      '--test',
      '--test-concurrency=1',
      '--test-reporter=spec',
      ...tests.map((n) => path + 'test/' + n),
    ],
    'coverage.txt'
  );
  const files = Object.fromEntries(
    [...coverage.matchAll(/(\w+\.mjs)\s*\|\s*(\d+\.\d+)/g)].map((x) => [x[1], Number(x[2])])
  );
  const lines = Number(coverage.match(/all files\s*\|\s*(\d+\.\d+)/)?.[1]);
  const passed = Number(coverage.match(/pass (\d+)/)?.[1]);
  gate(lines >= 80 && passed > 0 && /skipped 0\b/.test(coverage), '本地测试或覆盖未通过。');
  for (const f of [
    'source',
    'store',
    'lineage',
    'cdm',
    'orders',
    'quality',
    'inspection',
    'readiness',
    'delivery',
    'api',
    'reconcile',
    'version',
  ])
    gate(files[f + '.mjs'] >= 80, '缺少核心模块或覆盖不足 ' + f);
  return {
    scope: 'isolated',
    contract: contract.version,
    passed,
    coverage: { lines, files },
    validations,
    inventory,
    readModels: projections.metrics,
    workshopHead: workshop.watermark.head,
    sla: 'unmeasured',
    production: false,
  };
}
try {
  console.log(run);
  const result = await main();
  save('result.json', result);
  console.log(
    JSON.stringify({
      scope: result.scope,
      tests: result.passed,
      coverage: result.coverage?.lines,
      httpAndTopicChecks: result.validations.records,
      contract: result.contract,
    })
  );
} catch (error) {
  console.error('隔离核验未完成。', error.code ?? error.name);
  process.exitCode = 1;
}
