// node scripts/frontend-gate.mjs --staged --project | --base REF
// Read-only lint and type checks, no file or database writes.
// Verify snapshot isolation with node scripts/verify-increment.mjs.
// Do not load application code, private configuration, builds or local snapshots.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { relative, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import prettier from 'prettier';
import ts from 'typescript';
const args = process.argv.slice(2);
const working = args.includes('--working');
const staged = args.includes('--staged'),
  base = args.includes('--base') ? args[args.indexOf('--base') + 1] : null;
const git = (...cmd) =>
  // Git diff otherwise refreshes stat entries for unchanged working files.
  execFileSync(
    'git',
    ['--no-optional-locks', '--literal-pathspecs', '-c', 'diff.autoRefreshIndex=false', ...cmd],
    {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    }
  );
const changed = staged || base || working;
const diff = [
  '--no-ext-diff',
  '--no-textconv',
  ...(staged ? ['--cached'] : base ? [base, 'HEAD'] : working ? ['HEAD'] : []),
];
const files = changed
  ? git('diff', ...diff, '--name-only', '--diff-filter=ACMR', '-z')
      .split('\0')
      .filter(Boolean)
  : [];
const added = new Set(
  changed ? git('diff', ...diff, '--name-only', '--diff-filter=A', '--no-renames', '-z').split('\0') : []
);
if (working)
  for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    files.push(file);
    added.add(file);
  }
const syntax = /\.(?:[cm]?[jt]sx?|css|html)$/;
const safe = (file) =>
  syntax.test(file) &&
  !/^(?:artifacts|docs|output|snapshots)\//.test(file) &&
  !/(?:^|\/)(?:\.env[^/]*|node_modules|vendor|dist|private|credentials?|secrets?|archive|build)(?:\/|$)|\.min\.js$|\.d\.ts$/.test(
    file
  );
// Optional workbenches ship as separate bundles. Check all entry assets whenever
// any part of a bundle is present, including a checkout without an incremental diff.
function workbench(directory) {
  const group = ['index.html', 'styles.css', 'app.js'].map((file) => directory + '/' + file);
  return group.some((file) => existsSync(file)) ? group : [];
}
const core = [
  ...workbench('apps/data-platform/public'),
  ...workbench('apps/infomat-portal/public/changes'),
  'apps/infomat-portal/public/index.html',
  'apps/infomat-portal/public/app.js',
  'apps/infomat-portal/public/directory.js',
  'apps/infomat-portal/public/styles.css',
  'apps/infomat-portal/public/workspace-ui.css',
  'apps/infomat-portal/public/workspace-ui.js',
  'apps/infomat-portal/public/reference-data/styles.css',
  'apps/infomat-portal/public/reference-data/index.html',
  'apps/infomat-portal/webpage-status.mjs',
  'apps/infomat-portal/scripts/verify-container.mjs',
  'apps/infomat-portal/scripts/verify-gateway.mjs',
  'apps/infomat-portal/scripts/gateway-scenario.mjs',
  'scripts/workspaces.mjs',
  'pmo/gantt-react/src/components/WorkspaceTabs.jsx',
  'apps/infomat-portal/catalog.mjs',
  'apps/infomat-portal/server.mjs',
  'apps/infomat-portal/ingress.mjs',
  'apps/infomat-portal/registry.mjs',
  'apps/infomat-portal/scripts/catalog-sync.mjs',
  'apps/infomat-portal/scripts/verify-directory.mjs',
  'apps/infomat-portal/scripts/verify-desktop.mjs',
  'apps/order-reconciliation-service/public/quantity-topic.html',
  'apps/order-reconciliation-service/public/result-management.html',
  'apps/order-reconciliation-service/public/result-management.css',
  'packages/foundation/tokens.css',
  'packages/foundation/components.css',
  'packages/foundation/ui.js',
  'packages/foundation/list-view.ts',
  'packages/foundation/shared-kernel.mjs',
  'scripts/generate-contracts.mjs',
  'scripts/sync-foundation.mjs',
  'scripts/frontend-gate.mjs',
  'scripts/quality-changes.mjs',
  'scripts/install-hooks.mjs',
  'scripts/verify-mainline.mjs',
  'scripts/mainline-history.mjs',
  'scripts/build-core.mjs',
  'scripts/contract-compatibility.mjs',
  'eslint.config.mjs',
  'stylelint.config.mjs',
];
const read = (file) =>
  (staged
    ? git('show', ':' + file)
    : base
      ? git('show', 'HEAD:' + file)
      : readFileSync(file, 'utf8')
  ).replaceAll('\r\n', '\n');
const eslint = new ESLint({ allowInlineConfig: false });
const errors = [];
const mapped = {
  body: 'ui-shell',
  button: 'ui-button',
  input: 'ui-input',
  select: 'ui-input',
  textarea: 'ui-input',
  table: 'ui-list',
  nav: 'ui-nav|ui-breadcrumb',
  dialog: 'ui-dialog',
  form: 'ui-form',
};
function attribute(text, name) {
  for (const [, key, value] of text.matchAll(/(?:^|\s)([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g)) {
    if (key.toLowerCase() === name) return /^['"]/.test(value) ? value.slice(1, -1) : value;
  }
  return '';
}
function measure(source, file = '') {
  let count = 0,
    reused = 0;
  const matches = (kind, cls) => new RegExp('(?:^|\\s)(?:' + mapped[kind] + ')(?:\\s|$)').test(cls);
  if (/\.[cm]?[jt]sx?$/.test(file)) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const standard = (kind, node) => {
      if (!node) return false;
      if (ts.isJsxExpression(node)) return standard(kind, node.expression);
      if (ts.isConditionalExpression(node))
        return standard(kind, node.whenTrue) && standard(kind, node.whenFalse);
      if (ts.isStringLiteralLike(node)) return matches(kind, node.text);
      // Interpolation may extend a class name. Only a complete static token counts.
      if (ts.isTemplateExpression(node)) return matches(kind, node.head.text + '?');
      return false;
    };
    const assignedClass = (node) => {
      const decl = node.parent;
      if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return;
      const block = decl.parent.parent.parent;
      for (const stmt of block.statements ?? []) {
        if (stmt.pos < decl.pos || !ts.isExpressionStatement(stmt)) continue;
        const op = stmt.expression;
        if (
          ts.isBinaryExpression(op) &&
          op.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(op.left) &&
          op.left.name.text === 'className' &&
          ts.isIdentifier(op.left.expression) &&
          op.left.expression.text === decl.name.text
        )
          return op.right;
      }
    };
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const call = node.expression.getText(tree);
        const [tag, options] = node.arguments;
        const kind = tag && ts.isStringLiteralLike(tag) ? tag.text : '';
        if (
          Object.hasOwn(mapped, kind) &&
          ['element', 'document.createElement', 'React.createElement', 'createElement'].includes(call)
        ) {
          const cls =
            call === 'element'
              ? options
              : call === 'document.createElement'
                ? assignedClass(node)
                : options && ts.isObjectLiteralExpression(options)
                  ? options.properties.find(
                      (p) => ts.isPropertyAssignment(p) && p.name.getText(tree) === 'className'
                    )?.initializer
                  : undefined;
          count++;
          if (standard(kind, cls)) reused++;
        }
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const kind = node.tagName.getText(tree);
        const attr = (key) =>
          node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(tree) === key)
            ?.initializer;
        if (Object.hasOwn(mapped, kind) && !(kind === 'input' && attr('type')?.text === 'hidden')) {
          count++;
          if (standard(kind, attr('className'))) reused++;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    if (/\.[jt]sx$/.test(file)) return { count, reused };
  }
  source = source.replace(/<!--[\s\S]*?-->/g, '');
  for (const match of source.matchAll(
    /<(body|nav|button|input|select|textarea|table|dialog|form)\b([^<>]*)>/gi
  )) {
    const kind = match[1].toLowerCase(),
      attrs = match[2];
    if (kind === 'input' && attribute(attrs, 'type').toLowerCase() === 'hidden') continue;
    count++;
    const cls = attribute(attrs, 'class') || attribute(attrs, 'classname');
    if (matches(kind, cls)) reused++;
  }
  return { count, reused };
}
const results = [];
function verifyView(file, source) {
  source = source.replace(/<!--[\s\S]*?-->/g, '');
  const stats = measure(source, file);
  const html = file.endsWith('.html');
  if (html) {
    const sheets = new Set();
    for (const [, attrs] of source.matchAll(/<link\b([^<>]*)>/gi)) {
      if (!/\bstylesheet\b/i.test(attribute(attrs, 'rel'))) continue;
      const path = attribute(attrs, 'href').split(/[?#]/)[0];
      const name = path.match(/(?:^|\/)foundation\/(tokens|components)\.css$/)?.[1];
      if (name) sheets.add(name);
    }
    const body = source.match(/<body\b([^<>]*)>/i)?.[1] || '';
    if (sheets.size !== 2 || !attribute(body, 'class').split(/\s+/).includes('ui-shell'))
      errors.push(file + ': foundation is missing');
  }
  if (
    !html &&
    !/\b(?:mountShell|renderList|listPage|ui-shell|ui-panel|ui-toolbar|ui-list|ui-form|ui-dialog|ui-nav|ui-button|ui-input|ui-breadcrumb)\b/.test(
      source
    )
  )
    errors.push(file + ': standard view missing');
  if (stats.count && stats.reused * 10 < stats.count * 9) errors.push(file + ': reuse below 90%');
  results.push({ file, ...stats });
}
function unsafeStyle(text, scope = () => true) {
  const touched = (match) => {
    const first = text.slice(0, match.index).split('\n').length;
    return scope(first, first + match[0].split('\n').length - 1);
  };
  const dynamic =
    /\.style\s*(?:\.cssText\s*=|\[\s*['"](?:color|background[\w-]*|padding[\w-]*|margin[\w-]*|(?:row-?|column-?)?gap|font-?size|border[\w-]*radius)['"]\s*\]\s*=|\.setProperty\s*\(\s*['"](?:--ui-|color|background|padding|margin|(?:row-|column-)?gap|font-size|border.*?radius))|\.setAttribute\s*\(\s*['"]style['"]|<style\b/gi;
  for (const match of text.matchAll(dynamic)) if (touched(match)) return true;
  for (const match of text.matchAll(/\sstyle\s*=\s*(["'])([\s\S]*?)\1/gi)) {
    if (!touched(match)) continue;
    for (const decl of match[2].split(';')) {
      const parts = decl.split(':');
      if (
        /^\s*(?:--ui-|color|background|padding|margin|(?:row-|column-)?gap|font-size|border.*radius)/i.test(
          parts[0]
        ) &&
        !/^\s*var\(--ui-[\w-]+\)\s*$/.test(parts[1])
      )
        return true;
    }
  }
  return false;
}
const relevant = files.filter(safe);
const selected = changed ? relevant : core;
const generated = (file) =>
  /^(?:packages\/foundation|apps\/(?:order-reconciliation-service|u8-stock-order-query))\/source-read\.validator\.cjs$/.test(
    file
  ) ||
  /^(apps\/infomat-portal\/public\/contracts\.js|apps\/order-reconciliation-service\/public\/ops-contract\.js)$/.test(
    file
  ) ||
  /^(?:apps\/[^/]+|pmo\/gantt-react)\/(?:frontend\/src|public)\/foundation\/(?:tokens\.css|components\.css|ui\.js)$/.test(
    file
  );
const format = JSON.parse(readFileSync('.prettierrc.json', 'utf8'));
for (const file of selected) {
  if (generated(file)) continue;
  const source = read(file);
  const full = !changed || added.has(file);
  const front = /^(?:apps|pmo|packages)\//.test(file);
  const lines = new Set();
  if (!full)
    for (const [, first, count] of git('diff', ...diff, '--unified=0', '--', file).matchAll(
      /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm
    )) {
      for (let i = 0; i < Number(count ?? 1); i++) lines.add(Number(first) + i);
    }
  const scope = (first, last = first) => {
    if (full || !first) return true;
    for (let n = first; n <= last; n++) if (lines.has(n)) return true;
    return false;
  };
  if (/\.css$/.test(file)) {
    const lint = await stylelint.lint({ code: source, codeFilename: file, ignoreDisables: true });
    for (const m of lint.results.flatMap((r) => r.warnings))
      if (scope(m.line, m.endLine)) errors.push(file + ':' + m.line + ' ' + m.text);
  } else if (!file.endsWith('.html')) {
    const [result] = await eslint.lintText(source, { filePath: file });
    for (const m of result?.messages || [])
      if (m.fatal || scope(m.line)) errors.push(file + ':' + m.line + ' ' + m.message);
  }
  const component =
    /\.[jt]sx$/.test(file) &&
    (/<(?:[a-z]+|[A-Z]\w*)[\s/>]/.test(source) || /(?:Page|View|Screen)\.[jt]sx$/.test(file));
  const domPage =
    /\.[cm]?[jt]s$/.test(file) &&
    ((/(?:^|\/)(?:views?|pages?|screens?)\//.test(file) &&
      /\b(?:document|innerHTML|mountShell|renderList|listPage)\b/.test(source)) ||
      (/(?:^|\/)(?:public|frontend|src)\//.test(file) &&
        /\b(?:createElement|element|mountShell|listPage|renderList)\s*\(|\.innerHTML\s*=/.test(source)));
  if (front && full && (file.endsWith('.html') || component || domPage)) verifyView(file, source);
  if (front && unsafeStyle(source, scope)) errors.push(file + ': inline style bypass');
  if (full && !file.endsWith('.html') && !(await prettier.check(source, { ...format, filepath: file })))
    errors.push(file + ': Prettier');
}
function checkTypes(typed, project) {
  const snapshot = working
    ? null
    : new Set(
        (staged ? git('ls-files', '--cached', '-z') : git('ls-tree', '-r', '--name-only', '-z', 'HEAD'))
          .split('\0')
          .filter(Boolean)
      );
  const cache = new Map();
  const local = (f) => {
    const path = relative(process.cwd(), f).replaceAll('\\', '/');
    // TypeScript probes the dependency directory itself before its children.
    return snapshot && !isAbsolute(path) && !path.startsWith('../') && !/(^|\/)node_modules(\/|$)/.test(path)
      ? path
      : null;
  };
  const allowed = (f) =>
    !/(?:^|\/)(?:\.env[^/]*|private|credentials?|secrets?|archive|dist|artifacts)(?:\/|$)/.test(f) &&
    (syntax.test(f) || /(^|\/)(?:tsconfig|package)\.json$/.test(f));
  const readSource = (f) => {
    const path = local(f);
    if (path === null) return ts.sys.readFile(f);
    if (!snapshot.has(path) || !allowed(path)) return;
    if (!cache.has(path)) cache.set(path, read(path));
    return cache.get(path);
  };
  // TypeScript treats directory includes as recursive and resolves exclusions
  // relative to the declaring project. Traverse only the selected Git tree.
  const directories = new Map();
  if (snapshot)
    for (const file of snapshot) {
      if (!allowed(file)) continue;
      let path = '';
      for (const name of file.split('/')) {
        if (!directories.has(path)) directories.set(path, { files: [], directories: [] });
        const entry = directories.get(path);
        path = path ? path + '/' + name : name;
        if (path === file) entry.files.push(name);
        else if (!directories.has(path)) entry.directories.push(name);
      }
    }
  const configFile = ts.readConfigFile('tsconfig.json', readSource);
  if (configFile.error) throw Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, ' '));
  const config = ts.parseJsonConfigFileContent(
    configFile.config,
    {
      ...ts.sys,
      readFile: readSource,
      readDirectory: (dir, exts, excludes, includes, depth) => {
        if (!snapshot) return ts.sys.readDirectory(dir, exts, excludes, includes, depth);
        return ts.matchFiles(
          dir,
          exts,
          excludes,
          includes,
          ts.sys.useCaseSensitiveFileNames,
          process.cwd(),
          depth,
          (path) => directories.get(local(path)) ?? { files: [], directories: [] },
          (path) => path
        );
      },
    },
    '.'
  );
  assert.equal(config.options.strict, true, 'TypeScript strict must stay enabled');
  const host = ts.createCompilerHost(config.options);
  host.readFile = readSource;
  host.fileExists = (f) => {
    const path = local(f);
    return path === null ? ts.sys.fileExists(f) : allowed(path) && snapshot.has(path);
  };
  host.directoryExists = (f) => {
    const path = local(f);
    return path === null ? ts.sys.directoryExists(f) : !path || directories.has(path);
  };
  const entrypoints = Array.from(new Set([...typed, ...(project ? config.fileNames : [])]));
  const program = ts.createProgram(entrypoints, config.options, host);
  const diagnostics = [
    ...config.errors.filter((d) => project || d.code !== 18003),
    ...ts.getPreEmitDiagnostics(program),
  ];
  for (const d of diagnostics) {
    const loc =
      d.file && d.start !== undefined
        ? d.file.fileName + ':' + (d.file.getLineAndCharacterOfPosition(d.start).line + 1) + ' '
        : '';
    errors.push(loc + ts.flattenDiagnosticMessageText(d.messageText, ' '));
  }
}
if (changed) {
  const typed = relevant.filter((f) => /\.[cm]?tsx?$/.test(f));
  const project = args.includes('--project') && files.length > 0;
  if (typed.length || project) checkTypes(typed, project);
}
if (args.includes('--self-test')) {
  assert.deepEqual(
    measure(
      '<form><button onClick={()=>run()} className={ok?"ui-button a":"ui-button"}/></form>',
      'Page.jsx'
    ),
    { count: 2, reused: 1 }
  );
  assert.deepEqual(measure('<button class="ui-button"></button><input>'), { count: 2, reused: 1 });
  assert.deepEqual(measure('<!-- <button class="ui-button"> --><button data-class="ui-button">'), {
    count: 1,
    reused: 0,
  });
  assert.deepEqual(
    measure(
      "const b=document.createElement('button');b.className='ui-button';element('nav','ui-nav');React.createElement('table',{});",
      'page.js'
    ),
    { count: 3, reused: 2 }
  );
  assert.ok(unsafeStyle('<div style="color:#eef">'));
  assert.ok(unsafeStyle('<div style="padding-left:-2rem">'));
  assert.ok(unsafeStyle("node.style.setProperty('gap','8px')"));
  assert.ok(!unsafeStyle('<div style="color:var(--ui-text)">'));
  const styles = await stylelint.lint({
    code: '.bad {color:#abc; padding:12px; margin:0 10px; background:rgb(2 2 2)}',
    codeFilename: 'apps/client/public/view.css',
  });
  assert.ok(styles.results[0].warnings.length >= 4, JSON.stringify(styles.results[0].warnings));
  const variants = await stylelint.lint({
    code: '.bad { --distance: 2rem; margin: -5px; gap: 10%; color:color(display-p3 1 0 1) }',
    codeFilename: 'apps/client/public/foundation/tokens.css',
  });
  assert.ok(variants.results[0].warnings.length >= 4, JSON.stringify(variants.results[0].warnings));
  const [inline] = await eslint.lintText(
    'export const Page=()=> <section style={{color:"#acf",padding:12}} />',
    { filePath: 'apps/client/public/BadPage.jsx' }
  );
  assert.ok(
    inline.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length >= 2,
    JSON.stringify(inline.messages)
  );
}
const count = results.reduce((s, r) => s + r.count, 0),
  reused = results.reduce((s, r) => s + r.reused, 0);
console.log(
  'Frontend',
  selected.length,
  'files;',
  results.length,
  'views;',
  reused + '/' + count,
  'standard controls'
);
if (args.includes('--details')) console.log(results);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
