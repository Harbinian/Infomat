// Static adapters for the currently supported Express, native HTTP and Vite dispatchers.
// Never import the applications. Several entry points start storage or listeners on import.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const verbs = /^(?:get|post|put|patch|delete|head)$/;
const mountPoints = {
  'enterpriseAccounts.js': '/api/master/accounts',
  'enterpriseRegistry.js': '/api/master/registry',
  'enterpriseEditions.js': '/api/master/editions',
  'directoryIntegration.js': '/api/integration/v1',
};
function visit(node, run) {
  run(node);
  ts.forEachChild(node, (child) => visit(child, run));
}

// Expand literal Express routes, the three for-of declarations and the import prefix.
function express(files) {
  const found = new Set();
  function append(method, path) {
    const canonical = path.replace(/:(\w+)/g, '{$1}').replace(/\/$/, '');
    if (canonical.startsWith('/api/')) found.add(method.toLowerCase() + ' ' + canonical);
  }
  for (const [file, source] of files) {
    const name = file.split('/').at(-1);
    if (['org.js', 'directory.js'].includes(name)) continue;
    const prefix = mountPoints[name] || '';
    if (prefix)
      assert.ok(
        [...files.values()].some((f) => f.text.includes("'" + prefix + "'")),
        'Unverified mount ' + prefix
      );
    visit(source, (node) => {
      if (!ts.isCallExpression(node)) return;
      const call = node.expression.getText();
      if (call === 'mountCompatibilityRoutes') {
        const [base, router, allowed] = node.arguments;
        const route = router.arguments[0].text.split('/').at(-1) + '.js';
        const implementation = [...files].find(([p]) => p.endsWith('/' + route))[1];
        const supported = new Set();
        visit(implementation, (action) => {
          if (ts.isCallExpression(action) && action.expression.getText().startsWith('router.')) {
            supported.add(action.expression.name.text.toUpperCase() + ' ' + action.arguments[0]?.text);
          }
        });
        for (const item of allowed.arguments[0].elements) {
          const [method, path] = item.text.split(' ');
          assert(supported.has(item.text), 'Inactive compatibility route ' + item.text);
          append(method, base.text + path);
        }
        return;
      }
      if (!/^(?:app|router)\./.test(call) || !verbs.test(node.expression.name?.text)) return;
      const method = node.expression.name.text;
      const path = node.arguments[0];
      if (ts.isStringLiteral(path)) append(method, prefix + path.text);
      else if (ts.isTemplateExpression(path) && name === 'batch-import.cjs') {
        const base = source.text.match(/const\s+prefix\s*=\s*'([^']+)'/)[1];
        append(method, base + path.templateSpans[0].literal.text);
      } else if (ts.isBinaryExpression(path) && ts.isStringLiteral(path.left) && prefix) {
        const loop = ts.findAncestor(node, ts.isForOfStatement);
        assert(loop && ts.isArrayLiteralExpression(loop.expression), 'Unresolved route loop ' + file);
        for (const key of loop.expression.elements) append(method, prefix + path.left.text + key.text);
      } else assert(!prefix && !path.getText().includes('/api/'), 'Unresolved route ' + file);
    });
  }
  return found;
}

// Native dispatchers share GET guards, regex captures, and explicit forwarded routes.
function native(files, id) {
  const found = new Set();
  const add = (path, methods = 'get') => {
    for (const method of methods.split(' ')) found.add(method + ' ' + path);
  };
  for (const [file, source] of files) {
    if (id === 'portal-changes') {
      if (!file.endsWith('/changes/api.mjs')) continue;
      const root = source.text.match(/pathname\.slice\('([^']+)'\.length\)/)[1];
      visit(source, (node) => {
        if (!ts.isStringLiteral(node) || !/^\/[a-z-]+$/.test(node.text)) return;
        if (node.text === '/tickets') add(root + node.text, 'get post');
        else add(root + node.text, ['/webhook', '/files'].includes(node.text) ? 'post' : 'get');
      });
      const ticket = root + '/tickets/{id}';
      add(ticket);
      const operations = source.text.match(/\((submit\|[a-z|]+)\|files/)[1].split('|');
      for (const operation of operations) add(ticket + '/' + operation, 'post');
      add(ticket + '/files/{digest}');
      continue;
    }
    if (file.endsWith('pmoProjectRewardsPlugin.js')) {
      assert(source.text.includes("'/api/deployment'") && source.text.includes("'/project-rewards'"));
      add('/project-rewards/api/deployment', 'get head post');
      continue;
    }
    if (file.includes('/plugins/') && file.endsWith('Plugin.js')) {
      const base = source.text.match(/const API_ROOT\s*=\s*'([^']+)'/)[1];
      add(base, 'get post');
      add(base + '/{id}', base.endsWith('deliverables') ? 'get put' : 'put');
      for (const [, suffix, method] of source.text.matchAll(
        /rest\s*===\s*'(\/[^']+)'\s*&&\s*req.method\s*===\s*'(\w+)'/g
      )) {
        add(base + suffix, method.toLowerCase());
      }
      if (base.endsWith('deliverables')) {
        const names = source.text.match(/\((raw\|[a-z|-]+)\)/)[1].split('|');
        for (const name of names) add(base + '/{id}/' + name, name === 'raw' ? 'get' : 'post');
      }
      continue;
    }
    const rewards = file.includes('/project-rewards-service/');
    const order = file.includes('/order-reconciliation-service/');
    const shared = file.endsWith('/data-lineage-review-service/server.mjs');
    if (shared && id === 'data-map') continue;
    const prefix = rewards ? '/project-rewards' : '';
    visit(source, (node) => {
      if (!ts.isStringLiteral(node)) return;
      const path = node.text;
      if (
        !(path.startsWith('/api/') && !path.endsWith('/')) &&
        !['/healthz', '/architecture/dataset'].includes(path)
      )
        return;
      if (order && (path === '/api/material-readiness/check') !== (id === 'kitting-check')) return;
      // The responsibility-only listener redirects this desktop atlas view to the map.
      if (
        id === 'field-responsibility-review' &&
        file.endsWith('/web.mjs') &&
        path === '/architecture/dataset'
      )
        return;
      if (shared && ['/api/lineage/relations', '/api/lineage-candidates/validate'].includes(path)) return;
      if (ts.isCallExpression(node.parent) && node.parent.expression.getText().endsWith('startsWith')) return;
      // The download route stores the path and method check in a boolean before dispatch.
      const condition =
        id === 'process-joint-review' && path === '/api/intake/download'
          ? ts.findAncestor(node, ts.isVariableDeclaration)?.initializer?.getText() || ''
          : ts.findAncestor(node, ts.isIfStatement)?.expression.getText() || '';
      let methods = condition.match(/method\s*===\s*'([A-Z]+)'/)?.[1].toLowerCase() || 'get';
      if (rewards && ['/api/session', '/api/session/logout', '/api/movements'].includes(path)) {
        methods = path === '/api/session' ? 'get post' : 'post';
      }
      if (['/api/session', '/api/approved-archive', '/api/atlas/reviews'].includes(path))
        methods = 'get post';
      if (path === '/api/architecture/reviews' && id === 'data-map') methods = 'get post';
      if (path === '/api/material-readiness/check') methods = 'post';
      add(prefix + path, methods);
    });
  }
  const resources = {
    'order-reconciliation': ['/api/batches/{id}', '/api/batches/{id}/anomalies'],
    'process-joint-review': ['/api/materials/{id}', '/api/review-support/{sha256}'],
    'field-responsibility-review': ['/api/collection-batches/{id}/report.csv'],
  };
  for (const path of resources[id] ?? []) add(path);
  // The staged review service may predate the intake module in the working tree.
  if (id === 'process-joint-review' && files.has('apps/process-review-service/intake.mjs'))
    add('/api/intake/files/{id}');
  if (id === 'pmo-board') {
    const root = '/project-rewards/api/';
    add(root + 'evaluation/{key}', 'get post');
    add(root + 'evaluation/{milestone}/{action}', 'post');
    add(root + 'milestones/{id}/settlement');
    for (const action of ['acceptance', 'results', 'payment'])
      add(root + 'milestones/{id}/' + action, 'post');
  }
  if (['field-responsibility-review', 'data-map'].includes(id)) {
    const map = id === 'data-map';
    add('/api/fields/{id}/name-reference');
    add('/api/fields/{id}/' + (map ? 'governance' : 'matrix'), 'get post');
    for (const path of ['/api/items/{id}/reviews', '/api/lineage/relations/{id}'])
      add(path, map ? 'get post' : 'get');
    if (map) add('/api/lineage/relations', 'post');
  }
  return found;
}

// Include dynamic guards and request/response expressions even where they cannot
// be reduced to a literal route. Keep prose, source positions and whitespace out.
const print = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
function surface(source) {
  const entries = [];
  const add = (node) => entries.push(print.printNode(ts.EmitHint.Unspecified, node, source));
  if (source.fileName.endsWith('.json')) return [JSON.stringify(JSON.parse(source.text))];
  visit(source, (node) => {
    if (
      ts.isIfStatement(node) &&
      /\b(method|pathname|path|rest|action|route|searchParams|headers|params|query|body|payload|input)\b/.test(
        node.expression.getText()
      )
    ) {
      add(node.expression);
    }
    if (ts.isStringLiteral(node) && node.text.startsWith('/api/')) entries.push(node.text);
    if (ts.isRegularExpressionLiteral(node) && /api|DLV-|tickets/.test(node.text)) entries.push(node.text);
    // Preserve expressions and types, including nested objects, spreads and aliasing.
    // A field list alone cannot distinguish {count: 0} from {count: '0'}.
    if (ts.isReturnStatement(node) && node.expression) add(node.expression);
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) add(node.body);
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      (ts.isObjectLiteralExpression(node.initializer) ||
        ts.isObjectBindingPattern(node.name) ||
        /\b(req|request|params|query|body|payload|input)\b/.test(node.initializer.getText()))
    )
      add(node);
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) add(node);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
    )
      add(node);
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      /^(?:(?:req|request)\.(?:body|params|query|headers)|body|payload|input)\b/.test(node.getText())
    )
      add(node);
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      if (
        /^(?:router|app)\.(?:get|post|patch|delete|put|head|options|use|all|route)$/.test(call) &&
        node.arguments.length
      ) {
        entries.push(call);
        add(node.arguments[0]);
      }
      if (
        /^(?:send|json|reply|result|errorJson)$|\.(?:json|send|sendStatus|status|single|writeHead|setHeader|end)$|^(?:url.searchParams|params|search|form)\.get$/.test(
          call
        )
      ) {
        add(node);
      }
    }
  });
  return entries;
}

export function inspect(id, spec, readSource = (path) => readFileSync(path, 'utf8')) {
  const files = new Map();
  for (const path of spec['x-sources']) {
    assert(
      /^(?:apps|pmo)\/(?:[\w-]+\/)+[\w.-]+\.(?:[cm]?[jt]s|[jt]sx|schema\.json)$/.test(path),
      'Invalid source path'
    );
    assert(!files.has(path), 'Duplicate source ' + path);
    // Infer JSX, TSX, JSON and both module dialects from the same file name as the candidate scan.
    const source = ts.createSourceFile(
      path,
      readSource(path).replace(/\r\n/g, '\n'),
      ts.ScriptTarget.Latest,
      true
    );
    assert(!source.parseDiagnostics.length, 'Cannot parse ' + path);
    files.set(path, source);
  }
  const routes = ['mdm-platform', 'org-directory', 'process-editor'].includes(id)
    ? express(files)
    : native(files, id);
  const signatures = [...files].map(([path, source]) => [path, surface(source)]);
  // A symbol check catches typos and removals. It cannot infer a branch's return type.
  const names = new Set();
  const bindings = new Map();
  for (const source of files.values())
    visit(source, (node) => {
      if (ts.isIdentifier(node) || ts.isStringLiteral(node)) names.add(node.text);
      if (
        ts.isCallExpression(node) &&
        node.expression.getText() === 'res.json' &&
        ts.isIdentifier(node.arguments[0])
      ) {
        const route = ts.findAncestor(
          node,
          (ancestor) => ts.isCallExpression(ancestor) && ancestor.expression.getText() === 'app.get'
        );
        if (route) bindings.set(node.arguments[0].text, route.arguments[0].text);
      }
    });
  return {
    routes,
    names,
    bindings,
    hash: createHash('sha256').update(JSON.stringify(signatures)).digest('hex'),
  };
}
