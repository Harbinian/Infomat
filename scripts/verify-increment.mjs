// node scripts/verify-increment.mjs tests the frontend and contract gates in
// a disposable Git repository. Writes only temporary fixtures, no databases.
// Only synthetic fixture bytes are written into Git. Never inherit any Git
// locations, credentials, templates, hooks or tool options from the caller.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import { inspect } from '../architecture/contracts/inspect.mjs';

const gate = fileURLToPath(new URL('./frontend-gate.mjs', import.meta.url));
const tool = (name) => new URL('../' + name, import.meta.url);
const parent = tmpdir();
const root = mkdtempSync(join(parent, 'infomat-increment-'));
assert.equal(dirname(root), parent);
assert.ok(root.startsWith(join(parent, 'infomat-increment-')));
const work = join(root, 'work');
const gitDir = join(root, 'fixture.git');
const index = join(root, 'fixture.index');
const folder = 'apps/sample/frontend/src';
const identity = 'fixture@example.invalid';
const env = {
  ...Object.fromEntries(
    ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]])
  ),
  TEMP: root,
  TMP: root,
  TMPDIR: root,
  HOME: root,
  USERPROFILE: root,
  GIT_DIR: gitDir,
  GIT_WORK_TREE: work,
  GIT_INDEX_FILE: index,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(root, 'no-global-config'),
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: identity,
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: identity,
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
};
const opts = { cwd: work, env, windowsHide: true, encoding: 'utf8', timeout: 60000 };
const git = (args, input = '') => execFileSync('git', args, { ...opts, input }).trim();
const digest = (data) => createHash('sha1').update(data).digest();

// Encode the minimal, extension-free SHA-1 index v2. This keeps even the
// synthetic index independent of git add, the worktree contents and filters.
function gitIndex(files) {
  const header = Buffer.alloc(12);
  header.write('DIRC');
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(files.length, 8);
  const entries = files.map(({ name, oid }) => {
    const path = Buffer.from(name);
    const entry = Buffer.alloc(Math.ceil((62 + path.length + 1) / 8) * 8);
    entry.writeUInt32BE(0o100644, 24);
    Buffer.from(oid, 'hex').copy(entry, 40);
    entry.writeUInt16BE(path.length, 60);
    path.copy(entry, 62);
    return entry;
  });
  const bytes = Buffer.concat([header, ...entries]);
  return Buffer.concat([bytes, digest(bytes)]);
}

function commitFiles(source, base) {
  const hash = (text) => git(['hash-object', '-w', '--stdin'], text);
  const files = Object.keys(source)
    .sort()
    .map((name) => ({
      name,
      oid: hash(source[name]),
    }));
  const bytes = gitIndex(files);
  writeFileSync(index, bytes);
  const tree = git(['write-tree']);
  const commit = git(['commit-tree', tree, ...(base ? ['-p', base.commit] : []), '-m', 'Synthetic fixture']);
  assert.match(commit, /^[a-f0-9]{40}$/);
  return { commit, index: bytes };
}

function snapshot(source, base) {
  const files = { 'tsconfig.json': readFileSync(join(work, 'tsconfig.json')) };
  for (const [name, contents] of Object.entries(source)) files[folder + '/' + name] = contents;
  return { source, ...commitFiles(files, base) };
}

function verify(label, args, head, staged, working, expected) {
  const pointer = join(gitDir, 'HEAD');
  writeFileSync(pointer, head.commit + '\n');
  writeFileSync(index, staged.index);
  for (const [name, contents] of Object.entries(working.source))
    writeFileSync(join(work, folder, name), contents);
  // The imported type is unchanged in every Git snapshot. Reading its dirty
  // working copy would reverse both positive and negative type-check results.
  writeFileSync(join(work, folder, 'basis.ts'), 'export type Amount = string;\n');
  const rejected = expected === 'reject' || expected === 'project-error' || expected instanceof RegExp;
  writeFileSync(
    join(work, folder, 'quantity.ts'),
    rejected
      ? "import type { Amount } from './basis';\nexport const amount: Amount = 'valid';\n"
      : "import type { Amount } from './basis';\nexport const amount: Amount = 10;\n"
  );
  writeFileSync(
    join(work, folder, 'untracked.ts'),
    rejected ? 'export const extra: number = 1;\n' : 'export const extra: string = 1;\n'
  );
  const result = spawnSync(process.execPath, [gate, ...args], opts);
  if (result.error) throw result.error;
  const report = result.stdout + '\n' + result.stderr;
  assert.equal(result.status, rejected || expected === 'working-error' ? 1 : 0, label + '\n' + report);
  if (expected instanceof RegExp) assert.match(report, expected);
  else if (expected === 'reject') {
    assert.match(report, /index\.html: reuse below 90%/);
    assert.match(report, /missing\.html: foundation is missing/);
    assert.match(report, /theme\.css:\d+ .+color-no-hex/);
    assert.match(report, /theme\.css:\d+ .+declaration-property-value-disallowed-list/);
    assert.match(report, /existing\.css:5 .+declaration-property-value-disallowed-list/);
    assert.doesNotMatch(report, /existing\.css:2 /);
    assert.match(report, /InvoicePage\.jsx:\d+ .+foundation tokens/);
    assert.match(report, /BareView\.js: reuse below 90%/);
    assert.match(report, /ConditionalView\.jsx: reuse below 90%/);
    assert.match(report, /fake\.html: foundation is missing/);
    assert.match(report, /visible\.html: reuse below 90%/);
    assert.match(report, /multiline\.html: inline style bypass/);
    assert.match(
      report,
      /wrapped\.css:3 Disallowed value [^\n]+\n\s+7px" .+declaration-property-value-disallowed-list/
    );
    assert.match(report, /quantity\.ts:\d+ .+not assignable to type 'number'/);
    assert.doesNotMatch(report, /Prettier|Cannot find|Error:|ERR_MODULE_NOT_FOUND/);
  } else if (expected === 'project-error') {
    assert.match(report, /Frontend 1 files; 0 views/);
    assert.match(report, /carry\.ts:1 .+not assignable to type 'number'/);
    assert.doesNotMatch(report, /existing\.css:2|untracked\.ts|Cannot find/);
  } else if (expected === 'working-error') {
    assert.match(report, /existing\.css:5 .+declaration-property-value-disallowed-list/);
    assert.match(report, /untracked\.ts:1 .+not assignable to type 'string'/);
    assert.match(report, /BareView\.js: reuse below 90%/);
    assert.match(report, /multiline\.html: inline style bypass/);
    assert.doesNotMatch(report, /existing\.css:2 |Cannot find|Error:|ERR_MODULE_NOT_FOUND/);
  } else if (expected === 'empty') assert.match(report, /Frontend 0 files/);
  else assert.match(report, /Frontend 6 files; 3 views; \d+\/\d+ standard controls/);
  assert.equal(readFileSync(pointer, 'utf8'), head.commit + '\n');
  assert.deepEqual(readFileSync(index), staged.index);
  console.log('PASS', label);
}

function verifyContracts() {
  const check = fileURLToPath(tool('scripts/check-app-contracts.mjs'));
  const quality = fileURLToPath(tool('scripts/quality-changes.mjs'));
  const catalog = 'apps/infomat-portal/portal-catalog.json';
  const source = 'apps/sample-service/server.mjs';
  const extra = 'apps/sample-service/extra.mjs';
  const route = "app.get('/api/extra', handler);\n";
  const code =
    "if (pathname === '/api/example' && req.method === 'GET') res.end(JSON.stringify({ ok: true }));\n";
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
  const response = { description: 'Fixture', content: { 'application/json': { schema } } };
  const spec = {
    openapi: '3.1.0',
    info: { title: 'fixture', version: '1.0.0' },
    paths: { '/api/example': { get: { operationId: 'getExample', responses: { 200: response } } } },
    'x-port': 8080,
    'x-sources': [source],
    'x-signature': '',
  };
  spec['x-signature'] = inspect('fixture', spec, () => code).hash;
  const standaloneSource = 'apps/mdm-platform/server/index.js';
  const standaloneCode = "app.get('/api/example', (req, res) => res.json({ ok: true }));\n";
  const standalone = {
    ...spec,
    info: { ...spec.info, title: 'mdm-platform' },
    'x-port': 3000,
    'x-sources': [standaloneSource],
  };
  standalone['x-signature'] = inspect('mdm-platform', standalone, () => standaloneCode).hash;
  const files = {
    [catalog]: JSON.stringify({ entries: [{ id: 'fixture', port: 8080 }] }),
    [source]: code,
    [standaloneSource]: standaloneCode,
    'architecture/contracts/mdm-platform.openapi.json': JSON.stringify(standalone),
    'architecture/contracts/fixture.openapi.json': JSON.stringify(spec),
    'architecture/contracts/portal-changes.openapi.json': JSON.stringify({
      ...spec,
      info: { ...spec.info, title: 'portal-changes' },
      'x-sources': ['apps/infomat-portal/changes/api.mjs'],
    }),
  };
  const base = commitFiles(files);
  const good = commitFiles({ ...files, [source]: code + '\n' }, base);
  const broken = { ...files, [source]: code.replace('ok: true', 'ok: 7') };
  const bad = commitFiles(broken, base);
  const added = commitFiles({ ...files, [extra]: route }, base);
  const local = {
    ...broken,
    [catalog]: '{"entries":[]}',
    [extra]: route,
    'architecture/contracts/local.openapi.json': '{}',
    'apps/infomat-portal/changes/partial.txt': 'Incomplete local installation',
  };
  const dirty = commitFiles(local, base);
  const put = (contents) => {
    for (const [name, data] of Object.entries(contents)) {
      mkdirSync(dirname(join(work, name)), { recursive: true });
      writeFileSync(join(work, name), data);
    }
  };
  function run(label, script, args, head, staged, error) {
    const pointer = join(gitDir, 'HEAD');
    writeFileSync(pointer, head.commit + '\n');
    writeFileSync(index, staged.index);
    const result = spawnSync(process.execPath, [script, ...args], opts);
    if (result.error) throw result.error;
    const report = result.stdout + '\n' + result.stderr;
    assert.equal(result.status, error ? 1 : 0, label + '\n' + report);
    assert.match(report, error || (args.includes('--staged') ? /"checked":1/ : /"checked":2/));
    assert.equal(readFileSync(pointer, 'utf8'), head.commit + '\n');
    assert.deepEqual(readFileSync(index), staged.index);
    console.log('PASS', label);
  }
  const committed = ['--committed', '--base', base.commit];
  const generate = ['--base', 'HEAD', '--generate'];
  const stale = /Review HTTP guards.*fixture expected/;
  put(files);
  run('committed API drift hidden by local fix', check, committed, bad, good, stale);
  run('committed router missing locally', check, committed, added, good, /Unregistered API router/);
  run('staged API drift hidden by local fix', check, ['--staged'], base, bad, stale);
  run('generate from local API fix', check, generate, bad, bad);
  assert.match(
    readFileSync(join(work, 'artifacts/app-contracts/fixture.mjs'), 'utf8'),
    /getExample_response200/
  );
  put(broken);
  run('staged API ignores invalid worktree', check, ['--staged'], base, good);
  run('generate refuses local API drift', check, generate, good, good, stale);
  put({ ...files, [extra]: route });
  run('generate rejects untracked router', check, generate, good, good, /Unregistered API router/);
  run('committed API ignores untracked router', check, committed, good, good);
  const helper = 'apps/sample-service/format.mjs';
  const dependent = { ...files, [source]: "import './format.mjs';\n" + code };
  const complete = commitFiles({ ...dependent, [helper]: 'export const value = 1;\n' }, base);
  const incomplete = commitFiles(dependent, complete);
  const missing = /Missing runtime module.*server\.mjs.*\.\/format\.mjs/;
  put({ [helper]: 'export const value = 1;\n' });
  run('staged API cannot use a local-only import', check, ['--staged'], base, incomplete, missing);
  run('staged deletion breaks an unchanged API source', check, ['--staged'], complete, incomplete, missing);
  run('committed API cannot borrow a staged import', check, committed, incomplete, complete, missing);
  run('staged API has the required module', check, ['--staged'], base, complete);
  put(local);
  run(
    'quality ignores dirty catalog, inventory and optional install',
    quality,
    ['--base', 'HEAD'],
    good,
    dirty
  );
}

try {
  mkdirSync(join(work, folder), { recursive: true });
  const template = join(root, 'empty-template');
  mkdirSync(template);
  git(['init', '--quiet', '--object-format=sha1', '--initial-branch=fixture', '--template=' + template]);
  assert.equal(git(['rev-parse', '--absolute-git-dir']).replaceAll('\\', '/'), gitDir.replaceAll('\\', '/'));
  // Import only the actual lint configurations. No project source, node_modules
  // directory, user configuration or project snapshots enter the fixture.
  for (const name of ['eslint.config.mjs', 'stylelint.config.mjs'])
    writeFileSync(join(work, name), 'export { default } from ' + JSON.stringify(tool(name).href) + ';\n');
  writeFileSync(join(work, '.prettierrc.json'), readFileSync(tool('.prettierrc.json')));
  const { compilerOptions } = JSON.parse(readFileSync(tool('tsconfig.json'), 'utf8'));
  writeFileSync(
    join(work, 'tsconfig.json'),
    JSON.stringify({ compilerOptions, include: [folder + '/**/*.ts'] })
  );
  const config = JSON.parse(readFileSync(tool('.prettierrc.json'), 'utf8'));
  const page =
    '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="/foundation/tokens.css"><link rel="stylesheet" href="/foundation/components.css"></head><body class="ui-shell"><main class="ui-panel"><form class="ui-form"><input class="ui-input"><button class="ui-button">查询</button></form><table class="ui-list"></table></main></body></html>\n';
  // A pre-existing violation must not be assigned to unrelated changed lines.
  const legacy = '.legacy {\n  color: #abc;\n}\n';
  const wrapped = '.row {\n  padding:\n    var(--ui-space-2)\n    var(--ui-space-1);\n}\n';
  // Exercise installed declaration resolution from both Git snapshots. Only
  // this synthetic dependency exists on disk, never in the fixture index.
  const dependency = join(work, 'node_modules', 'fixture-amount');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(join(dependency, 'index.d.ts'), 'export type Amount = number;\n');
  const basis = "export type { Amount } from 'fixture-amount';\n";
  const base = snapshot({ 'existing.css': legacy, 'basis.ts': basis, 'wrapped.css': wrapped });
  async function candidate(allowed) {
    const source = {
      'index.html': allowed ? page : page.replace('ui-button', 'custom').replace('ui-input', 'custom'),
      'missing.html': allowed ? page : '<!doctype html><html><body><button>查询</button></body></html>\n',
      'existing.css':
        legacy + (allowed ? '.new {\n  color: var(--ui-text);\n}\n' : '.new {\n  margin: 7px;\n}\n'),
      'theme.css': allowed
        ? '.row { color: var(--ui-text); padding: var(--ui-space-2); }'
        : '.row { color: #bca; padding: 11px; }',
      'InvoicePage.jsx': allowed
        ? 'export const InvoicePage=()=> <section className="ui-panel"><button className="ui-button">查询</button></section>;'
        : 'export const InvoicePage=()=> <section className="ui-panel" style={{ color: "#123", padding: 7 }} />;',
      'basis.ts': basis,
      'quantity.ts':
        "import type { Amount } from './basis';\nexport const amount: Amount = " +
        (allowed ? '5' : "'five'") +
        ';',
    };
    for (const file of Object.keys(source))
      if (!file.endsWith('.html'))
        source[file] = await prettier.format(source[file], { ...config, filepath: file });
    source['wrapped.css'] = allowed ? wrapped : wrapped.replace('var(--ui-space-1)', '7px');
    if (!allowed) {
      source['fake.html'] = page.replaceAll('rel="stylesheet"', 'rel="preload"');
      source['visible.html'] = page.replace('class="ui-input"', 'data-type="hidden"');
      source['multiline.html'] = page.replace('<main ', '<main style="color:var(--ui-text);\n padding:7px" ');
      source['BareView.js'] =
        "import { createElement } from 'react';\nexport const view = createElement('button', {});\n";
      source['ConditionalView.jsx'] =
        'export const View = ({ suffix }) => <button className={`ui-button${suffix}`} />;\n';
    }
    return snapshot(source, base);
  }
  const good = await candidate(true);
  const bad = await candidate(false);
  verify('changed and untracked working sources', ['--working'], base, good, bad, 'working-error');
  verify('invalid index, valid worktree', ['--staged'], base, bad, good, 'reject');
  verify('valid index, invalid worktree', ['--staged'], base, good, bad, 'accept');
  verify('unchanged index, invalid worktree', ['--staged'], good, good, bad, 'empty');
  verify('invalid HEAD, valid index and worktree', ['--base', base.commit], bad, good, good, 'reject');
  verify('valid HEAD, invalid index and worktree', ['--base', base.commit], good, bad, bad, 'accept');
  // Project-wide checking must run even when only CSS changed and the
  // erroneous project member is missing entirely from the working copy.
  const carry = { 'carry.ts': "export const carry: number = 'wrong';\n" };
  const prior = snapshot({ ...carry, 'existing.css': legacy });
  const indexed = snapshot({ ...carry, 'existing.css': good.source['existing.css'] }, prior);
  verify(
    'CSS-only diff with an invalid indexed project',
    ['--staged', '--project'],
    prior,
    indexed,
    good,
    'project-error'
  );
  verify(
    'valid indexed project, invalid working sources',
    ['--staged', '--project'],
    base,
    good,
    bad,
    'accept'
  );
  const project = ['--staged', '--project'];
  const missingConfig = commitFiles({ 'README.md': 'Fixture\n' }, base);
  verify(
    'local config cannot replace a missing indexed config',
    project,
    base,
    missingConfig,
    good,
    /Cannot read file 'tsconfig\.json'/
  );
  const localOnly = join(work, folder, 'node_modules-extra');
  mkdirSync(localOnly);
  writeFileSync(join(localOnly, 'index.ts'), 'export type Amount = number;\n');
  const missingSource = snapshot(
    { 'basis.ts': "export type { Amount } from './node_modules-extra';\n" },
    base
  );
  verify(
    'untracked source is not a dependency',
    project,
    base,
    missingSource,
    good,
    /Cannot find module '\.\/node_modules-extra'/
  );
  writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: [folder] }));
  const directoryBase = snapshot({ ...carry, 'existing.css': legacy });
  const directoryHead = snapshot({ ...carry, 'existing.css': good.source['existing.css'] }, directoryBase);
  verify(
    'directory include from index',
    ['--staged', '--project'],
    directoryBase,
    directoryHead,
    good,
    'project-error'
  );
  verify(
    'directory include from HEAD',
    ['--base', directoryBase.commit, '--project'],
    directoryHead,
    good,
    good,
    'project-error'
  );
  verifyContracts();
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
