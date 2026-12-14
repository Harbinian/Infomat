// Discover changed producers independently of the curated route adapters.
// A newly created router or DTO would otherwise be absent from x-sources.
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import ts from 'typescript';

// These are separate interfaces with their own schema and verification commands.
const separate = new Set([
  'apps/order-reconciliation-service/ops-access.mjs',
  'apps/order-reconciliation-service/ops-recovery.mjs',
  'apps/order-reconciliation-service/shared-kernel.mjs',
  'apps/order-reconciliation-service/result-maintenance.mjs',
  'apps/order-reconciliation-service/source-read.mjs',
  'apps/order-reconciliation-service/source-read.schema.json',
  'apps/order-reconciliation-service/source-read.validator.cjs',
  'apps/order-reconciliation-service/source-gateway.mjs',
]);
// Storage DDL, directory connection layout and local app configuration.
// Still inspect these files for new HTTP registrations.
const infrastructure = new Set([
  'apps/mdm-platform/server/enterpriseSchema.js',
  'apps/mdm-platform/server/pairedRelations.js',
  'apps/mdm-platform/shared/paired-storage.schema.json',
  'apps/organization-directory-service/mysql-layout.cjs',
  'apps/data-map-service/config.mjs',
]);

const linkedOnly = (path) => /(?:^|\/)(?:public|client|web|frontend)\/|\.[jt]sx$/.test(path);
const codeExtensions = ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.jsx', '.tsx'];

export function privateInput(path) {
  return /(?:^|\/)(?:\.|(?:private|secrets?|credentials?)(?:\/|\.))|\.(?:private|local|secrets?|credentials?)\./i.test(
    path
  );
}

function inScope(path, roots) {
  return (
    roots.some((root) => path.startsWith(root)) &&
    !separate.has(path) &&
    /\.(?:[cm]?[jt]s|[jt]sx|schema\.json)$/.test(path) &&
    !/(?:^|\/)(?:__tests__|tests?|testdata|fixtures?|scripts|node_modules|dist|coverage|vendor)\//.test(
      path
    ) &&
    !privateInput(path) &&
    !/(?:^|\/)(?:verify[-.]|check-workspace|workspace-edge)|\.(?:test|spec)\./.test(path)
  );
}

function visit(node, run) {
  run(node);
  ts.forEachChild(node, (child) => visit(child, run));
}

function parse(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  assert(!source.parseDiagnostics.length, 'Cannot inspect changed file ' + path);
  return source;
}

function dependencies(path, source, imports, available, checkImport) {
  visit(source, (node) => {
    if (!ts.isStringLiteralLike(node) || !node.text.startsWith('.')) return;
    const parent = node.parent;
    if (
      !(
        (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
        parent.moduleSpecifier === node
      ) &&
      !(
        ts.isCallExpression(parent) &&
        parent.arguments[0] === node &&
        /^(?:require|import)$/.test(parent.expression.getText())
      )
    )
      return;
    if (available) {
      const clause = parent.importClause;
      const names = clause?.namedBindings?.elements ?? parent.exportClause?.elements;
      if (
        parent.isTypeOnly ||
        clause?.isTypeOnly ||
        (!clause?.name && names?.length && names.every((part) => part.isTypeOnly))
      )
        return;
    }
    const name = posix.join(posix.dirname(path), node.text);
    if (checkImport && !privateInput(name)) checkImport(name, node);
    if (!imports) return;
    imports.add(name);
    if (!posix.extname(name)) {
      for (const ext of codeExtensions) {
        imports.add(name + ext);
        imports.add(posix.join(name, 'index' + ext));
      }
    } else if (available && !available.has(name) && /\.jsx?$/.test(name)) {
      imports.add(name.replace(/\.jsx?$/, '.ts'));
      imports.add(name.replace(/\.jsx?$/, '.tsx'));
    }
  });
}

// Check direct JS dependencies by name only. A file installed locally must
// never fill a hole in the index or the commit being reviewed.
function checkRuntimeSources(paths, available, load) {
  const missing = [];
  for (const path of paths) {
    if (!available.has(path) || !/\.[cm]?js$/.test(path)) continue;
    dependencies(path, load(path), null, available, (name, node) => {
      if (available.has(name)) return;
      if (ts.isCallExpression(node.parent)) {
        if (node.parent.expression.kind === ts.SyntaxKind.ImportKeyword) return;
        if (ts.findAncestor(node, (parent) => ts.isTryStatement(parent) && !!parent.catchClause)) return;
        const suffixes = [
          '.js',
          '.json',
          '.node',
          '/index.js',
          '/index.json',
          '/index.node',
          '/package.json',
        ];
        if (suffixes.some((suffix) => available.has(name + suffix))) return;
      }
      if (!posix.extname(name) || /\.[cm]?js$/.test(name)) missing.push(path + ' -> ' + node.text);
    });
  }
  if (missing.length) throw Error('Missing runtime module: ' + missing.join(', '));
}

// A web module is a candidate only when a registered source can reach it
// through static relative imports. Never resolve arbitrary paths on disk.
function reachable(roots, candidates, sources, available, load) {
  const active = roots.filter((root) => candidates.some((path) => linkedOnly(path) && path.startsWith(root)));
  const queue = new Set([...sources].filter((path) => active.some((root) => path.startsWith(root))));
  const found = new Set();
  for (const path of queue) {
    if (!available.has(path) || path.endsWith('.json') || !inScope(path, roots)) continue;
    found.add(path);
    dependencies(path, load(path), queue, available);
  }
  return found;
}

function inspectCandidate(source, linked) {
  let api = false,
    dispatch = false,
    register = false,
    server = false,
    model = false;
  visit(source, (node) => {
    if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateHead(node)) {
      if (node.text.replaceAll('\\', '').includes('/api/')) api = true;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      /^(?:method|pathname|writeHead|sendStatus)$/.test(node.name.text)
    )
      dispatch = true;
    if (ts.isBinaryExpression(node) && /^(?:method|path|pathname|route|rest)$/.test(node.left.getText()))
      dispatch = true;
    if (ts.isNewExpression(node) && node.expression.getText() === 'Response') server = dispatch = true;
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      const fn = node.expression;
      const method = ts.isElementAccessExpression(fn) ? fn.argumentExpression.text : fn.name?.text;
      const [first, handler] = node.arguments;
      if (
        /^(?:head|options|get|put|post|patch|delete|route|all|use)$/.test(method) &&
        (method === 'route' || handler) &&
        first &&
        ts.isStringLiteralLike(first) &&
        first.text.startsWith('/')
      ) {
        const callback = handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler));
        const router = /^(?:app|router|server|fastify|routes|endpoint|r)$/.test(fn.expression?.getText());
        if (first.text.startsWith('/api/') && (!linked || router || callback))
          throw Error('Unregistered API router ' + source.fileName);
        if (callback && (router || handler.parameters.length >= 2)) server = register = true;
      }
      if (
        /^(?:res|response|reply)\.(?:writeHead|sendStatus|end|send|status|setHeader)$/.test(call) ||
        (/^(?:send|json|reply|errorJson)$/.test(call) && /^(?:res|response|reply)$/.test(first?.getText())) ||
        call === 'Response.json' ||
        (/^(?:res|response|reply)\.json$/.test(call) && node.arguments.length)
      )
        server = dispatch = true;
      if (/^(?:express\.Router|Router)$/.test(call)) server = true;
      if (
        /^(?:app|router|server|api|fastify)(?:\.\w+\(.*\))?\.(?:post|put|patch|delete|all|route|use)$/.test(
          call
        ) ||
        (/^(?:res|response)\.(?:json|send|sendStatus|writeHead|status)$/.test(call) &&
          node.arguments.length) ||
        (/^(?:app|router|server|api|fastify)\.get$/.test(call) && node.arguments.length > 1) ||
        /^(?:express\.Router|Router)$/.test(call)
      )
        register = true;
      if (/^(?:send|json|reply|errorJson)$|(?:res|response)\.(?:status|json|send|end)$/.test(call))
        dispatch = true;
      if (/\.(?:post|put|patch|delete|get|route|use)$/.test(call) && node.arguments.length > 1)
        dispatch = true;
    }
    if (
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression)) ||
      (ts.isArrowFunction(node) &&
        ts.isParenthesizedExpression(node.body) &&
        ts.isObjectLiteralExpression(node.body.expression)) ||
      (ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)) ||
      (ts.isBinaryExpression(node) && ts.isObjectLiteralExpression(node.right))
    )
      model = true;
  });
  return { route: (!linked || server) && (register || (api && dispatch)), model };
}

export function checkCandidates(
  files,
  sources,
  read,
  available = new Set([...sources, ...files]),
  runtimeSources = []
) {
  const roots = [
    ...new Set(
      [...sources].map((path) =>
        path.startsWith('apps/infomat-portal/changes/')
          ? 'apps/infomat-portal/changes/'
          : path.split('/').slice(0, 2).join('/') + '/'
      )
    ),
  ];
  const candidates = [...files].filter((path) => !sources.has(path) && inScope(path, roots));
  const parsed = new Map();
  function load(path) {
    if (!parsed.has(path)) parsed.set(path, parse(path, read(path)));
    return parsed.get(path);
  }
  checkRuntimeSources(runtimeSources, available, load);
  const linked = reachable(roots, candidates, sources, available, load);
  const imports = new Set(),
    missing = new Map();
  const possibleModels = [];
  for (const path of candidates) {
    if (linkedOnly(path)) {
      if (linked.has(path) && inspectCandidate(load(path), true).route) missing.set(path, 'router');
      continue;
    }
    if (
      !infrastructure.has(path) &&
      /\.schema\.json$|(?:^|\/)[^/]*(?:models?|dto|schema|contract|serializer|request|response)\.[cm]?[jt]s$/i.test(
        path
      )
    ) {
      missing.set(path, 'model or schema');
      continue;
    }
    if (path.endsWith('.json')) continue;
    const source = load(path);
    const { route, model } = inspectCandidate(source, false);
    if (route) missing.set(path, 'router');
    else if (model && !infrastructure.has(path)) possibleModels.push(path);
    dependencies(path, source, imports);
  }
  if (possibleModels.length) {
    for (const path of sources) {
      if (
        !roots.some((root) => path.startsWith(root) && possibleModels.some((item) => item.startsWith(root)))
      )
        continue;
      if (!path.endsWith('.json')) dependencies(path, load(path), imports);
    }
    for (const path of possibleModels) if (imports.has(path)) missing.set(path, 'imported object producer');
  }
  if (missing.size)
    throw Error(
      'Review and add changed API sources to x-sources: ' +
        [...missing].map(([path, reason]) => path + ' (' + reason + ')').join(', ')
    );
}

export function candidateSelfTest() {
  const root = 'apps/contract-fixture/';
  const file = root + 'server.mjs';
  const sources = new Set([file]);
  const runtime = (code, ...targets) =>
    checkCandidates([], sources, () => code, new Set([file, ...targets.map((name) => root + name)]), sources);
  runtime("require('./helpers');require('./series')", 'helpers.js', 'series/index.js');
  runtime("import('./lazy.mjs'); try { require('./optional.js') } catch {}");
  runtime("import './private/config.js'; require('./settings.local.js')");
  assert.throws(() => runtime("export * from './missing.mjs'"), /Missing runtime module/);
  assert.throws(() => runtime("require('./absent')"), /Missing runtime module/);
  assert.throws(() => runtime("require('../../scripts/shared')"), /Missing runtime module/);
  assert.throws(() => runtime("import './helper'", 'helper.js'), /Missing runtime module/);
  const check = (name, code) =>
    checkCandidates([root + name], sources, (path) =>
      path === file ? "import {make} from './payload.mjs'" : code
    );
  check('public/app.js', "fetch('/api/new')");
  check('style.js', 'export const colors={blue:1}');
  check('server.mjs', '');
  assert.throws(() => check('routes.js', "router.post('/api/new',save)"), /router/);
  assert.throws(
    () => check('handler.js', 'export function handler(req,res){res.json({newField:true})}'),
    /router/
  );
  assert.throws(
    () => check('next.mjs', "if(req.method==='GET' && /^\\/api\\/new/.test(path)) reply(res,200,{})"),
    /router/
  );
  assert.throws(() => check('new-model.ts', 'export interface Request { field:string }'), /model or schema/);
  assert.throws(() => check('response.schema.json', '{}'), /model or schema/);
  assert.throws(() => check('payload.mjs', 'export const make=()=>({count:"changed"})'), /imported object/);
  const native = "export function handle({url},reply){if(url==='/api/new')reply.end('ok')}";
  assert.throws(() => check('handler.js', native), /router/);
  assert.throws(() => check('routes.js', "r.get('/users',(req,reply)=>reply.end('ok'))"), /router/);
  const browser = "const res=await fetch('/api/new'); await res.json(); client.get('/api/items',{params:{}})";
  const registration = "app.get('/api/new',handler)";
  const linked = (leaf, code, edge) => {
    const chain = new Map([
      [
        file,
        "import './index'; import './private/config.js'; import './settings.local.js'; import './.env.js';",
      ],
      [root + 'index.ts', "export * from './server.mjs'; " + edge],
      [root + leaf, code],
    ]);
    const names = new Set([
      ...chain.keys(),
      root + 'private/config.js',
      root + 'settings.local.js',
      root + '.env.js',
    ]);
    checkCandidates(
      [root + leaf],
      sources,
      (path) => {
        assert(chain.has(path), 'Unexpected read of ' + path);
        return chain.get(path);
      },
      names
    );
  };
  assert.throws(() => linked('web/routes.js', registration, "export * from './web/routes.js'"), /router/);
  assert.throws(
    () => linked('frontend/api/index.tsx', 'const view=<p />;' + registration, "require('./frontend/api')"),
    /router/
  );
  assert.throws(
    () => linked('views/routes.tsx', 'const view=<p />;' + native, "import './views/routes.js'"),
    /router/
  );
  assert.throws(() => linked('public/server.jsx', native, "import('./public/server.jsx')"), /router/);
  linked('web/client.tsx', browser, "import './web/client.tsx'");
  linked('web/unrelated.tsx', registration, "import type {Entry} from './web/unrelated'");
  linked('web/unrelated.tsx', registration, "export {type Entry} from './web/unrelated'");
  linked('web/unrelated.tsx', registration, "const label='./web/unrelated.tsx'");
  linked('web/unrelated.tsx', registration, "import('./web/'+key)");
}
