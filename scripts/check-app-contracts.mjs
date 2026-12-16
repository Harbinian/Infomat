// node scripts/check-app-contracts.mjs [--base <ref>] [--generate] [--self-test] | --staged | --committed --base <ref>
// Inputs: local OpenAPI files, portal catalog and JS sources. By default only check.
// --base alone compares the working tree. CI adds --committed for a read-only HEAD snapshot.
// --generate writes client types/validators to artifacts/app-contracts, never a database.
// --self-test includes offline mutation tests. No imports of application code or HTTP requests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import Ajv from 'ajv/dist/2020.js';
import standalone from 'ajv/dist/standalone/index.js';
import ucs2 from 'ajv/dist/runtime/ucs2length.js';
import openapiTS, { astToString } from 'openapi-typescript';
import ts from 'typescript';
import { inspect } from '../architecture/contracts/inspect.mjs';
import {
  checkCandidates as checkSources,
  candidateSelfTest,
  privateInput,
} from '../architecture/contracts/candidates.mjs';

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    committed: { type: 'boolean' },
    staged: { type: 'boolean' },
    generate: { type: 'boolean' },
    'self-test': { type: 'boolean' },
  },
});
const folder = 'architecture/contracts/';
const output = 'artifacts/app-contracts/';
const optionalSources = new Map([
  ['warehouse-order-trace', 'apps/u8-stock-order-query/'],
  ['portal-changes', 'apps/infomat-portal/changes/'],
]);
const git = (...args) =>
  // An ordinary diff against HEAD can otherwise refresh cached file stats.
  execFileSync('git', ['--no-optional-locks', '-c', 'diff.autoRefreshIndex=false', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
const catalogPath = 'apps/infomat-portal/portal-catalog.json';
if (values.staged) assert.equal(Object.keys(values).length, 1, 'Use --staged by itself');
if (values.committed)
  assert(values.base && Object.keys(values).length === 2, 'Use --committed with --base REF only');
// An empty Git revision means the index in :path. A null revision means local files.
const revision = values.committed ? git('rev-parse', '--verify', 'HEAD^{commit}') : values.staged ? '' : null;
const working = revision === null;
const changed = values.staged
  ? new Set(git('diff', '--cached', '--no-renames', '--name-only', '-z', '--').split('\0').filter(Boolean))
  : null;
const cache = new Map();
const root = working && realpathSync('.');
function readText(path) {
  if (!cache.has(path)) {
    assert(!privateInput(path), 'Private paths are not valid contract inputs');
    if (working)
      assert.equal(
        relative(root, realpathSync(path)).replaceAll('\\', '/'),
        path,
        'Unexpected source redirection'
      );
    cache.set(path, working ? readFileSync(path, 'utf8') : git('show', revision + ':' + path));
  }
  return cache.get(path);
}
const read = (path) => JSON.parse(readText(path));
const excluded = new Map([
  ['field-value-analysis', 8080],
  ['dept-functions-ref', 9999],
  ['infomat-code-map', 18080],
]);
const inventory = (
  working
    ? readdirSync(folder)
    : (values.staged
        ? git('ls-files', '-z', '--', folder)
        : git('ls-tree', '-r', '--name-only', '-z', revision, '--', folder)
      )
        .split('\0')
        .map((path) => path.slice(folder.length))
)
  .filter((file) => file.endsWith('.openapi.json'))
  .sort();
const all =
  !changed ||
  [
    catalogPath,
    folder + 'inspect.mjs',
    folder + 'candidates.mjs',
    'scripts/check-app-contracts.mjs',
    'scripts/check-app-contracts-selftest.mjs',
  ].some((path) => changed.has(path));
function relates(files, doc, sources) {
  return files.has(doc) || sources.some((source) => files.has(source));
}
const documents = all
  ? inventory
  : inventory.filter((file) => relates(changed, folder + file, read(folder + file)['x-sources']));
const ref = values.staged ? 'HEAD' : values.base;
const base = ref && git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
const previousFiles = base
  ? git('ls-tree', '-r', '--name-only', '-z', base, '--', folder)
      .split('\0')
      .filter(
        (p) =>
          p.endsWith('.openapi.json') && (all || changed.has(p) || documents.includes(p.slice(folder.length)))
      )
  : [];
for (const file of previousFiles)
  assert(inventory.includes(file.slice(folder.length)), 'Removed API document ' + file);
// Check additions before the staged fast path. A new router will not be in
// any previously registered x-sources list. Use the same snapshot as readText.
// A developer running --generate or --self-test in a Git checkout should get
// the same new-file protection as --base HEAD before any artifact is emitted.
if ((base || existsSync('.git')) && inventory.length) {
  const sources = new Set(inventory.flatMap((file) => read(folder + file)['x-sources']));
  const roots = [...new Set([...sources].map((path) => path.split('/').slice(0, 2).join('/') + '/'))];
  const candidates = new Set(
    git(
      'diff',
      ...(values.staged ? ['--cached'] : working ? [base ?? 'HEAD'] : [base, revision]),
      '--no-renames',
      '--diff-filter=ACMRT',
      '--name-only',
      '-z',
      '--',
      ...roots.flatMap((path) =>
        ['*.mjs', '*.cjs', '*.js', '*.ts', '*.cts', '*.mts', '*.jsx', '*.tsx', '*.schema.json'].map(
          (glob) => path + glob
        )
      )
    ).split('\0')
  );
  // A source can import shared modules outside its application. Only collect
  // names from this snapshot. Candidate reads stay limited to managed roots.
  const tracked = values.committed
    ? git('ls-tree', '-r', '--name-only', '-z', revision)
    : git('ls-files', '--cached', '-z');
  const available = new Set(tracked.split('\0'));
  if (working) {
    for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
      available.add(path);
      if (roots.some((root) => path.startsWith(root))) candidates.add(path);
    }
    for (const path of git('ls-files', '--deleted', '-z').split('\0')) available.delete(path);
  }
  // Deleting a helper can break a registered source without changing that source.
  const removed = changed && [...changed].some((path) => !available.has(path));
  const runtimeSources = removed
    ? sources
    : new Set(documents.flatMap((file) => read(folder + file)['x-sources']));
  checkSources(candidates, sources, readText, available, runtimeSources);
}
if (values['self-test']) {
  candidateSelfTest();
  for (const ext of ['jsx', 'tsx']) {
    const spec = { 'x-sources': ['apps/sample/web/routes.' + ext], paths: { '/api/view': { get: {} } } };
    const readRoute = () => "const view=<p />; app.get('/api/view', handler)";
    const { routes } = inspect('process-editor', spec, readRoute);
    assert.deepEqual(routes, new Set(['get /api/view']));
    dispatchEvidence('process-editor', spec, readRoute);
  }
  const { testContracts } = await import('./check-app-contracts-selftest.mjs');
  await testContracts({
    dispatchEvidence,
    checkSources,
    operationSchemas,
    clients,
    verifyRuntime,
    compatible,
  });
}
if (!all && !documents.length) {
  console.log('No staged application contracts or declared source files changed');
  process.exit(0);
}
const catalog = read(catalogPath).entries;
// These APIs have independent lifecycles and no application card in the portal.
const standalonePorts = new Map([
  ['portal-changes', 8080],
  ['mdm-platform', 3000],
]);
const expected = Array.from(standalonePorts.keys(), (id) => id + '.openapi.json');
for (const entry of catalog) {
  if (excluded.has(entry.id)) assert.equal(entry.port, excluded.get(entry.id));
  else expected.push(entry.id + '.openapi.json');
}
if (all) assert.deepEqual(inventory, expected.sort(), 'Registered applications and API inventory differ');
else for (const file of documents) assert(expected.includes(file), 'Unregistered application API ' + file);

function optionalUnavailable(id) {
  const dir = optionalSources.get(id);
  if (!dir || (working && existsSync(dir))) return false;
  // A partial installation or a deletion from a tracked revision must always fail.
  if (!values.committed && git('ls-files', '--', dir)) return false;
  return [...new Set([revision || 'HEAD', base].filter(Boolean))].every(
    (ref) => !git('ls-tree', '-r', '--name-only', ref, '--', dir)
  );
}

function localResponse(spec, response) {
  if (!response?.$ref) return response;
  const key = /^#\/components\/responses\/([A-Za-z0-9_.-]+)$/.exec(response.$ref)?.[1];
  const available = spec.components?.responses ?? {};
  assert(
    key && Object.keys(response).length === 1 && Object.hasOwn(available, key),
    'Invalid response reference'
  );
  assert(available[key]?.content && !available[key].$ref, 'Invalid response definition');
  return available[key];
}

function compatible(previous, next) {
  for (const source of previous['x-sources'])
    assert(next['x-sources'].includes(source), 'Removed checked source ' + source);
  const version = (spec) => spec.info.version.split('.').map(Number);
  const before = version(previous);
  const after = version(next);
  const delta = after.map((v, i) => v - before[i]).find((v) => v !== 0) || 0;
  assert(
    delta >= 0 &&
      ((isDeepStrictEqual(previous.paths, next.paths) &&
        isDeepStrictEqual(previous.components, next.components)) ||
        delta > 0),
    'Increment the contract version'
  );
  for (const [path, operations] of Object.entries(previous.paths)) {
    for (const [method, old] of Object.entries(operations)) {
      const key = method + ' ' + path;
      const current = next.paths[path]?.[method];
      assert(current && current.operationId === old.operationId, 'Removed or renamed operation ' + key);
      for (const input of old.parameters ?? []) {
        const actual = current.parameters?.find((p) => p.in === input.in && p.name === input.name);
        assert.deepEqual(actual, input, 'Changed parameter ' + input.name + ' on ' + key);
      }
      for (const input of current.parameters ?? []) {
        assert(
          !input.required || old.parameters?.some((p) => p.in === input.in && p.name === input.name),
          'New required parameter on ' + key
        );
      }
      // Preserve generated client contracts. Ambiguous schema changes require a separate versioned path.
      assert.deepEqual(current.requestBody, old.requestBody, 'Changed request body on ' + key);
      for (const [status, response] of Object.entries(old.responses)) {
        assert.deepEqual(
          localResponse(next, current.responses[status]),
          localResponse(previous, response),
          'Changed response ' + status + ' on ' + key
        );
      }
    }
  }
}

function compareRoutes(paths, routes) {
  const declared = Object.entries(paths).flatMap(([path, items]) =>
    Object.keys(items).map((method) => method + ' ' + path)
  );
  assert.deepEqual(new Set(declared), routes, 'Source routes differ from OpenAPI');
}

// inspect() enumerates some native routes by convention. Require independent
// evidence from the actual matcher, even if a new x-signature was supplied.
// Expand only the anchored forms used by these dispatchers. Never execute
// application regular expressions or silently treat an unknown pattern as GET.
function matcherPaths(raw, prefix) {
  assert(/^\/\^.*\$\/u?$/.test(raw), 'Unanchored API matcher ' + raw);
  const pattern = raw
    .slice(2, raw.lastIndexOf('$'))
    .replaceAll('\\/', '/')
    .replaceAll('\\.', '.')
    .replace(/\/\?$/, '')
    .replace(/\(\?<\w+>/g, '(')
    .replace(/(?:\[[^\]]+\]|\\d)(?:\+|\{\d+\})/g, '{}')
    .replace(/(?:DLV-|REL-)\{\}/g, '{}')
    .replace(/^\/api\/intake\/files\/\(draft-\{\}\)$/, '/api/intake/files/{}')
    .replaceAll('({})', '{}');
  const queue = [pattern],
    expanded = new Set();
  let steps = 0;
  while (queue.length) {
    assert(++steps <= 512, 'Matcher is too complex');
    const item = queue.pop();
    const group = /\((?:\?:)?([^()]+)\)(\?)?/.exec(item);
    if (!group) {
      assert(/^\/(?:[a-zA-Z0-9._/-]|\{\})+$/.test(item), 'Unsupported API matcher ' + raw);
      expanded.add(prefix + item);
      continue;
    }
    const choices = group[1].split('|');
    if (group[2]) choices.push('');
    for (const choice of choices)
      queue.push(item.slice(0, group.index) + choice + item.slice(group.index + group[0].length));
    assert(queue.length + expanded.size < 128, 'Too many matcher alternatives');
  }
  return expanded;
}

// Only the method on the same conjunction applies. Another arm of an OR
// may dispatch a different path and method in the same if statement.
function guardMethod(node) {
  for (let child = node; child.parent && !ts.isStatement(child.parent); child = child.parent) {
    const parent = child.parent;
    if (!ts.isBinaryExpression(parent) || parent.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
      continue;
    const other = parent.left === child ? parent.right : parent.left;
    if (other.getText().includes('||')) continue;
    const method = other.getText().match(/\bmethod\s*===?\s*['"]([A-Z]+)['"]/);
    if (method) return method[1].toLowerCase();
  }
}

function dispatchEvidence(id, spec, readSource) {
  const express = ['mdm-platform', 'org-directory', 'process-editor'].includes(id);
  const normalize = (path) => path.replace(/\{\w+\}/g, '{}');
  const declared = new Set(Object.keys(spec.paths).map(normalize));
  assert.equal(declared.size, Object.keys(spec.paths).length, 'Ambiguous templated paths');
  const dynamic = new Set();
  const mounts = new Map([
    ['/api/master/accounts', 'enterpriseAccounts'],
    ['/api/master/registry', 'enterpriseRegistry'],
    ['/api/master/editions', 'enterpriseEditions'],
    ['/api/integration/v1', 'createDirectoryIntegrationRouter'],
  ]);
  const mounted = new Set();
  let readinessCall = false,
    readinessGuard = false;
  for (const path of spec['x-sources']) {
    if (path.endsWith('.json')) continue;
    const text = readSource(path);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const rewards = path.includes('/project-rewards-service/');
    const plugin = path.includes('/plugins/');
    const changes = path.endsWith('/changes/api.mjs');
    const prefix = rewards
      ? '/project-rewards'
      : changes
        ? '/api/changes'
        : plugin
          ? text.match(/const API_ROOT\s*=\s*'([^']+)'/)?.[1]
          : '';
    const shared = path.endsWith('/data-lineage-review-service/server.mjs');
    const location = (node) => path + ':' + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    function visit(node) {
      if (id === 'kitting-check' && ts.isIfStatement(node)) {
        const condition = node.expression.getText();
        if (
          path.endsWith('/server.mjs') &&
          /pathname\s*===\s*['"]\/api\/material-readiness\/check['"]/.test(condition) &&
          /\bcheckMaterialReadiness\(/.test(node.thenStatement.getText())
        )
          readinessCall = true;
        if (
          path.endsWith('/material-readiness.mjs') &&
          /method\s*!==\s*['"]POST['"]/.test(condition) &&
          /send\(405\b/.test(node.thenStatement.getText())
        )
          readinessGuard = true;
      }
      if (ts.isRegularExpressionLiteral(node) && id !== 'kitting-check' && !(shared && id === 'data-map')) {
        const pattern = node.text.replaceAll('\\/', '/');
        if (
          pattern.includes('/api/') ||
          (changes && pattern.startsWith('/^/tickets')) ||
          (plugin && node.parent.parent?.getText().endsWith('.exec(rest)'))
        ) {
          for (const route of matcherPaths(node.text, prefix)) {
            assert(declared.has(route), 'Undeclared API matcher ' + route + ' at ' + location(node));
            const method = guardMethod(node);
            if (method) {
              const template = Object.keys(spec.paths).find((key) => normalize(key) === route);
              assert(
                spec.paths[template][method],
                'Undeclared ' + method + ' ' + route + ' at ' + location(node)
              );
            }
            dynamic.add(route);
          }
        }
      }
      if (ts.isCallExpression(node)) {
        const call = node.expression.getText();
        const first = node.arguments[0];
        const literal = first && ts.isStringLiteralLike(first) ? first.text : '';
        if (
          /^(?:app|router)\.(?:get|post|put|patch|delete|head)$/.test(call) &&
          first &&
          ts.isIdentifier(first) &&
          node.arguments.length > 1
        )
          throw Error('Unresolved route identifier at ' + location(node));
        if (call.endsWith('.startsWith') && literal.startsWith('/api/') && id !== 'kitting-check') {
          const root = literal.replace(/\/$/, '');
          assert(
            [...declared].some((route) => route === root || route.startsWith(root + '/')),
            'Undeclared API prefix ' + literal + ' at ' + location(node)
          );
        }
        if (call === 'app.use' && literal.startsWith('/api/')) {
          assert(
            mounts.has(literal) && node.arguments[1]?.getText().includes(mounts.get(literal)),
            'Unrecognized API mount ' + literal + ' at ' + location(node)
          );
          mounted.add(literal);
        }
        if (call === 'router.all' && path.endsWith('/directoryIntegration.js')) {
          assert(
            spec.paths['/api/integration/v1' + literal]?.get &&
              /\.(?:sendStatus|status)\(405\)/.test(node.arguments[1]?.getText()),
            'Unsupported directory handler at ' + location(node)
          );
        } else if (call === 'app.all' && id === 'process-editor') {
          const paths = ts.isArrayLiteralExpression(first)
            ? first.elements.map((entry) => entry.text)
            : [literal];
          assert(
            paths.every((route) => ['/api/*', '/api/session', '/api/data', '/api/export'].includes(route)) &&
              node.arguments[1]?.getText().includes('.status(404)'),
            'Unexpected legacy API at ' + location(node)
          );
        } else if (
          /^(?:app|router|server|api|fastify)(?:\.(?:all|route|options)|\[)/.test(call) ||
          (literal.startsWith('/api/') &&
            /\.(?:get|head|put|post|patch|delete|route|options|all)$/.test(call) &&
            node.arguments.length > 1 &&
            !/^(?:app|router)\./.test(call))
        )
          throw Error('Unsupported API registration at ' + location(node));
      }
      if (
        ts.isBinaryExpression(node) &&
        [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(
          node.operatorToken.kind
        ) &&
        /(?:^|\.)(?:pathname|path|route|rest|p)$/.test(node.left.getText())
      ) {
        const right = node.right;
        if (
          prefix &&
          ts.isStringLiteralLike(right) &&
          right.text.length > 1 &&
          right.text.startsWith('/') &&
          ((plugin && node.left.getText() === 'rest') || (changes && node.left.getText() === 'path'))
        ) {
          const route = prefix + right.text;
          const method = guardMethod(node);
          assert(
            spec.paths[route] && (!method || spec.paths[route][method]),
            'Undeclared relative API branch ' + route + ' at ' + location(node)
          );
        }
        if (
          ts.isStringLiteralLike(right) &&
          right.text.startsWith('/api/') &&
          !(shared && id === 'data-map') &&
          id !== 'kitting-check' &&
          !(id === 'order-reconciliation' && right.text === '/api/material-readiness/check') &&
          !(shared && ['/api/lineage/relations', '/api/lineage-candidates/validate'].includes(right.text))
        ) {
          const route = (rewards ? '/project-rewards' : '') + right.text;
          assert(declared.has(route), 'Undeclared API branch ' + route + ' at ' + location(node));
          const method = guardMethod(node);
          if (method)
            assert(spec.paths[route][method], 'Undeclared ' + method + ' ' + route + ' at ' + location(node));
        } else if (
          !ts.isStringLiteralLike(right) &&
          right.getText().includes('/api/') &&
          !(plugin && right.getText() === "prefix + '/api/deployment'")
        )
          throw Error('Unsupported API branch at ' + location(node));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  if (id === 'kitting-check') assert(readinessCall && readinessGuard, 'Missing readiness POST dispatch');
  for (const root of mounts.keys())
    if (Object.keys(spec.paths).some((route) => route === root || route.startsWith(root + '/')))
      assert(mounted.has(root), 'Missing API mount ' + root);
  if (!express)
    for (const path of declared)
      if (path.includes('{}')) assert(dynamic.has(path), 'Missing API matcher ' + path + ' in ' + id);
}

function operationSchemas(spec) {
  // Never let the type generator dereference a network URL or another local file.
  JSON.stringify(spec, (key, value) => {
    if (['$ref', '$dynamicRef', 'operationRef'].includes(key) && typeof value === 'string')
      assert(value.startsWith('#/'), 'External references are forbidden');
    return value;
  });
  const schemas = new Map();
  const register = (key, schema) => {
    assert(!schemas.has(key), 'Duplicate generated validator ' + key);
    schemas.set(key, schema);
  };
  const operations = new Set();
  let unresolved = 0,
    objectOnly = 0;
  function body(name, envelope) {
    const content = Object.entries(envelope.content);
    assert(content.length > 0);
    for (const [type, descriptor] of content) {
      const { schema } = descriptor;
      assert(schema && typeof schema === 'object', 'Missing schema on ' + name);
      if (!Object.keys(schema).length) {
        assert(
          spec.info.title === 'process-joint-review' && name === 'getApiReviewSupportSha256_response200',
          'Unconstrained media schema on ' + name
        );
        unresolved++;
      }
      if (
        schema.type === 'object' &&
        !Object.keys(schema.properties ?? {}).length &&
        !schema.oneOf &&
        !schema.anyOf &&
        !schema.allOf
      ) {
        assert(
          spec.info.title === 'pmo-board' && name === 'postProjectRewardsApiMilestonesIdResults_request',
          'Missing object fields on ' + name
        );
        objectOnly++;
      }
      const suffix = content.length > 1 ? type.replace(/[^a-zA-Z]+/g, '_') : '';
      register(name + suffix, schema);
    }
  }
  for (const [path, items] of Object.entries(spec.paths)) {
    assert(path.startsWith('/') && Object.keys(items).length);
    for (const [method, op] of Object.entries(items)) {
      const name = op.operationId;
      assert(/^(?:get|post|put|delete|patch|head)$/.test(method));
      assert(
        typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) && !operations.has(name),
        'Invalid or duplicate operationId ' + name
      );
      operations.add(name);
      const params = op.parameters ?? [];
      for (const param of params) {
        assert(
          ['query', 'path', 'header'].includes(param.in) &&
            param.name &&
            param.schema &&
            typeof param.schema === 'object' &&
            Object.keys(param.schema).length,
          'Unsupported or unconstrained parameter on ' + name
        );
        if (param.in === 'path') assert.equal(param.required, true, 'Optional path parameter on ' + name);
      }
      const captures = Array.from(path.matchAll(/\{(\w+)\}/g), (m) => m[1]);
      assert.deepEqual(
        params.filter((p) => p.in === 'path' && p.required).map((p) => p.name),
        captures,
        'Path parameters on ' + path
      );
      for (const group of ['query', 'path', 'header']) {
        const fields = params.filter((p) => p.in === group);
        if (!fields.length) continue;
        const properties = Object.fromEntries(fields.map((p) => [p.name, p.schema]));
        assert.equal(Object.keys(properties).length, fields.length, 'Duplicate ' + group + ' parameter');
        register(name + '_' + group, {
          type: 'object',
          properties,
          required: fields.filter((p) => p.required).map((p) => p.name),
        });
      }
      if (op.requestBody) {
        assert(!['get', 'head'].includes(method));
        body(name + '_request', op.requestBody);
      }
      assert(
        Object.keys(op.responses).some((k) => /^2\d\d$/.test(k)) || (op.deprecated && op.responses['409']),
        'No success response on ' + path
      );
      for (const [code, item] of Object.entries(op.responses)) {
        const response = localResponse(spec, item);
        assert(response.description);
        if (code !== '204' && method !== 'head') body(name + '_response' + code, response);
        else assert(!response.content);
      }
    }
  }
  return { schemas, operations: operations.size, unresolved, objectOnly };
}

// Exercise the actual standalone ESM generated for consumers, rather than only
// the in-memory compiler. The current documents use inline OpenAPI 3.1 schemas.
function example(schema) {
  if (Object.hasOwn(schema, 'const')) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.oneOf) return example(schema.oneOf[0]);
  if (schema.anyOf) {
    const { anyOf, ...rest } = schema;
    const branch = anyOf[0];
    if (rest.type !== 'object') return example(branch);
    return example({
      ...rest,
      properties: { ...rest.properties, ...branch.properties },
      required: [...(rest.required ?? []), ...(branch.required ?? [])],
    });
  }
  if (schema.type === 'object')
    return Object.fromEntries((schema.required ?? []).map((key) => [key, example(schema.properties[key])]));
  if (schema.type === 'array') {
    const count = schema.minItems ?? 0;
    assert(Number.isSafeInteger(count) && count >= 0 && count <= 1000, 'Expected a bounded array fixture');
    return Array.from({ length: count }, () => example(schema.items));
  }
  if (schema.type === 'boolean') return false;
  if (schema.type === 'integer' || schema.type === 'number') return schema.minimum ?? 0;
  if (schema.type === 'string') {
    if (!schema.pattern) return 'x'.repeat(Math.max(schema.minLength ?? 0, schema.maxLength === 0 ? 0 : 1));
    const pattern = new RegExp(schema.pattern, 'u');
    const sample = [
      '1',
      'a'.repeat(64),
      '1'.repeat(13),
      '00000000-0000-0000-0000-000000000000',
      'draft-ab12',
    ].find((value) => pattern.test(value));
    assert(sample, 'Add a fixture for ' + schema.pattern);
    return sample;
  }
  return null;
}

async function verifyRuntime(validators, schemas, ajv) {
  const module = await import('data:text/javascript;base64,' + Buffer.from(validators).toString('base64'));
  assert.deepEqual(Object.keys(module).sort(), [...schemas.keys()].sort(), 'Standalone validator exports');
  for (const [key, schema] of schemas) {
    const validate = ajv.getSchema(key);
    const value = example(schema);
    assert(validate(value), 'Invalid example for ' + key + ' ' + ajv.errorsText(validate.errors));
    assert.equal(module[key](value), true, 'Standalone rejected ' + key);
    if (!Object.keys(schema).length) continue;
    const invalid =
      Object.hasOwn(schema, 'required') && schema.required.length
        ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== schema.required[0]))
        : [null, 'invalid', false, 0, [], {}].find((candidate) => !validate(candidate));
    assert.notEqual(invalid, undefined, 'Missing rejection fixture for ' + key);
    assert.equal(validate(invalid), false, 'Expected invalid example for ' + key);
    assert.equal(module[key](invalid), false, 'Standalone accepted invalid ' + key);
  }
  return schemas.size;
}

async function clients(spec, schemas) {
  const ajv = new Ajv({
    strict: true,
    strictRequired: false,
    code: { source: true, esm: true, lines: true },
  });
  ajv.addFormat('binary', true);
  const names = {};
  for (const [id, schema] of schemas) {
    // Ajv reuses object identity. Each operation needs an independent ESM export.
    ajv.addSchema(structuredClone(schema), id);
    names[id] = id;
  }
  // minLength/maxLength use Ajv's own Unicode helper. Inline that exact pinned
  // function only in its declaration. Keep all other CommonJS imports forbidden.
  const validators = standalone(ajv, names).replace(
    /^const (func\d+) = require\("ajv\/dist\/runtime\/ucs2length"\)\.default;$/gm,
    (_, name) => 'const ' + name + ' = ' + ucs2.default.toString() + ';'
  );
  assert(!validators.includes('require('), 'Browser validators must be standalone');
  const types = astToString(await openapiTS(spec));
  const declarations = [...schemas.keys()].map(
    (name) => 'export declare function ' + name + '(value: unknown): boolean;'
  );
  const source = types + '\n' + declarations.join('\n') + '\n';
  const check = ts.createSourceFile('api.d.mts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert(!check.parseDiagnostics.length, 'Generated declaration syntax error');
  const paths = check.statements.find(
    (node) => ts.isInterfaceDeclaration(node) && node.name.text === 'paths'
  );
  assert.equal(paths?.members.length, Object.keys(spec.paths).length, 'Generated client path count');
  for (const member of paths.members) {
    const path = member.name.text;
    const methods = member.type.members.filter(
      (item) => !item.questionToken && item.name.text !== 'parameters'
    );
    assert.equal(methods.length, Object.keys(spec.paths[path]).length, 'Generated method count for ' + path);
    for (const item of methods)
      assert.equal(
        item.type.indexType?.literal.text,
        spec.paths[path][item.name.text].operationId,
        'Generated client binding for ' + path
      );
  }
  return { validators, source, ajv };
}

// Use just the candidate declarations. Do not read old generated clients or emit to disk.
function checkDeclarations(generated) {
  const files = new Map(
    [...generated]
      .filter(([name]) => name.endsWith('.d.mts'))
      .map(([name, text]) => [ts.sys.resolvePath(output + name), text])
  );
  if (!files.size) return 0;
  const options = {
    strict: true,
    noEmit: true,
    types: [],
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2023,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (path) => files.has(ts.sys.resolvePath(path)) || ts.sys.fileExists(path);
  host.readFile = (path) => files.get(ts.sys.resolvePath(path)) ?? ts.sys.readFile(path);
  const program = ts.createProgram([...files.keys()], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length)
    throw Error(
      'Generated client types: ' +
        diagnostics
          .map((d) => (d.file?.fileName ?? '') + ' ' + ts.flattenDiagnosticMessageText(d.messageText, ' '))
          .join('\n')
    );
  return files.size;
}

function smoke(spec, ajv, routes) {
  const source = spec['x-sources'][0];
  assert(relates(new Set([source]), 'contract', spec['x-sources']));
  assert(relates(new Set(['contract']), 'contract', spec['x-sources']));
  assert(!relates(new Set(['README.md']), 'contract', spec['x-sources']));
  assert.throws(() => compareRoutes({}, routes));
  const updated = structuredClone(spec);
  const shortened = structuredClone(spec);
  shortened['x-sources'].pop();
  assert.throws(() => compatible(spec, shortened), /Removed checked source/);
  const probe = (text) => inspect('fixture', { 'x-sources': ['apps/fixture/server.mjs'] }, () => text).hash;
  assert.notEqual(probe('function reply(){return {total:1}}'), probe("function reply(){return {total:'1'}}"));
  assert.notEqual(probe('const {id}=body'), probe('const {name}=body'));
  updated.info.version = Number(spec.info.version.split('.')[0]) + 1 + '.0.0';
  const operation = updated.paths['/api/material-readiness/check'].post;
  const validate = ajv.getSchema(operation.operationId + '_request');
  assert(validate({ mode: 'part', codes: 'sample' }));
  assert(!validate({ mode: 'other', codes: 'sample' }));
  assert(!validate({ mode: 'order' }));
  const validateResponse = ajv.getSchema(operation.operationId + '_response200');
  assert(!validateResponse({ mode: 'part' }));
  assert(
    validateResponse({
      mode: 'part',
      inputCount: 1,
      startedAt: '',
      checkedAt: '',
      summaries: [],
      rows: [],
      counts: {},
    })
  );
  compatible(spec, updated);
  operation.requestBody.content['application/json'].schema.required.push('extra');
  assert.throws(() => compatible(spec, updated), /Changed request body/);
  delete updated.paths['/api/material-readiness/check'];
  assert.throws(() => compatible(spec, updated), /Removed or renamed/);
}

function retainedPayloadChecks(id, ajv, sources) {
  if (id === 'process-joint-review') {
    const support = ajv.getSchema('getApiReviewSupportSha256_path');
    assert(support({ sha256: 'a'.repeat(64) }));
    assert(!support({ sha256: 'invalid' }));
  }
  if (id === 'process-joint-review' && sources.includes('apps/process-review-service/intake.mjs')) {
    const file = ajv.getSchema('getApiIntakeFilesId_path');
    const download = ajv.getSchema('postApiIntakeDownload_request');
    assert(file({ id: 'draft-ab12' }));
    assert(!file({ id: 'material-ab12' }));
    assert(download({ ids: ['draft-ab12'] }));
    for (const ids of [
      [],
      ['draft-x'],
      ['draft-ab12', 'draft-ab12'],
      Array.from({ length: 101 }, (_, i) => 'draft-' + i),
    ])
      assert(!download({ ids }));
  }
  if (id === 'order-reconciliation') {
    const pending = { batchId: 'fixture', status: 'not-collected', message: 'retained' };
    const quantity = ajv.getSchema('getApiQuantityReview_response200');
    assert(quantity({ ...pending, version: 2 }));
    assert(
      quantity({
        version: 1,
        status: '待核查',
        reads: [],
        summary: {},
        counts: {},
        examples: {},
        limitations: [],
        extension: true,
      })
    );
    assert(!quantity({ version: 2, status: '待核查' }));
    for (const key of ['SupplyTrace', 'OrderChecks', 'ProcessingChecks', 'UnifiedStatistics']) {
      const review = ajv.getSchema('getApi' + key + 'Review_response200');
      assert(review(pending));
      assert(review({ batchId: 'fixture', runId: 'example', status: 'available', extension: true }));
      assert(!review({ status: 'available' }));
    }
  }
  if (id === 'process-editor') {
    const history = ajv.getSchema('getApiVersionHistory_response200');
    assert(history({ current_version: 'example', versions: [{ version: 'previous', extension: true }] }));
    assert(!history({ current_version: 'example', versions: 'wrong' }));
    const schema = ajv.getSchema('getApiSchema_response200');
    assert(schema({ type: 'object', properties: {}, additionalProperties: true }));
  }
}

// The editor sends loaded objects verbatim. Check the actual returned binding rather
// than requiring their JSON keys to occur literally in the HTTP module.
const editorResponses = new Map([
  ['getApiSchema_response200', ['PROCESS_GOVERNANCE_SCHEMA', '/api/schema']],
  ['getApiVersionHistory_response200', ['PROCESS_GOVERNANCE_VERSION_HISTORY', '/api/version-history']],
]);

const generated = new Map();
let runtimeValidators = 0;
const staleSignatures = [];
let operations = 0,
  unresolved = 0,
  checked = 0,
  objectOnly = 0;
const schemaOnly = [];
for (const file of documents) {
  const id = file.slice(0, -'.openapi.json'.length);
  const spec = read(folder + file);
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.title, id);
  assert.match(spec.info.version, /^\d+\.\d+\.\d+$/);
  assert.equal(spec['x-port'], standalonePorts.get(id) ?? catalog.find((entry) => entry.id === id).port);
  if (previousFiles.includes(folder + file))
    compatible(JSON.parse(git('show', base + ':' + folder + file)), spec);
  const counts = operationSchemas(spec);
  let routes;
  if (optionalUnavailable(id)) {
    schemaOnly.push(id);
    console.warn(id + ' source unavailable in this checkout. Checking schema only.');
  } else {
    const result = inspect(id, spec, readText);
    routes = result.routes;
    compareRoutes(spec.paths, routes);
    dispatchEvidence(id, spec, readText);
    for (const [name, schema] of counts.schemas) {
      if (/_request|_response/.test(name)) {
        if (id === 'process-editor' && editorResponses.has(name)) {
          const [binding, path] = editorResponses.get(name);
          assert.equal(result.bindings.get(binding), path, 'Changed editor JSON binding ' + binding);
          continue;
        }
        for (const key of Object.keys(schema.properties ?? {})) {
          assert(result.names.has(key), 'Missing source symbol ' + id + ' ' + name + '.' + key);
        }
      }
    }
    if (result.hash !== spec['x-signature'])
      staleSignatures.push(id + ' expected ' + spec['x-signature'] + ' actual ' + result.hash);
    checked += routes.size;
  }
  const { validators, source, ajv } = await clients(spec, counts.schemas);
  runtimeValidators += await verifyRuntime(validators, counts.schemas, ajv);
  if (values['self-test'] && id === 'kitting-check') smoke(spec, ajv, routes);
  if (values['self-test']) retainedPayloadChecks(id, ajv, spec['x-sources']);
  generated.set(id + '.mjs', validators);
  generated.set(id + '.d.mts', source);
  operations += counts.operations;
  unresolved += counts.unresolved;
  objectOnly += counts.objectOnly;
}
const checkedDeclarations = checkDeclarations(generated);
if (values['self-test'])
  assert.throws(
    () => checkDeclarations(new Map([['bad.d.mts', 'export declare const item: UnknownPortalFixtureType;']])),
    /UnknownPortalFixtureType/
  );
assert(
  !staleSignatures.length,
  'Review HTTP guards, request fields and responses before updating x-signature on ' +
    staleSignatures.join(', ') +
    ' (matched routes: ' +
    checked +
    ', tested standalone validators: ' +
    runtimeValidators +
    ', checked declarations: ' +
    checkedDeclarations +
    ')'
);
if (values.generate) {
  mkdirSync(output, { recursive: true });
  for (const [file, text] of generated)
    writeFileSync(output + file, '// Generated from architecture/contracts. Do not edit.\n' + text);
}
console.log(
  JSON.stringify({
    documents: documents.length,
    operations,
    checked,
    schemaOnly,
    checkedDeclarations,
    runtimeValidators,
    unconstrainedMediaSchemas: unresolved,
    objectOnlyMediaSchemas: objectOnly,
    compared: previousFiles.length,
    generated: values.generate ? generated.size : 0,
  })
);
