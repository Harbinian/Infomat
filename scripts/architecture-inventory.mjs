// Read only public source and contract paths already enumerated by the guard.
// Never read runtime configuration, deployment values, documents or telemetry.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';

const unique = (list) => [...new Set(list)];
const location = (file, line) => file + ':' + line;
const pointer = (s) => s.replaceAll('~', '~0').replaceAll('/', '~1');
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const dateOK = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const dateToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const sensitive =
  /(?:^|\/)(?:\.|private|config\.local|credentials?|secrets?|password|certs?|backup|archive|snapshots?|artifacts|generated|logs?|storage|dist|tests?|fixtures|scripts|vendor|node_modules)|(?:\.min\.js|\.d\.ts|\.validator\.cjs)$|(?:credentials?|password|private[-_]?key|secret)/i;
const front = /^(?:public|frontend|src)\//;
const source = /^(?:(?:public|frontend|src|server)\/.+|[^/]+)\.(?:[cm]?[jt]sx?|html)$/;
const contract = /^(?:architecture\/contracts|apps\/[\w-]+)\/[\w.-]+\.openapi\.json$/;
const flag = /\benv\??\.([A-Z][A-Z_0-9]+)/g;
const flagName = /^(?:FEATURE_|ENABLE_|DISABLE_)|_(?:ENABLED|DISABLED|ONLY|EXPERIMENTAL|LEGACY|PREVIEW)$/;
const privateFlag = /KEY|PASS|SECRET|TOKEN|AUTH|CREDENTIAL|CERT|COOKIE|CONNECTION/;
const literal = /["'\x60](\/(?!\/)[\w-]+[^"'?\x60#\s<>]*)/g;
const methods = new Set(['get', 'post', 'patch', 'put', 'delete', 'options', 'head', 'trace']);

function readSource(file) {
  if (!lstatSync(file).isFile()) throw Error('Inventory requires regular files: ' + file);
  return readFileSync(file, 'utf8');
}

function duplicateDependencies(snapshot) {
  const groups = new Map();
  for (const [file, text] of snapshot) {
    if (!/(?:^|\/)package\.json$/.test(file) || !text || sensitive.test(file)) continue;
    const manifest = JSON.parse(text);
    const lock = file.replace(/package\.json$/, 'package-lock.json');
    const resolved = JSON.parse(snapshot.get(lock) || '{}').packages;
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const name of Object.keys(manifest[section] || {})) {
        const installed = resolved?.['node_modules/' + name]?.version;
        const version =
          typeof installed === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(installed)
            ? installed
            : null;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push({
          file,
          section,
          version,
          declaration: file + '#/' + section + '/' + pointer(name),
          resolution: lock + '#/packages/' + pointer('node_modules/' + name) + '/version',
        });
      }
    }
  }
  return [...groups]
    .filter(([, uses]) => unique(uses.map((item) => item.file)).length > 1)
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([name, uses]) => ({
      name,
      status: uses.some((u) => !u.version)
        ? 'unresolved'
        : unique(uses.map((u) => u.version)).length > 1
          ? 'version-split'
          : 'same-version',
      uses,
    }));
}

function sameRoute(route, reference, allowDynamic = false) {
  const parts = route.split('/'),
    observed = reference
      .replace(/\x24\{(?:query|search|suffix)\}$/i, '')
      .replace(/\x24\{[^}]+\}/g, 'dynamic')
      .split('/');
  return (
    parts.length === observed.length &&
    parts.every(
      (part, i) =>
        part === observed[i] ||
        (allowDynamic && observed[i] === 'dynamic') ||
        (/^\{[^}]+\}$/.test(part) && observed[i])
    )
  );
}

// Resolve only simple, file-local URL literals. A possible match is a lead
// for review, never a claim that this client called the method.
function collectReferences(line, where, prefixes, refs) {
  const declaration = /\bconst\s+(\w+)\s*=\s*["'](\/(?:[\w-]+\/)*api\/[\w/-]+)["']/.exec(line);
  if (declaration) prefixes.set(declaration[1], declaration[2]);
  const derived = /\bconst\s+(\w+)\s*=\s*(\w+)\s*\+\s*["'](\/[\w/-]+)["']/.exec(line);
  if (derived && prefixes.has(derived[2])) prefixes.set(derived[1], prefixes.get(derived[2]) + derived[3]);
  const wrapper = /\bfetch\(\s*["'](\/(?:[\w-]+\/)*api\/[\w/-]+)["']\s*\+\s*\w+/.exec(line);
  if (wrapper) prefixes.set('@wrapper', wrapper[1]);
  const joined = line
    .replace(/\x24\{(\w+)\}/g, (expr, name) => prefixes.get(name) || expr)
    .replace(/(?<=\/)(["'])\s*\+\s*(?:encodeURIComponent\([^()\n]*\)|[\w.]+)(?:\s*\+\s*\1)?/g, 'dynamic');
  for (const [, value] of joined.matchAll(literal)) {
    refs.push({ value, where });
    if (!value.includes('/api/'))
      for (const prefix of prefixes.values()) refs.push({ value: prefix + value, where });
  }
}

function mentions(name, relative, line, i) {
  if (name.startsWith('/')) {
    const route = name.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
    return new RegExp('["\\x60\\x27]' + route + '["\\x60\\x27?#]').test(line);
  }
  return (i === 0 && (relative === name || relative.endsWith('/' + name))) || line.includes(name);
}

export function reviewInventory(snapshot, modules, reviews, read = readSource, asOf = dateToday()) {
  if (!dateOK(asOf)) throw Error('Invalid review date');
  const registered = new Set(modules.map((item) => item.root));
  const clientPaths = new Map(),
    flags = new Map();
  const tracked = reviews.map((row, index) => ({
    ...row,
    registry: 'architecture/domains.json#/reviews/' + index,
    references: row.asset
      .split(/,\s*|与/)
      .map((name) => ({ name: name.replace(/^[A-Z]+\s+/, ''), locations: [] })),
  }));
  let scannedFiles = 0;
  for (const file of [...snapshot.keys()].sort()) {
    const root = file.split('/').slice(0, 2).join('/'),
      relative = file.slice(root.length + 1);
    if (
      !registered.has(root) ||
      !/^(?:apps\/[\w-]+|pmo\/gantt-react)$/.test(root) ||
      !source.test(relative) ||
      sensitive.test(relative) ||
      /(?:^|\/)(?:verify-|check-workspace|workspace-edge|foundation\/|contracts\.js)/.test(relative)
    )
      continue;
    const text = read(file);
    scannedFiles++;
    if (front.test(relative) && !clientPaths.has(root)) clientPaths.set(root, []);
    const reviewsForModule = tracked
      .filter((item) => item.module === root)
      .flatMap((item) => item.references);
    const prefixes = new Map();
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const where = location(file, i + 1);
      for (const { name, locations } of reviewsForModule) {
        if (locations.length < 3 && mentions(name, relative, line, i)) locations.push(where);
      }
      const expires = /^\s*\/\/\s*@flag-expires\s+([A-Z][A-Z0-9_]+)\s+(\S+)/.exec(line);
      const comment = /^\s*(?:\/\/|\/\*|\*)/.test(line);
      for (const [, name] of expires ? [expires] : comment ? [] : line.matchAll(flag)) {
        if (privateFlag.test(name) || (!expires && !flagName.test(name))) continue;
        const key = root + '/' + name;
        if (!flags.has(key)) flags.set(key, { module: root, name, locations: [], deadlines: [] });
        if (expires) flags.get(key).deadlines.push({ where, date: dateOK(expires[2]) ? expires[2] : null });
        else flags.get(key).locations.push(where);
      }
      if (!comment && front.test(relative)) collectReferences(line, where, prefixes, clientPaths.get(root));
    }
  }
  const switches = [...flags.values()].map((item) => {
    const dates = unique(item.deadlines.map((d) => d.date));
    const status = !dates.length
      ? 'no-expiry-recorded'
      : dates.length !== 1 || !dates[0]
        ? 'invalid-or-conflicting-expiry'
        : dates[0] <= asOf
          ? 'expired'
          : 'not-due';
    return { ...item, status };
  });
  const deprecated = [],
    noClientReference = [],
    dynamicReferences = [],
    unavailable = [];
  let operationCount = 0,
    healthOperations = 0;
  for (const file of [...snapshot.keys()].filter((p) => contract.test(p) && !sensitive.test(p)).sort()) {
    const text = read(file),
      doc = JSON.parse(text);
    const provider = doc['x-sources']?.[0] || file.replace(/\/[\w.-]+\.openapi\.json$/, '/server.mjs');
    const root = provider.split('/').slice(0, 2).join('/');
    const available = snapshot.has(provider) && clientPaths.has(root);
    if (!available)
      unavailable.push({
        file,
        provider,
        reason: snapshot.has(provider) ? 'no-client-sources' : 'no-provider-source',
      });
    const consumers = unique(
      [provider, ...(doc['x-sources'] || [])].map((path) => path.split('/').slice(0, 2).join('/'))
    );
    for (const [route, actions] of Object.entries(doc.paths)) {
      const references = (dynamic) =>
        consumers
          .flatMap((dir) => clientPaths.get(dir) || [])
          .filter(
            (ref) =>
              sameRoute(route, ref.value, dynamic) ||
              sameRoute(route.replace(/^\/[\w-]+(?=\/api\/)/, ''), ref.value, dynamic)
          )
          .map((ref) => ref.where);
      const refs = references(false);
      const pathLine = lineAt(text, text.indexOf(JSON.stringify(route)));
      const active = [];
      for (const [method, op] of Object.entries(actions)) {
        if (!methods.has(method)) continue;
        operationCount++;
        const target = file + '#/paths/' + pointer(route) + '/' + method;
        if (op.deprecated === true)
          deprecated.push({
            file,
            route,
            method,
            operationId: op.operationId,
            target,
            pathLine,
            clientPathReferences: unique(refs).slice(0, 5),
          });
        else if (/^\/(?:[\w-]+\/)*(?:healthz?|readyz?|metrics|livez?)\/?$/.test(route)) healthOperations++;
        else if (available && !refs.length) active.push({ method, operationId: op.operationId, target });
      }
      if (active.length) {
        const item = { file, provider, route, pathLine, operations: active };
        const hints = unique(references(true)).slice(0, 5);
        if (hints.length) dynamicReferences.push({ ...item, hints });
        else noClientReference.push(item);
      }
    }
  }
  const duplicateDirectDependencies = duplicateDependencies(snapshot);
  return {
    asOf,
    automaticDeletion: false,
    scope:
      '按应用和契约声明的模块查找页面路径，无法确定请求方法或外部调用。开关只查源码，依赖只查直接声明。未读取运行配置或访问日志。',
    summary: {
      scannedFiles,
      operationCount,
      healthOperations,
      deprecatedOperations: deprecated.length,
      expired: switches.filter((s) => s.status === 'expired').length,
      undated: switches.filter((s) => s.status === 'no-expiry-recorded').length,
      invalidDeadlines: switches.filter((s) => s.status === 'invalid-or-conflicting-expiry').length,
      routesWithoutClientReference: noClientReference.length,
      dynamicOnly: dynamicReferences.length,
      unavailableContracts: unavailable.length,
      repeatedDirectDependencies: duplicateDirectDependencies.length,
      versionSplits: duplicateDirectDependencies.filter((d) => d.status === 'version-split').length,
    },
    reviews: tracked,
    deprecated,
    switches,
    noClientReference,
    dynamicReferences,
    unavailable,
    duplicateDirectDependencies,
    nextSteps:
      '按 architecture/README.md 的定期复核步骤检查调用方、历史数据与回退路径。缺少证据或退役授权时保留原对象。',
  };
}

export function verifyInventory() {
  const file = 'architecture/contracts/example.openapi.json';
  const provider = 'apps/sample/server.mjs';
  const client = 'apps/sample/public/app.js';
  const flags = [
    '// @flag-expires BETA_ENABLED 2026-01-01',
    'if(process.env.BETA_ENABLED) run();',
    '// @flag-expires ENABLE_NEW 2026-02-01',
    'if(env.ENABLE_NEW) read();',
    'if(env.LIMIT_ONLY) check();',
    '// @flag-expires INVALID_ENABLED 2026-02-31',
    'if(process.env.INVALID_ENABLED) inspect();',
    'if(process.env.TOKEN_ENABLED) skip();',
    '// @flag-expires CONFLICT_ENABLED 2026-01-01',
    '// @flag-expires CONFLICT_ENABLED 2026-12-31',
  ].join('\n');
  const doc = {
    'x-sources': [provider, 'apps/shared/server.mjs'],
    paths: {
      '/api/old': { get: { deprecated: true, operationId: 'old' } },
      '/api/ready': { get: { operationId: 'ready' } },
      '/api/item/{id}': { get: { operationId: 'read' } },
      '/api/item/{id}/status': { get: { operationId: 'status' } },
      '/api/shared': { get: { operationId: 'shared' } },
      '/api/flow/{id}/submit': { post: { operationId: 'submit' } },
      '/api/directory/preview': { post: { operationId: 'preview' } },
      '/api/item': { get: { operationId: 'list' } },
      '/api/candidate': { post: { operationId: 'candidate' } },
    },
  };
  const snapshot = new Map([
    [provider, flags],
    [
      client,
      "read('/api/item?filter=all');read('/api/item/1');read('/api/old');\nread('/api/item/'+encodeURIComponent(id)+'/status');",
    ],
    [
      'apps/shared/public/app.js',
      "read('/api/shared');\nconst BASE = '/api/flow'; read(\x60\x24{BASE}/\x24{id}/\x24{action}\x60);\nfetch('/api/directory'+path);request('/preview');",
    ],
    ['apps/else/public/app.js', "read('/api/candidate');"],
    ['apps/sample/private/example.js', 'excluded'],
    ['apps/sample/.env', 'excluded'],
    [file, JSON.stringify(doc, null, 2)],
    [
      'architecture/contracts/absent.openapi.json',
      JSON.stringify({
        ...doc,
        'x-sources': ['apps/missing/server.js'],
        paths: { '/api/no-source': { get: {} } },
      }),
    ],
  ]);
  for (const root of ['apps/sample', 'apps/else']) {
    snapshot.set(
      root + '/package.json',
      JSON.stringify({
        dependencies: {
          shared: '1.0.0',
          split: '^1.0.0',
          ...(root.endsWith('sample') ? { solo: '1.0.0' } : {}),
        },
      })
    );
    snapshot.set(
      root + '/package-lock.json',
      JSON.stringify({
        packages: {
          'node_modules/shared': { version: '1.0.0' },
          'node_modules/split': { version: root.endsWith('sample') ? '1.0.0' : '1.1.0' },
        },
      })
    );
  }
  const result = reviewInventory(
    snapshot,
    [{ root: 'apps/sample' }, { root: 'apps/else' }, { root: 'apps/shared' }],
    [{ module: 'apps/sample', asset: '/api/old, /api/not-used, BETA_ENABLED' }],
    (path) => {
      assert.notEqual(snapshot.get(path), 'excluded');
      return snapshot.get(path);
    },
    '2026-01-01'
  );
  assert.equal(result.automaticDeletion, false);
  assert.equal(result.summary.deprecatedOperations, 1);
  assert.deepEqual(
    result.dynamicReferences.map((r) => r.route),
    ['/api/flow/{id}/submit']
  );
  assert.deepEqual(
    result.reviews[0].references.map((item) => item.locations.length),
    [1, 0, 2]
  );
  assert.equal(result.deprecated[0].clientPathReferences[0], client + ':1');
  assert.deepEqual(
    result.noClientReference.map((r) => r.route),
    ['/api/candidate']
  );
  assert.equal(result.unavailable[0].reason, 'no-provider-source');
  assert.deepEqual(
    result.switches.map((s) => s.status),
    [
      'expired',
      'not-due',
      'no-expiry-recorded',
      'invalid-or-conflicting-expiry',
      'invalid-or-conflicting-expiry',
    ]
  );
  assert.equal(result.switches[0].locations[0], provider + ':2');
  assert.deepEqual(
    result.duplicateDirectDependencies.map((g) => g.status),
    ['same-version', 'version-split']
  );
  assert.equal(result.summary.versionSplits, 1);
  console.log('Read-only architecture inventory positive and negative checks passed');
}
