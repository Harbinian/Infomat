// Run from the repository root with node apps/data-platform/cli.mjs <command>.
// Artifacts stay in the local runtime directory. The interactive workbench uses an isolated Edge context.
import { parseArgs } from 'node:util';
import { readFileSync, realpathSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { createHub, HubError } from './catalog.mjs';
import { openRepository, compareCatalogs, runtime } from './repository.mjs';
import { examples } from './jobs.mjs';
import { demoProducts } from './products.mjs';
import { openWorkbench } from './server.mjs';
import { assemble, rehearsal, services, explain, monitor } from './pipeline.mjs';
import { exercise } from './exercise.mjs';
import { usage } from './usage.mjs';

const output = (object) => console.log(JSON.stringify(object));
const commands = {
  build: [],
  versions: [],
  batches: [],
  verify: ['version'],
  examples: ['version'],
  run: ['contract', 'inputs'],
  diff: ['from', 'to'],
  serve: ['version', 'port'],
  batch: ['id'],
  asset: ['version', 'id'],
  template: ['version'],
  process: ['version', 'input', 'base'],
  releases: [],
  inspect: ['release'],
  lineage: ['release', 'view', 'column', 'row'],
  exercise: ['release'],
  watch: ['release'],
  usage: ['release', 'journal', 'head'],
};
function input(name) {
  if (!/^[\w-]+\.json$/.test(name)) throw new HubError('请只指定输入区中的 JSON 文件名。');
  const base = realpathSync(resolve(runtime, 'inbox'));
  const file = realpathSync(resolve(base, name));
  const path = relative(base, file);
  if (
    isAbsolute(path) ||
    path.startsWith('..') ||
    path.includes(sep) ||
    !/^[\w-]+\.json$/.test(path) ||
    /secret|password|credential|private/i.test(path) ||
    !statSync(file).isFile() ||
    statSync(file).size > 16 * 1024 * 1024
  )
    throw new HubError('请提供本机输入区内单个不超过 16 MiB 的普通 JSON 文件。');
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function parse(command) {
  if (!Object.hasOwn(commands, command)) throw new HubError('命令可选 ' + Object.keys(commands).join(' / '));
  const keys = commands[command];
  const { values, tokens } = parseArgs({
    args: process.argv.slice(3),
    tokens: true,
    options: Object.fromEntries(keys.map((key) => [key, { type: 'string' }])),
  });
  if (
    tokens.length !== Object.keys(values).length ||
    keys.some((key) => !['port', 'version', 'base', 'row'].includes(key) && !values[key])
  )
    throw new HubError('请核对必要参数，每个参数只填写一次。');
  if (command === 'serve' && values.port !== undefined && values.port !== '0')
    throw new HubError('工作台不监听网络端口，请省略端口。兼容参数仅接受 --port 0。');
  return values;
}

function report(release) {
  const { revision, version, parent, models, flows } = release;
  const alerts = monitor(release);
  const required = flows.reduce((n, f) => n + f.quality.required, 0);
  const missing = flows.reduce((n, f) => n + f.quality.missing, 0);
  return {
    checkedAt: new Date().toISOString(),
    scope: 'isolated',
    version,
    revision,
    parent,
    tasks: flows.map((f) => ({
      id: f.result.id,
      ...f.result.summary,
      watermarks: f.watermarks,
      quality: f.quality,
    })),
    quality: { required, missing, completeness: required ? (required - missing) / required : null },
    dwd: models.dwd.length,
    dws: models.dws.length,
    views: models.ads.map((v) => v.id),
    metrics: models.metrics.length,
    tags: models.tags.length,
    alerts,
    eligible: required > 0 && models.ads.length > 0 && !alerts.length,
  };
}
function storeCheck(result) {
  const root = resolve(runtime, 'checks');
  mkdirSync(root, { recursive: true });
  const file = randomUUID() + '.json';
  writeFileSync(resolve(root, file), JSON.stringify(result), { mode: 0o600, flag: 'wx', flush: true });
  output({ ...result, check: file });
}

async function main(command) {
  const options = parse(command);
  const repo = openRepository();
  if (command === 'build') {
    const { loadSources } = await import('./sources.mjs');
    const catalog = repo.ingest(await loadSources());
    const { version, totals, statuses } = createHub(catalog).summary;
    return output({ version, totals, statuses, sources: catalog.sources.length });
  }
  if (command === 'versions') return output(repo.versions());
  if (command === 'batches') return output(repo.batches());
  if (command === 'releases') return output(repo.releases());
  if (options.release) {
    const release = repo.release(options.release);
    if (command === 'inspect') return output(report(release));
    if (command === 'usage')
      return output(usage(release, resolve(runtime, 'audit'), options.journal, options.head));
    if (command === 'watch') {
      let state;
      const check = () => {
        const result = report(release);
        const current = JSON.stringify(result.alerts);
        if (state !== current) storeCheck(result);
        state = current;
      };
      check();
      setInterval(check, 5000);
      return;
    }
    if (command === 'lineage') {
      if (options.row !== undefined && !/^[1-9]\d{0,8}$/.test(options.row))
        throw new HubError('视图行号从 1 开始。');
      return output(
        explain(release, options.view, options.column, options.row ? Number(options.row) : undefined)
      );
    }
    const catalog = repo.read(release.version);
    const at = Object.values(release.flows[0].watermarks)[0].at;
    if (assemble(catalog, rehearsal(catalog, at)).revision !== release.revision)
      throw new HubError('网关联测仅接受可从内置合成样例完整重建的批次。');
    return output(await exercise(release, resolve(runtime, 'audit')));
  }
  if (command === 'diff') return output(compareCatalogs(repo.read(options.from), repo.read(options.to)));
  if (command === 'batch') {
    const { batch, result } = repo.batch(options.id);
    return output({
      batch,
      version: result.version,
      id: result.id,
      summary: result.summary,
      columns: result.columns,
    });
  }
  const execute = ({ contract, inputs }) => {
    const { batch, result } = repo.run(contract, inputs);
    return { batch, id: result.id, version: result.version, summary: result.summary };
  };
  if (command === 'run')
    return output(execute({ contract: input(options.contract), inputs: input(options.inputs) }));
  const previous = options.base ? repo.release(options.base) : undefined;
  const catalog = repo.read(options.version ?? previous?.version);
  if (command === 'template') {
    const file = 'demo-' + randomUUID() + '.json';
    const root = resolve(runtime, 'inbox');
    mkdirSync(root, { recursive: true });
    const data = rehearsal(catalog, new Date().toISOString());
    writeFileSync(resolve(root, file), JSON.stringify(data, null, 2), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    return output({ version: catalog.version, file, unavailable: data.unavailable });
  }
  if (command === 'process') {
    const next = assemble(catalog, input(options.input), previous);
    return storeCheck(report(repo.saveRelease(next)));
  }
  if (command === 'examples') return output(examples(catalog).map(execute));
  if (command === 'verify') {
    const { version, totals, statuses } = createHub(catalog).summary;
    return output({ version, totals, statuses, sources: catalog.sources.length, meta: catalog.meta });
  }
  const hub = createHub(catalog, demoProducts(catalog));
  if (command === 'asset') return output(hub.asset(options.id));
  const samples = rehearsal(catalog, new Date().toISOString());
  const release = samples.streams.length ? assemble(catalog, samples) : null;
  const { page, origin, close } = await openWorkbench(hub, release ? () => services(release) : undefined, {
    standalone: import.meta.main,
  });
  const stop = () => void page.close().catch(() => close());
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  try {
    await page.goto(origin);
    await page.locator('#workspace').waitFor({ state: 'visible', timeout: 15000 });
    output({ mode: 'local-desktop', version: catalog.version });
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 0 });
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, stop);
    await close();
  }
}

main(process.argv[2]).catch((error) => {
  const known = error instanceof HubError || /^JOB_[A-Z_]+$/.test(error.code);
  const code = typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'INVALID_INPUT';
  console.error(
    JSON.stringify({
      code,
      error: known ? error.message : '操作未完成，请核对命令、输入文件、快照或监听条件。',
    })
  );
  process.exitCode = 1;
});
