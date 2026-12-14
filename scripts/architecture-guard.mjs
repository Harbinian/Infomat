// Run at repository root: node scripts/architecture-guard.mjs
// --staged reads HEAD and index; --base REF reads REF and HEAD, never the
// working tree. --working previews all local changes. --preview-stdin overlays
// only the exact changed paths provided on stdin on a read-only HEAD snapshot.
// --inventory lists review candidates. --self-test uses synthetic
// inputs only. All modes are read-only, with no server or database access.
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, verify, createPublicKey } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { reviewInventory, verifyInventory } from './architecture-inventory.mjs';

const registry = 'architecture/domains.json';
const catalog = 'apps/infomat-portal/portal-catalog.json';
const legacyCatalog = 'apps/infomat-portal/services.json';
const decisionPattern = /^architecture\/decisions\/[a-z0-9-]+\.md$/;
const rfcPattern = /^architecture\/rfc\/[a-z0-9-]+\.json$/;
const packagePattern = /^(?:(?:apps|pmo|packages|services|tools|scripts)\/.+\/)?package\.json$/;
const codeArea = /^(?:apps|services|pmo|packages|tools|scripts)\/|^[^/]+$/;
const newSource = (file) =>
  !/^(?:docs|archive|output|snapshots|\.agents|\.codex)\//.test(file) &&
  /(?:\.(?:[cm]?[jt]sx?|py|sql|go|cs|java|prisma)|(?:^|\/)(?:Dockerfile|package\.json|(?:docker-)?compose[\w.-]*\.ya?ml))$/i.test(
    file
  );
const exactVersion = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const sourcePattern =
  /(?:\.(?:[cm]?[jt]sx?|py|sql|html|go|cs|java|ya?ml|toml|prisma|json)|(?:^|\/)Dockerfile(?:\.[\w-]+)?)$/i;
const permittedSource = (file) =>
  sourcePattern.test(file) &&
  !/(?:^|\/)(?:\.env[^/]*|private|secrets?|credentials?|node_modules|vendor|dist|artifacts|build|\.git)(?:\/|$)|(?:\.min\.js|-lock\.json)$|(?:token|passw(?:or)?d|secret|credential|private-key).*\.json$/i.test(
    file
  );
const kinds = new Set([
  'service',
  'module',
  'library',
  'automation',
  'worker',
  'paused',
  'offline',
  'local',
  'reference',
]);
const validEvents = new Set([
  'service',
  'port',
  'entry',
  'dependency',
  'integration',
  'model',
  'view',
  'infrastructure',
]);
const git = (args) =>
  execFileSync('git', ['--no-optional-locks', '-c', 'diff.autoRefreshIndex=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
const list = (args) => git(args).split('\0').filter(Boolean);
const rootOf = (file) => file.split('/').slice(0, 2).join('/');
const hasRoot = (file, root) => file === root || file.startsWith(root + '/');
const selectModule = (modules, file) =>
  modules.filter((m) => hasRoot(file, m.root)).sort((a, b) => b.root.length - a.root.length)[0];
const parse = (data, file) => {
  try {
    return JSON.parse(data);
  } catch {
    throw new Error('Invalid JSON: ' + file);
  }
};
const unique = (values) => [...new Set(values)];
const contains = (arr, value) => Array.isArray(arr) && arr.includes(value);
const entries = (data) => (Array.isArray(data) ? data : data.entries);
const entryId = (entry) => entry.legacy_id || entry.id;
// Both the workspace destination and the route actually offered to users need review.
const publishedRoute = (action) => action.compatibility?.route ?? action.route;
const dependencies = (data) =>
  Object.assign(
    {},
    ...['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].map(
      (kind) => data[kind]
    )
  );
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const paths = (snapshot) => [...snapshot.keys()];
const readJson = (snapshot, file) => parse(snapshot.get(file), file);
const composeFile = /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/i;
const serviceNames = (source) => {
  const rows = source.split('\n');
  const names = [];
  let indent;
  const start = rows.findIndex((line) => /^services:\s*(?:#.*)?$/.test(line));
  if (start === -1) return names;
  for (const line of rows.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (!/^\s/.test(line)) break;
    const field = /^(\s+)["']?([\w.-]+)["']?\s*:/.exec(line);
    if (!field) continue;
    indent ??= field[1].length;
    if (field[1].length === indent) names.push(field[2]);
  }
  return names;
};
const gateFile = (file) =>
  file === catalog ||
  file === registry ||
  file === legacyCatalog ||
  decisionPattern.test(file) ||
  rfcPattern.test(file) ||
  packagePattern.test(file) ||
  packagePattern.test(file.replace(/package-lock\.json$/, 'package.json'));

// Read blobs directly. Batch by path so a large adoption does not spawn one
// git process per file. NUL-delimited inputs preserve spaces and newlines.
function loadBlobs(ref, files, data) {
  const prefix = ref === 'index' ? ':' : ref + ':';
  for (let i = 0; i < files.length; i += 32) {
    const group = files.slice(i, i + 32);
    const raw = execFileSync('git', ['cat-file', '--batch', '-z'], {
      input: group.map((file) => prefix + file + '\0').join(''),
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    let start = 0;
    for (const file of group) {
      const split = raw.indexOf(10, start);
      if (split < start) throw new Error('Missing Git header: ' + file);
      const header = /^[\da-f]+ blob (\d+)$/.exec(raw.toString('ascii', start, split));
      if (!header) throw new Error('Missing Git blob: ' + file);
      const end = split + 1 + Number(header[1]);
      if (raw[end] !== 10) throw new Error('Truncated Git blob: ' + file);
      data.set(file, raw.toString('utf8', split + 1, end).replaceAll('\r\n', '\n'));
      start = end + 1;
    }
    if (start !== raw.length) throw new Error('Unexpected Git batch output');
  }
}

// Unchanged sources are normally represented by their names only. Fetch a
// referenced DDL from the same snapshot, never from a dirty checkout in CI.
const ddlReaders = new WeakMap();
function loadSnapshot(ref, changed) {
  const files =
    ref === 'worktree'
      ? list(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
      : ref === 'index'
        ? list(['ls-files', '--cached', '-z'])
        : list(['ls-tree', '-r', '--name-only', '-z', ref]);
  const data = new Map();
  const queued = [];
  const composeDirs = new Set([...changed].filter((f) => composeFile.test(f)).map(posix.dirname));
  for (const file of files) {
    if (
      !gateFile(file) &&
      !((codeArea.test(file) || (changed.has(file) && newSource(file))) && permittedSource(file))
    )
      continue;
    if (ref === 'worktree' && changed.has(file) && !existsSync(file)) continue;
    if (
      !gateFile(file) &&
      !changed.has(file) &&
      !(composeFile.test(file) && composeDirs.has(posix.dirname(file)))
    ) {
      data.set(file, '');
      continue;
    }
    if (ref === 'worktree') data.set(file, readFileSync(file, 'utf8').replaceAll('\r\n', '\n'));
    else queued.push(file);
  }
  if (queued.length) loadBlobs(ref, queued, data);
  ddlReaders.set(data, (file) => {
    if (changed.has(file) || !data.has(file) || !permittedSource(file) || !file.endsWith('.sql')) return;
    if (ref === 'worktree') return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : undefined;
    const entry = new Map();
    loadBlobs(ref, [file], entry);
    return entry.get(file);
  });
  return data;
}

function checkRegistry(snapshot, problems) {
  const { version, domains, modules, reviews } = readJson(snapshot, registry);
  if (version !== 1 || !Array.isArray(domains) || !Array.isArray(modules) || !reviews?.length)
    throw new Error('Invalid domain registry');
  const ids = domains.map((item) => item.id);
  if (
    unique(ids).length !== ids.length ||
    domains.some((d) => !d.scope?.trim() || !d.name?.trim() || !/^[a-z][a-z0-9-]+$/.test(d.id))
  )
    problems.push('Invalid domain definitions');
  const bound = new Set(),
    mapped = new Set();
  for (const item of modules) {
    if (
      !ids.includes(item.domain) ||
      !kinds.has(item.kind) ||
      !/^[.\w-]+(?:\/[\w-]+)*$/.test(item.root) ||
      item.root.split('/').some((part) => part === '.' || part === '..') ||
      mapped.has(item.root)
    )
      problems.push('Invalid or duplicate module: ' + item.root);
    mapped.add(item.root);
    if (
      !Array.isArray(item.ports) ||
      item.ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535) ||
      !Array.isArray(item.entries)
    )
      throw new Error('Bad module ports or entries: ' + item.root);
    for (const id of item.entries) {
      if (bound.has(id)) problems.push('Entry has multiple owners: ' + id);
      bound.add(id);
    }
  }
  for (const row of reviews)
    if (!mapped.has(row.module) || !row.condition || !row.asset)
      problems.push('Review lacks scope: ' + row.module);
  const current = entries(readJson(snapshot, catalog));
  if (
    unique(current.map(entryId)).length !== current.length ||
    unique(current.map((item) => item.id)).length !== current.length
  )
    problems.push('Duplicate entry identity or legacy_id');
  for (const entry of current) {
    const owner = modules.find((m) => contains(m.entries, entryId(entry)));
    if (!owner || !owner.ports.includes(entry.port))
      problems.push('No domain and port assignment: ' + entry.id);
  }
  for (const id of bound)
    if (!current.some((entry) => entryId(entry) === id)) problems.push('Stale entry assignment: ' + id);
  for (const file of paths(snapshot)) {
    if (/^(?:apps|packages|services|tools)\/[^/]+\//.test(file) && !mapped.has(rootOf(file)))
      problems.push('Unmapped module: ' + rootOf(file));
  }
  for (const file of paths(snapshot).filter(packagePattern.test.bind(packagePattern))) {
    const pkg = readJson(snapshot, file);
    const deps = dependencies(pkg);
    if (!Object.keys(deps).length) continue;
    const lockPath = file.replace(/package\.json$/, 'package-lock.json');
    if (!snapshot.has(lockPath)) {
      problems.push('Missing dependency lock: ' + file);
      continue;
    }
    const lock = readJson(snapshot, lockPath);
    const pinned = lock.packages?.[''];
    if (![2, 3].includes(lock.lockfileVersion) || !pinned) {
      problems.push('Incomplete dependency lock: ' + file);
      continue;
    }
    for (const kind of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const specs = pkg[kind] || {},
        locked = pinned[kind] || {};
      for (const name of unique([...Object.keys(specs), ...Object.keys(locked)])) {
        const target = lock.packages['node_modules/' + name];
        if (
          specs[name] !== locked[name] ||
          (!target?.version && !target?.link) ||
          (exactVersion.test(specs[name]) && specs[name] !== target.version)
        )
          problems.push('Lock drift: ' + file + ' ' + name);
      }
    }
  }
  return { modules, domains, current, reviews };
}

function decisions(snapshot, previous, changed, domains, modules, problems) {
  const result = [];
  for (const file of paths(snapshot).filter((p) => decisionPattern.test(p))) {
    const source = snapshot.get(file);
    const marker = /^<!-- architecture: (.+) -->\n/.exec(source);
    if (!marker) {
      problems.push('Missing decision metadata: ' + file);
      continue;
    }
    const record = parse(marker[1], file);
    if (
      file !== 'architecture/decisions/' + record.id + '.md' ||
      !record.domains?.length ||
      !record.domains.every((id) => domains.some((d) => d.id === id)) ||
      !record.modules?.length ||
      !record.modules.every((root) =>
        root === '.'
          ? record.domains.includes('engineering')
          : modules.some((m) => m.root === root && record.domains.includes(m.domain))
      ) ||
      !record.events?.length ||
      !record.events.every((event) => validEvents.has(event)) ||
      source.slice(marker[0].length).trim().length < 100
    ) {
      problems.push('Incomplete decision: ' + file);
      continue;
    }
    // A metadata-only edit or extra blank line does not document a new decision.
    const rationale = (text) => text.replace(/^<!-- architecture: .+ -->\n/, '').replace(/\s/g, '');
    if (changed.has(file) && rationale(previous?.get(file) || '') !== rationale(source)) result.push(record);
  }
  return result;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])])
  );
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// Bind the approval to the exact code diff, module assignment, exposed
// catalog entries and ADR. RFC files must not contribute to their own digest.
function approvalTarget(previous, current, changed, module, decision) {
  const file = 'architecture/decisions/' + decision + '.md';
  const files = [...changed]
    .filter(
      (path) =>
        (module.root === '.' ? !path.includes('/') : hasRoot(path, module.root)) &&
        !rfcPattern.test(path) &&
        (previous.has(path) || current.has(path))
    )
    .sort()
    .map((path) => [
      path,
      previous.has(path) ? sha256(previous.get(path)) : null,
      current.has(path) ? sha256(current.get(path)) : null,
    ]);
  const exposed = entries(readJson(current, catalog)).filter((row) => module.entries.includes(entryId(row)));
  return sha256(JSON.stringify(canonical({ module, entries: exposed, decision: current.get(file), files })));
}

// A port may be assigned through a local constant or an environment fallback.
// Count new listeners even when the chosen port already belongs to the service.
function bindings(source) {
  let count = 0;
  const ports = [];
  const pattern =
    /\.(?:listen|ListenAndServe|listenAndServe)\s*\(|\b(?:HTTPServer|uvicorn\.run|app\.run)\s*\(/g;
  for (const match of source.matchAll(pattern)) {
    const tail = source.slice(match.index + match[0].length, match.index + match[0].length + 350);
    const args = tail.split(/[;\r\n]/, 1)[0];
    let target = /(?:HTTPServer|\.run)/.test(match[0])
      ? /\bport\s*=\s*(\d+)|^\(\s*[^,]+,\s*(\d+)/.exec(args)?.slice(1).find(Boolean)
      : /^\s*\{/.test(args)
        ? /\bport\s*:\s*([^,}]+)/.exec(args)?.[1]
        : args.split(',')[0];
    target = (target || '').trim();
    const name = /^(?:Number\(\s*)?(\w+)\s*\)/.exec(target)?.[1] || (/^\w+$/.test(target) ? target : '');
    if (name && !/^\d/.test(name)) {
      const value = new RegExp('\\b(?:const|let|var)\\s+' + name + '\\s*=\\s*([^;,\\r\\n]+)').exec(source);
      if (value) target = value[1];
    }
    if (/^0(?:\s*\)|\s*$)/.test(target)) continue;
    count++;
    const port = /(?:^|\|\||\?\?|\bNumber\(|\bparseInt\(|:)\s*['"]?(\d{1,5})(?![\d.])/.exec(target);
    if (port && Number(port[1])) ports.push(Number(port[1]));
  }
  return { count, ports };
}

// Classify individual literals, never a whole script, port number or database name.
// Unknown command vectors, client wrappers and database ownership fail closed.
function clientLiterals(source, file, snapshot, modules) {
  if (!/\.[cm]?[jt]s$/.test(file) || !/_DB_PORT|--protocol=socket/.test(source)) return source;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) return source;
  const constants = new Map();
  const runners = new Map();
  const calls = [];
  const masked = [];
  const literal = (node) => (node && ts.isStringLiteralLike(node) ? node.text : undefined);
  const key = (node) => node?.name?.text;
  const property = (object, name) => {
    if (
      !object ||
      !ts.isObjectLiteralExpression(object) ||
      object.properties.some((prop) => ts.isSpreadAssignment(prop) || !key(prop))
    )
      return;
    const fields = object.properties.filter((p) => key(p) === name);
    if (fields.length === 1 && ts.isPropertyAssignment(fields[0])) return fields[0].initializer;
  };
  const refs = new Map();
  const constant = (node) => (node && ts.isIdentifier(node) ? constants.get(node.text) : undefined);
  const imported = (name, origin) =>
    tree.statements.some(
      (stmt) =>
        ts.isImportDeclaration(stmt) &&
        literal(stmt.moduleSpecifier) === origin &&
        stmt.importClause?.namedBindings?.elements?.some((item) => !item.propertyName && key(item) === name)
    );
  if (!imported('spawnSync', 'node:child_process')) return source;
  for (const stmt of tree.statements) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const)
      for (const decl of stmt.declarationList.declarations)
        if (ts.isIdentifier(decl.name)) constants.set(key(decl), decl.initializer);
    if (!ts.isFunctionDeclaration(stmt) || !stmt.body) continue;
    const decl = stmt.body.statements[0]?.declarationList?.declarations[0];
    const child = decl?.initializer;
    if (
      !child ||
      !ts.isCallExpression(child) ||
      child.expression.getText(tree) !== 'spawnSync' ||
      literal(child.arguments[0]) !== 'docker' ||
      !child.arguments[1] ||
      !ts.isIdentifier(child.arguments[1]) ||
      child.arguments[1].text !== key(stmt.parameters[0])
    )
      continue;
    // The first operation must pass the argument array directly to Docker.
    if (child.arguments.some(ts.isSpreadElement)) continue;
    const options = child.arguments[2];
    if (!options || !ts.isObjectLiteralExpression(options)) continue;
    const env = property(options, 'env');
    runners.set(key(stmt), {
      input: options.properties.some((p) => ts.isShorthandPropertyAssignment(p) && key(p) === 'input'),
      env:
        env &&
        ts.isObjectLiteralExpression(env) &&
        env.properties.some((p) => ts.isSpreadAssignment(p) && p.expression.getText(tree) === 'env'),
    });
  }
  // Reject shadowed or reassigned identifiers; evidence from a different
  // lexical binding cannot establish the command, client or file reader.
  const ambiguous = new Set();
  const visit = (node, top = true) => {
    if (ts.isIdentifier(node)) refs.set(node.text, (refs.get(node.text) ?? 0) + 1);
    if (top && ts.isIdentifier(node)) {
      const parent = node.parent;
      if (
        (ts.isVariableDeclaration(parent) && parent.name === node && parent.parent.parent.parent !== tree) ||
        (ts.isBindingElement(parent) && parent.name === node) ||
        (ts.isFunctionDeclaration(parent) && parent.name === node && parent.parent !== tree) ||
        (ts.isBinaryExpression(parent) &&
          parent.left === node &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      )
        ambiguous.add(node.text);
    }
    if (top && ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, (child) => visit(child, top && !ts.isFunctionLike(node)));
  };
  visit(tree);
  for (const name of ambiguous) {
    constants.delete(name);
    runners.delete(name);
  }
  const docker = (call) => ts.isIdentifier(call.expression) && runners.has(call.expression.text);
  const vectors = calls.filter(docker);
  for (const call of vectors) {
    if (!runners.get(call.expression.text).env) continue;
    const arg = call.arguments[0];
    const list = constant(arg) ?? arg;
    if (!list || !ts.isArrayLiteralExpression(list) || (list !== arg && refs.get(arg.text) !== 2)) continue;
    const words = list.elements.map(literal);
    if (
      words.length % 2 ||
      words.some((x) => !x) ||
      words[0] !== 'compose' ||
      words.slice(-3).join(' ') !== 'config --format json' ||
      words.slice(1, -3).some((x, i) => (i % 2 === 0 ? x !== '-f' : !/^[\w./-]+\.ya?ml$/.test(x)))
    )
      continue;
    const env = property(call.arguments[1], 'env');
    if (!env || !ts.isObjectLiteralExpression(env)) continue;
    for (const field of env.properties) {
      const name = key(field);
      if (!/^[A-Z_]+_DB_PORT$/.test(name) || property(env, name) !== field.initializer || !field.initializer)
        continue;
      const host = literal(property(env, name.replace(/PORT$/, 'HOST')));
      if (/^[\w.-]+\.invalid$/i.test(host) && /^\d{2,5}$/.test(literal(field.initializer)))
        masked.push(field.initializer);
    }
  }
  // A one-table aggregate is local only when the same socket client loaded
  // this module's own CREATE DATABASE / USE / CREATE TABLE into fresh tmpfs.
  const statementBlock = (node) => {
    while (node && !ts.isStatement(node)) node = node.parent;
    const block = node?.parent;
    if (
      block === tree ||
      (block &&
        ts.isBlock(block) &&
        ts.isTryStatement(block.parent) &&
        block.parent.parent === tree &&
        block === block.parent.tryBlock)
    )
      return block;
  };
  for (const [name, fn] of constants) {
    if (!fn || !ts.isArrowFunction(fn) || !ts.isCallExpression(fn.body) || !docker(fn.body)) continue;
    const forwarded = fn.body.arguments[1];
    if (
      !runners.get(fn.body.expression.text).input ||
      key(fn.parameters[0]) !== 'input' ||
      !forwarded ||
      !ts.isObjectLiteralExpression(forwarded) ||
      !forwarded.properties.some((p) => ts.isShorthandPropertyAssignment(p) && key(p) === 'input')
    )
      continue;
    const exec = fn.body.arguments[0];
    if (!exec || !ts.isArrayLiteralExpression(exec) || exec.elements.length !== 6) continue;
    const [command, stdin, id, shell, flags, client] = exec.elements;
    if (
      literal(command) !== 'exec' ||
      literal(stdin) !== '-i' ||
      literal(shell) !== 'bash' ||
      literal(flags) !== '-ec' ||
      !/^(?:\w+="\$\w+"\s+)?mysql(?:\s+--(?:user=\w+|protocol=socket|batch|skip-column-names))+$/.test(
        literal(client)
      ) ||
      !literal(client).includes('--protocol=socket') ||
      !constant(id)
        ?.getText(tree)
        .match(/^(?:['"][\w-]*['"]\s*\+\s*)?randomUUID\(\)$/) ||
      !imported('randomUUID', 'node:crypto')
    )
      continue;
    const start = vectors.find((call) => {
      if (
        call.expression.text !== fn.body.expression.text ||
        !(
          ts.isExpressionStatement(call.parent) ||
          (ts.isBinaryExpression(call.parent) &&
            call.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isExpressionStatement(call.parent.parent))
        )
      )
        return false;
      const args = call.arguments[0];
      if (!args || !ts.isArrayLiteralExpression(args) || args.elements.some(ts.isSpreadElement)) return false;
      const words = args.elements.map(literal);
      const container = args.elements[words.indexOf('--name') + 1];
      // A supplementary volume may only use the same fresh random name.
      const volumes = words.flatMap((word, i) => (word === '-v' ? [args.elements[i + 1]] : []));
      if (
        volumes.some(
          (v) =>
            !v ||
            !ts.isBinaryExpression(v) ||
            v.left.getText(tree) !== id.text ||
            v.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
            !/^:\/[\w-]+$/.test(literal(v.right)) ||
            literal(v.right) === ':/var'
        )
      )
        return false;
      return (
        words[0] === 'run' &&
        words.includes('--rm') &&
        container &&
        ts.isIdentifier(container) &&
        ['--name', '--network', '--tmpfs'].every((flag) => words.indexOf(flag) === words.lastIndexOf(flag)) &&
        container.text === id.text &&
        words.includes('--network') &&
        words[words.indexOf('--network') + 1] === 'none' &&
        words.includes('--tmpfs') &&
        words[words.indexOf('--tmpfs') + 1] === '/var/lib/mysql' &&
        !words.some((s) =>
          /^(?:-p|--publish|--net(?:$|=)|--network=|--mount|--volume|--tmpfs=|--name=)/.test(s)
        )
      );
    });
    if (!start || !statementBlock(start)) continue;
    const clients = calls.filter(
      (call) =>
        call.pos > start.end &&
        statementBlock(call) === statementBlock(start) &&
        ts.isIdentifier(call.expression) &&
        call.expression.text === name
    );
    for (const query of clients) {
      const input = query.arguments[0];
      const match =
        /^SELECT\s+COUNT\(\*\)(?:\s*,\s*SUM\(\w+\s*=\s*["']\w+["']\))*\s+FROM\s+(\w+)\.(\w+)\s*;?$/i.exec(
          literal(input)
        );
      if (
        !match ||
        query.arguments.length !== 1 ||
        !ts.isVariableDeclaration(query.parent) ||
        input.getText(tree).slice(1, -1) !== literal(input)
      )
        continue;
      const [, schema, table] = match;
      for (const setup of clients) {
        if (setup.end >= query.pos || !ts.isExpressionStatement(setup.parent) || setup.arguments.length !== 1)
          continue;
        const expr = setup.arguments[0];
        const load =
          expr && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken
            ? expr.right
            : expr;
        if (
          load !== expr &&
          (!/^['"]CREATE USER\s/i.test(expr.left.getText(tree)) ||
            !ts.isBinaryExpression(expr.left) ||
            !/;\s*$/.test(literal(expr.left.right)))
        )
          continue;
        if (!load || !ts.isCallExpression(load) || load.arguments.length !== 1) continue;
        const relative = literal(load.arguments[0]);
        if (!/^[\w-]+(?:\/[\w-]+)*\.sql$/.test(relative)) continue;
        const reader = constant(load.expression);
        if (!reader || !ts.isArrowFunction(reader) || !ts.isCallExpression(reader.body)) continue;
        const path = reader.body.arguments[0];
        if (
          reader.body.expression.getText(tree) !== 'readFileSync' ||
          !path ||
          !ts.isCallExpression(path) ||
          path.expression.getText(tree) !== 'join' ||
          path.arguments.length !== 2 ||
          path.arguments[1].getText(tree) !== key(reader.parameters[0])
        )
          continue;
        const root = constant(path.arguments[0])
          ?.getText(tree)
          .match(
            /^fileURLToPath\(\s*new URL\(\s*['"]((?:\.\.?\/)+)['"]\s*,\s*import\.meta\.url\s*\)\s*\)$/
          )?.[1];
        if (
          !root ||
          !imported('readFileSync', 'node:fs') ||
          !imported('join', 'node:path') ||
          !imported('fileURLToPath', 'node:url')
        )
          continue;
        const ddl = posix.join(posix.dirname(file), root, relative);
        if (!selectModule(modules, file) || selectModule(modules, ddl) !== selectModule(modules, file))
          continue;
        const sql = (snapshot.get(ddl) || ddlReaders.get(snapshot)?.(ddl))?.replace(/^--[^\n]*/gm, '').trim();
        if (!sql || sql.includes('/*') || (sql.match(/\bUSE\s+/gi) ?? []).length !== 1) continue;
        if (
          new RegExp('^CREATE DATABASE ' + schema + '(?:\\s+[\\w ]+)?;\\s*USE ' + schema + ';').test(sql) &&
          new RegExp('^CREATE TABLE ' + table + '\\s*\\(', 'm').test(sql)
        )
          masked.push(input);
      }
    }
  }
  for (const node of masked.sort((a, b) => b.end - a.end))
    source = source.slice(0, node.getStart(tree)) + ' '.repeat(node.getWidth(tree)) + source.slice(node.end);
  return source;
}

function signedApproval(record, keys, authors) {
  try {
    const { signature, ...request } = record;
    const { proposer, reviewer, owner, reason, alternatives, rollback, boundary, justification } = request;
    if (
      ![proposer, reviewer, owner, alternatives, rollback, boundary, justification].every(
        (v) => typeof v === 'string' && v.trim()
      )
    )
      return false;
    if (
      ![
        'isolated-failure',
        'independent-scale',
        'heterogeneous-stack',
        'independent-domain',
        'independent-owner',
      ].includes(reason)
    )
      return false;
    if (
      request.status !== 'approved' ||
      !/^[\da-f]{64}$/.test(request.targetSha256) ||
      typeof request.newService !== 'boolean' ||
      !Array.isArray(request.ports) ||
      request.ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535) ||
      !Object.hasOwn(keys, reviewer) ||
      [proposer, owner, ...authors].some(
        (value) => value.trim().toLowerCase() === reviewer.trim().toLowerCase()
      )
    )
      return false;
    const bytes = Buffer.from(signature, 'base64');
    if (bytes.length !== 64 || bytes.toString('base64') !== signature) return false;
    const key = createPublicKey(keys[reviewer]);
    return (
      key.asymmetricKeyType === 'ed25519' &&
      verify(null, Buffer.from(JSON.stringify(canonical(request))), key, bytes)
    );
  } catch {
    return false;
  }
}

function findings(previous, current, changed, keys = {}, authors = []) {
  const problems = [];
  const { modules, domains, current: items } = checkRegistry(current, problems);
  const records = decisions(current, previous, changed, domains, modules, problems);
  if (!previous) return unique(problems);
  const oldModules = previous.has(registry) ? readJson(previous, registry).modules : [];
  const prior = previous.has(catalog)
    ? entries(readJson(previous, catalog))
    : previous.has(legacyCatalog)
      ? entries(readJson(previous, legacyCatalog))
      : [];
  const approvals = paths(current)
    .filter((file) => rfcPattern.test(file) && changed.has(file))
    .flatMap((file) => {
      const record = readJson(current, file);
      const module = modules.find((item) => item.root === record.module);
      if (
        file !== 'architecture/rfc/' + record.id + '.json' ||
        !signedApproval(record, keys, authors) ||
        !module ||
        module.domain !== record.domain ||
        !records.some((item) => item.id === record.decision && item.modules.includes(module.root)) ||
        !record.ports.every((port) => module.ports.includes(port)) ||
        (previous.has(file) && readJson(previous, file).signature === record.signature) ||
        record.targetSha256 !== approvalTarget(previous, current, changed, module, record.decision)
      ) {
        problems.push('Invalid independent RFC approval: ' + file);
        return [];
      }
      return [record];
    });
  const need = (event, module, resource, dependency) => {
    if (!module) {
      problems.push('Missing module assignment: ' + resource);
      return;
    }
    const match = records.filter(
      (record) =>
        record.domains.includes(module.domain) &&
        record.modules.includes(module.root) &&
        record.events.includes(event) &&
        (!dependency || contains(record.dependencies, dependency))
    );
    if (!match.length) problems.push('Missing changed ADR: ' + event + ' ' + resource);
    if (event === 'service' || event === 'port') {
      if (
        !approvals.some(
          (r) =>
            r.module === module.root &&
            r.domain === module.domain &&
            match.some((a) => a.id === r.decision) &&
            (event === 'service' ? r.newService === true : r.ports?.includes(resource))
        )
      ) {
        problems.push('Missing signed RFC: ' + module.root + ' ' + event + ' ' + resource);
        for (const item of match)
          problems.push(
            'Review targetSha256: ' +
              item.id +
              ' ' +
              module.root +
              ' ' +
              approvalTarget(previous, current, changed, module, item.id)
          );
      }
    }
  };
  const oldRoots = new Set(paths(previous).map(rootOf));
  for (const module of modules) {
    const before = oldModules.find((m) => m.root === module.root);
    const executable = paths(current).some((file) => hasRoot(file, module.root));
    const existing = before
      ? before.kind === 'service' || before.kind === 'worker'
      : oldRoots.has(module.root);
    if (['service', 'worker'].includes(module.kind) && !existing && executable)
      need('service', module, module.root);
    if (previous.has(registry)) {
      for (const port of module.ports) if (!before?.ports.includes(port)) need('port', module, port);
      if (!before || before.domain !== module.domain || before.kind !== module.kind)
        need('infrastructure', module, module.root);
    }
  }
  for (const item of items) {
    const before = prior.find((entry) => entryId(entry) === entryId(item));
    const module = modules.find((m) => m.entries.includes(entryId(item)));
    const previousOwner = oldModules.find((m) => m.entries.includes(entryId(item)));
    if (
      !before ||
      before.port !== item.port ||
      before.path !== item.path ||
      before.host !== item.host ||
      before.access !== item.access ||
      (previous.has(catalog) && before.id !== item.id) ||
      (previousOwner && previousOwner.root !== module?.root)
    )
      need('entry', module, item.id);
    if (!prior.some((entry) => entry.port === item.port)) need('port', module, item.port);
    const newRoutes = new Set();
    for (const action of item.actions || []) {
      if (!before?.actions?.some((a) => a.route === action.route)) newRoutes.add(action.route);
      if (!before?.actions?.some((a) => publishedRoute(a) === publishedRoute(action)))
        newRoutes.add(publishedRoute(action));
    }
    for (const route of newRoutes) need('view', module, item.id + ' ' + route);
  }
  for (const old of prior)
    if (!items.some((item) => entryId(item) === entryId(old)))
      need(
        'entry',
        oldModules.find((m) => m.entries.includes(entryId(old))),
        old.id
      );

  for (const file of changed) {
    if (!current.has(file)) continue;
    const owner = !file.includes('/')
      ? { domain: 'engineering', root: '.', ports: [], entries: [] }
      : selectModule(modules, file);
    const text = current.get(file);
    const old = previous.get(file) || '';
    if (packagePattern.test(file)) {
      if (!previous.has(file)) need('infrastructure', owner, file);
      const initial = old ? dependencies(parse(old, file)) : {};
      const pkg = parse(text, file);
      for (const [name, version] of Object.entries(dependencies(pkg)))
        if (initial[name] !== version) {
          const spec = name + '@' + version;
          if (!exactVersion.test(version)) problems.push('Unpinned direct dependency: ' + file + ' ' + name);
          need('dependency', owner, spec, spec);
          if (!changed.has(file.replace(/package\.json$/, 'package-lock.json')))
            problems.push('Dependency change needs a lock diff: ' + file);
        }
    }
    if (file.endsWith('package-lock.json') && old) {
      const pkgFile = file.replace(/package-lock\.json$/, 'package.json');
      if (!current.has(pkgFile)) continue;
      const pkg = dependencies(readJson(current, pkgFile));
      const initial = previous.has(pkgFile) ? dependencies(readJson(previous, pkgFile)) : {};
      const before = parse(old, file).packages || {};
      const after = parse(text, file).packages || {};
      for (const [name, spec] of Object.entries(pkg)) {
        const key = 'node_modules/' + name;
        if (initial[name] !== spec || before[key]?.version === after[key]?.version) continue;
        const installed = name + '@' + after[key]?.version;
        need('dependency', owner, installed, installed);
        if (spec !== after[key]?.version)
          problems.push('Unpinned direct dependency: ' + pkgFile + ' ' + name);
      }
    }
    if (
      !(codeArea.test(file) || newSource(file)) ||
      !permittedSource(file) ||
      file === 'scripts/architecture-guard.mjs'
    )
      continue;
    if (!owner) {
      if (!old && !['apps/workspaces.json'].includes(file)) problems.push('Unassigned source: ' + file);
      continue;
    }
    const priorSource = clientLiterals(old, file, previous, oldModules.length ? oldModules : modules);
    const nextSource = clientLiterals(text, file, current, modules);
    const diff = (pattern) => {
      const before = new Set(Array.from(priorSource.matchAll(pattern), (m) => m[1] || m[0]));
      return unique(Array.from(nextSource.matchAll(pattern), (m) => m[1] || m[0])).filter(
        (value) => !before.has(value)
      );
    };
    const priorBindings = bindings(old),
      nextBindings = bindings(text);
    const ports = unique(
      [
        ...nextBindings.ports.filter((p) => !priorBindings.ports.includes(p)),
        ...(composeFile.test(file) ? diff(/(?:^|[[,])\s*["']?(?:[0-9.]+:)?(\d{1,5}):\d{1,5}/gm) : []),
        ...diff(
          /(?:\bEXPOSE\s+|\.listen\s*\(\s*|\b(?:hostPort|published|containerPort|[A-Z_]*_(?:HTTP_|HOST_)?PORT)\s*[:=]\s*|^\s*-\s*["']?(?:[0-9.]+:)?(?=\d{2,5}:))["']?(\d{2,5})(?!\d)/gm
        ),
        ...diff(
          /\b(?:const|let|var)\s+(?:port|httpPort|serverPort)\s*=(?!=)[^;,\r\n]{0,80}?(?:\|\||\?\?|:|-|=|\(|\s|['"])(\d{2,5})(?!\d)/g
        ),
        ...diff(/\b(?:const|let|var)\s+(?:port|httpPort|serverPort)\s*=\s*['"]?(\d{2,5})/g),
        ...diff(/\.listen\(\s*\{[^}]*?\bport\s*:\s*(\d{2,5})/g),
        ...(/(?:vite\.config|\/config[./]|[.]ya?ml$)/i.test(file)
          ? diff(/(?:^|[,{])\s*["']?port["']?\s*:\s*["']?(\d{2,5})/gim)
          : []),
      ].map(Number)
    );
    for (const port of ports) {
      if (!owner.ports.includes(port)) problems.push('Port missing from module: ' + file + ' ' + port);
      if (
        !previous.has(registry) &&
        prior.some((e) => e.port === port && owner.entries.includes(entryId(e))) &&
        owner.ports.includes(port)
      )
        continue;
      if (
        nextBindings.ports.includes(port) ||
        !oldModules.some((m) => m.root === owner.root && m.ports.includes(port))
      )
        need('port', owner, port);
    }
    if (nextBindings.count > priorBindings.count) need('service', owner, file);
    if (composeFile.test(file)) {
      const existingNames = paths(previous)
        .filter(
          (candidate) => composeFile.test(candidate) && posix.dirname(candidate) === posix.dirname(file)
        )
        .flatMap((candidate) => serviceNames(previous.get(candidate)));
      if (serviceNames(text).some((name) => !existingNames.includes(name))) need('service', owner, file);
    }
    if (!old && /\/Dockerfile(?:\.[^/]+)?$/i.test(file)) need('service', owner, file);
    const testFile =
      /\/(?:test|tests|fixtures|node_modules|public\/foundation)\//i.test(file) ||
      /(?:^|\/)(?:verify[-.]|test[-.]|isolated-|check-workspace|workspace-edge|.*\.test\.|.*\.spec\.)/.test(
        file
      );
    if (!old && /\.html$/.test(file)) need('view', owner, file);
    if (file.endsWith('.openapi.json')) {
      const priorPaths = old ? parse(old, file).paths || {} : {};
      const nextPaths = parse(text, file).paths || {};
      if (
        Object.keys(nextPaths).some((route) =>
          Object.keys(nextPaths[route]).some((method) => !priorPaths[route]?.[method])
        )
      )
        need('entry', owner, file);
      continue;
    }
    if (
      /\.(?:sql|prisma|schema\.json)$/.test(file) ||
      /\/(?:models?|entities|schemas?|migrations?)\/.+\.(?:[cm]?[jt]s|py|go|cs|java)$/i.test(file) ||
      /(?:domain-model|models?|[A-Za-z]+Schema)\.[cm]?[jt]s$/i.test(file) ||
      (!testFile &&
        diff(/\b((?:ALTER|DROP|CREATE)\s+(?:TABLE|VIEW|INDEX)\s+(?:IF NOT EXISTS\s+)?[\w.]+)/gi).length)
    )
      need('model', owner, file);
    if (!/\.(?:[cm]?[jt]sx?|py|go|cs|java|sql)$/.test(file)) continue;
    const imports = diff(/(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g);
    for (const spec of imports) {
      const target = spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), spec)) : spec;
      const other = selectModule(modules, target);
      if (other && other.root !== owner.root && other.kind !== 'library') {
        // Engineering contract fixtures may construct a temporary store. This
        // still requires an integration ADR. Service code has no such exception.
        if (
          !(testFile && owner.domain === 'engineering' && owner.kind === 'automation') &&
          /\/(?:db|dao|database|repositories|repository|store|models|[\w-]+(?:Repository|Store|Dao|Database))(?:[./]|$)/i.test(
            target
          )
        )
          problems.push('Direct external storage import: ' + file);
        need('integration', owner, file + ' -> ' + other.root);
      }
    }
    if (
      diff(
        /(?:\bfetch|axios(?:\.\w+)?|(?:http|https)\.(?:request|get)|requests\.\w+)\s*\(\s*([^\s,)\n]{1,160})/g
      ).some((value) => !/^(?:['"]\/(?!\/)|['"]\.\/)/.test(value))
    )
      need('integration', owner, file);
    const externalTables = diff(
      /\b(?:SELECT\b[^;]{0,2000}?\bFROM|DELETE\s+FROM|JOIN|UPDATE|INSERT\s+INTO|REFERENCES)\s+((?:(?:[\w-]+|\[[\w-]+\]|@[\w-]+|\x60[\w-]+\x60|"[\w-]+")\s*\.\s*){1,2}(?:[\w-]+|\[[\w-]+\]|\x60[\w-]+\x60|"[\w-]+"))/gi
    ).filter(
      (value) =>
        !/^(?:dbo|information_schema|sys|pg_catalog|main|temp)\.[^.]+$/i.test(
          value.replace(/[\s[\]"\x60]/g, '')
        )
    );
    if (
      externalTables.length ||
      diff(/\b(?:ATTACH\s+DATABASE|CREATE\s+DATABASE\s+LINK|OPENQUERY\s*\()/gi).length
    ) {
      problems.push('Cross-database access: ' + file);
    }
  }
  return unique(problems);
}

function previewSelection(input, available) {
  const rows = input.includes('\0') ? input.split('\0') : input.split(/\r?\n/);
  if (rows.at(-1) === '') rows.pop();
  const selected = new Set(rows);
  if (!selected.size || selected.size !== rows.length || rows.some((path) => !available.has(path)))
    throw new Error('Preview needs distinct, exact changed Git paths relative to the root');
  return selected;
}

function previewSnapshot(
  before,
  selected,
  read = (path) => {
    if (!existsSync(path)) return null;
    if (!lstatSync(path).isFile()) throw new Error('Preview accepts only regular files: ' + path);
    return readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  }
) {
  const result = new Map(before);
  if (ddlReaders.has(before)) ddlReaders.set(result, ddlReaders.get(before));
  for (const path of selected) {
    if (!gateFile(path) && !((codeArea.test(path) || newSource(path)) && permittedSource(path))) continue;
    const source = read(path);
    if (source === null) result.delete(path);
    else result.set(path, source);
  }
  return result;
}

function selfTest() {
  verifyInventory();
  const domain = { id: 'sample', name: 'Example', scope: 'Isolated verification' };
  const own = { root: 'apps/a', kind: 'service', ports: [8001], entries: ['a'], domain: 'sample' };
  const portal = {
    root: 'apps/infomat-portal',
    kind: 'service',
    ports: [8080],
    entries: [],
    domain: 'sample',
  };
  const record = {
    version: 1,
    domains: [domain],
    modules: [own, portal],
    reviews: [{ module: own.root, asset: 'legacy', condition: 'retain' }],
  };
  const items = [{ id: 'a', path: '/', port: 8001 }];
  const old = new Map([
    [registry, JSON.stringify(record)],
    [catalog, JSON.stringify({ entries: items })],
    ['apps/a/server.js', 'app.listen(8001)'],
  ]);
  const available = new Set(['apps/a/server.js', 'apps/a/unrelated.js', 'apps/a/.env', 'apps/a/new code.js']);
  const selection = previewSelection('apps/a/server.js\r\napps/a/new code.js\r\napps/a/.env\r\n', available);
  const preview = previewSnapshot(old, selection, (path) => {
    assert.ok(['apps/a/server.js', 'apps/a/new code.js'].includes(path));
    return path.endsWith('server.js') ? null : 'app.listen(8122)';
  });
  assert.ok(old.has('apps/a/server.js') && !preview.has('apps/a/server.js'));
  assert.ok(!preview.has('apps/a/unrelated.js'));
  assert.match(findings(old, preview, selection).join('\n'), /Missing signed RFC/);
  assert.deepEqual(previewSelection('apps/a/server.js\0', available), new Set(['apps/a/server.js']));
  for (const invalid of ['', '../bad\n', 'apps/a/*\n', 'apps/a/server.js\napps/a/server.js\n'])
    assert.throws(() => previewSelection(invalid, available));
  function run(files, keys = {}, authors = []) {
    const input = Object.entries(files).map(([file, data]) => [
      file,
      typeof data === 'string' ? data : JSON.stringify(data),
    ]);
    return findings(old, new Map([...old, ...input]), new Set(Object.keys(files)), keys, authors);
  }
  function denies(files, pattern) {
    assert.match(run(files).join('\n'), pattern);
  }
  const view = (route) => ({
    entries: [{ ...items[0], actions: [{ route: '/detail', ...(route && { compatibility: { route } }) }] }],
  });
  old.set(catalog, JSON.stringify(view('/')));
  assert.deepEqual(run({ [catalog]: view('/') }), []);
  denies({ [catalog]: view('/alt') }, /Missing changed ADR: view a \/alt/);
  denies({ [catalog]: view() }, /Missing changed ADR: view a \/detail/);
  denies(
    { [catalog]: { entries: [{ ...items[0], access: 'fixed', host: '127.0.0.1' }] } },
    /Missing changed ADR: entry/
  );
  old.set(catalog, JSON.stringify({ entries: items }));
  old.set('apps/a/compose.yaml', 'services:\n  api:\n    image: isolated\n');
  assert.deepEqual(
    run({ 'apps/a/compose.options.yaml': 'services:\n  api:\n    environment:\n      MODE: demo\n' }),
    []
  );
  denies(
    { 'apps/a/compose.options.yaml': 'services:\n  api:\n    ports:\n      - "8712:8001"\n' },
    /Missing signed RFC/
  );
  // First adoption: two existing entries share 9998. Renaming them via
  // legacy_id does not create a port or service, including external pages.
  const existing = [3000, 3130, 3001, 5173, 9998, 9998, 3088, 3090, 9997, 9992, 8080, 9999, 18080].map(
    (port, i) => ({ id: 'old-' + i, port, path: i === 5 ? '/material-readiness' : '/' })
  );
  const prior = new Map([
    [legacyCatalog, JSON.stringify(existing)],
    ['apps/a/server.js', 'app.listen(9998)'],
  ]);
  const adopted = {
    ...record,
    modules: [
      {
        ...own,
        entries: existing.slice(0, 10).map((e) => e.id),
        ports: unique(existing.slice(0, 10).map((e) => e.port)),
      },
      { ...portal, entries: ['old-10'] },
      {
        root: 'external/reference',
        kind: 'reference',
        domain: 'sample',
        ports: [9999, 18080],
        entries: ['old-11', 'old-12'],
      },
    ],
  };
  const renamed = existing.map(({ id, ...rest }, i) => ({ ...rest, legacy_id: id, id: 'new-' + i }));
  const first = new Map([
    ...prior,
    [catalog, JSON.stringify({ entries: renamed })],
    [registry, JSON.stringify(adopted)],
  ]);
  assert.deepEqual(findings(prior, first, new Set([catalog, registry])), []);
  assert.deepEqual(run({ 'apps/a/server.js': 'app.listen(8001);\nvoid 0;' }), []);
  assert.deepEqual(run({ 'apps/a/verify-test.js': "app.listen(0,'127.0.0.1');" }), []);
  denies({ 'apps/a/another.js': 'app.listen(8001)' }, /Missing signed RFC: apps\/a service/);
  denies(
    { 'apps/a/server.js': 'app.listen(8001);other.listen(8001)' },
    /Missing signed RFC: apps\/a service/
  );
  denies(
    { 'apps/a/server.js': 'app.listen(Number(process.env.PORT ?? 9002))' },
    /Missing signed RFC: apps\/a port 9002/
  );
  denies(
    { 'apps/a/server.js': 'const bind = 9099; app.listen(bind)' },
    /Missing signed RFC: apps\/a port 9099/
  );
  denies({ 'apps/a/worker.py': 'uvicorn.run(app, port=9012)' }, /Port missing from module: .* 9012/);
  denies({ 'apps/a/verify-another.js': 'app.listen(9010)' }, /Missing signed RFC/);
  denies(
    { 'apps/a/compose.yml': 'services:\n    next:\n        ports: ["9109:80"]\n' },
    /Missing signed RFC: apps\/a port 9109/
  );
  denies({ 'renamed/web.js': 'http.createServer().listen(9911)' }, /Unassigned source/);
  denies(
    { 'apps/a/query.js': "import '../infomat-portal/server/employeeRepository.js'" },
    /Direct external storage import/
  );
  denies(
    { 'apps/a/verify-workspace.js': "import '../infomat-portal/store.mjs'" },
    /Direct external storage import/
  );
  denies(
    { 'apps/a/query.js': "const query='SELECT * FROM [other].[dbo].[orders]'" },
    /Cross-database access/
  );
  assert.deepEqual(run({ 'apps/a/query.js': "const query='SELECT * FROM [dbo].[orders]'" }), []);
  const clientFile = 'apps/a/action.mjs';
  const ownedDdl = 'apps/a/resources/source.sql';
  const ddl = 'CREATE DATABASE local_db;\nUSE local_db;\nCREATE TABLE records (id int);';
  old.set(ownedDdl, ddl);
  const fixture = [
    "import {spawnSync} from 'node:child_process';",
    "import {randomUUID} from 'node:crypto';",
    "import {fileURLToPath} from 'node:url';",
    "import {join} from 'node:path';",
    "import {readFileSync} from 'node:fs';",
    "const root=fileURLToPath(new URL('./',import.meta.url));",
    "const read=file=>readFileSync(join(root,file),'utf8');",
    'const id=randomUUID();',
    "function invoke(args,{input,env}={}) { const result=spawnSync('docker',args,{input,env:{...env}}); return result; }",
    "const command=['compose','-f','app.yaml','config','--format','json'];",
    "invoke(command,{env:{LOCAL_DB_HOST:'db.invalid',LOCAL_DB_PORT:'3306'}});",
    "const query=input=>invoke(['exec','-i',id,'bash','-ec','mysql --protocol=socket'],{input});",
    "invoke(['run','--rm','--name',id,'--network','none','--tmpfs','/var/lib/mysql','db']);",
    "query(read('resources/source.sql'));",
    "const count=query('SELECT COUNT(*) FROM local_db.records;');",
  ].join('\n');
  assert.deepEqual(run({ [clientFile]: fixture }), []);
  assert.deepEqual(run({ [clientFile]: fixture.replace('3306', '12345') }), []);
  const scoped = 'try {\n' + fixture.slice(fixture.indexOf("invoke(['run'")) + '\n} finally {}';
  const isolated = fixture.slice(0, fixture.indexOf("invoke(['run'")) + scoped;
  assert.deepEqual(run({ [clientFile]: isolated }), []);
  assert.deepEqual(
    run({
      [clientFile]: fixture.replace("'/var/lib/mysql','db'", "'/var/lib/mysql','-v',id+':/material','db'"),
    }),
    []
  );
  for (const mutation of [
    fixture.replace('db.invalid', 'database.local'),
    fixture.replace("'config','--format','json'", "'up'"),
    fixture.replace('invoke(command', 'command.pop(); invoke(command'),
    fixture.replace("spawnSync('docker'", "spawnSync('other'"),
    fixture + '\nconst runtime={REAL_PORT:3306};',
    fixture + '\napp.listen(3306);',
    fixture + "\nconst image='EXPOSE 3306';",
    fixture + '\nconst deployment={published:3306};',
  ])
    denies({ [clientFile]: mutation }, /Port missing from module: .* 3306/);
  denies(
    { [clientFile]: fixture + '\napp.listen(Number(process.env.LOCAL_DB_PORT));' },
    /Missing signed RFC: .* service/
  );
  denies(
    { [clientFile]: fixture + "\napp.listen(Number(options.port ?? '0'),'127.0.0.1');" },
    /Missing signed RFC: .* service/
  );
  for (const mutation of [
    fixture.replace('local_db.records', 'remote_db.records'),
    fixture.replace('local_db.records', 'local_db.unowned'),
    fixture.replace('local_db.records', '[other].[dbo].[records]'),
    fixture.replace('records;', 'records JOIN other.records ON 1=1;'),
    fixture.replace('SELECT COUNT(*) FROM', 'DELETE FROM'),
    fixture.replace('--protocol=socket', '--protocol=tcp'),
    fixture.replace("'none'", "'bridge'"),
    fixture.replace("'--tmpfs'", "'--volume'"),
    fixture.replace("'--tmpfs'", "'--net','host','--tmpfs'"),
    fixture.replace("'--tmpfs'", "'--mount','source=permanent,target=/var/lib/mysql','--tmpfs'"),
    fixture.replace("'--tmpfs'", "'-v','live:/var/lib/mysql','--tmpfs'"),
    fixture.replace("'--tmpfs'", "'--publish','1234:5555','--tmpfs'"),
    fixture.replace("invoke(['run'", "false && invoke(['run'"),
    fixture.replace('query(read(', "query('untrusted' + read("),
    isolated.replace('try {', 'try {const query=external;'),
    isolated.replace('try {', 'try {const id=external;'),
    isolated.replace('try {', 'try {const read=external;'),
    fixture.replace("'--name',id", "'--name',another"),
    fixture.replace('query(read', 'if(false) query(read'),
    fixture.replace('resources/source.sql', '../infomat-portal/resources/source.sql'),
    fixture + "\nexternal('SELECT COUNT(*) FROM local_db.records;');",
    fixture + "\nquery('ATTACH DATABASE extra');",
    fixture + "\nquery('SELECT * FROM OPENQUERY(remote)');",
  ])
    denies({ [clientFile]: mutation }, /Cross-database access/);
  // Removing the proof from previously accepted code must invalidate the
  // same numeric port or table even when the underlying literals did not change.
  old.set(clientFile, fixture);
  denies({ [clientFile]: fixture.replace('db.invalid', 'live.local') }, /Port missing from module/);
  denies({ [clientFile]: fixture.replace('none', 'bridge') }, /Cross-database access/);
  denies({ [clientFile]: fixture, [ownedDdl]: ddl.replace('records', 'other') }, /Cross-database access/);
  old.delete(clientFile);
  old.delete(ownedDdl);
  denies({ 'apps/a/models/customer.js': 'export const name = 1;' }, /Missing changed ADR: model/);
  denies({ 'apps/a/models/verify-user.js': 'export const id = 1;' }, /Missing changed ADR: model/);
  denies({ 'apps/a/verify-model.sql': 'CREATE TABLE new_record (id int)' }, /Missing changed ADR: model/);
  denies({ 'apps/a/tool/package.json': { name: 'tool' } }, /Missing changed ADR: infrastructure/);
  const priorDecision = 'architecture/decisions/previous.md';
  const existingDecision =
    '<!-- architecture: ' +
    JSON.stringify({ id: 'previous', domains: ['sample'], modules: [own.root], events: ['model'] }) +
    ' -->\n' +
    'Initial rationale for an earlier change. '.repeat(4);
  const beforeDoc = new Map([...old, [priorDecision, existingDecision]]);
  const afterDoc = new Map([
    ...beforeDoc,
    [priorDecision, existingDecision + '\n'],
    ['apps/a/models.js', 'export const model=1'],
  ]);
  assert.match(
    findings(beforeDoc, afterDoc, new Set([priorDecision, 'apps/a/models.js'])).join('\n'),
    /Missing changed ADR: model/
  );
  const alias = { ...items[0], id: 'renamed', legacy_id: 'a' };
  denies({ [catalog]: { entries: [alias] } }, /Missing changed ADR: entry/);
  denies({ [catalog]: { entries: [...items, alias] } }, /Duplicate entry identity/);
  denies({ 'apps/a/server.js': 'app.listen(8001);\napp.listen(9000);' }, /Missing signed RFC/);
  denies(
    { 'apps/a/server.js': "app.listen(8001);\nfetch('https://external.invalid/api')" },
    /Missing changed ADR: integration/
  );
  denies({ 'apps/stray/page.js': 'void 0' }, /Unmapped module/);
  denies({ 'apps/a/server.js': 'app.listen(8123)' }, /Missing signed RFC/);
  denies(
    { 'apps/a/compose.yaml': 'services:\n  foreign:\n    ports:\n      - "8177:8177"\n' },
    /Missing signed RFC/
  );
  denies({ 'apps/a/api.js': "fetch('http://other/service')" }, /Missing changed ADR: integration/);
  denies({ 'apps/a/records.js': "const sql='SELECT * FROM overseas.orders'" }, /Cross-database access/);
  denies({ 'apps/a/model.sql': 'ALTER TABLE items ADD revision int' }, /Missing changed ADR: model/);
  denies({ 'apps/a/page.html': '<main></main>' }, /Missing changed ADR: view/);
  denies({ 'apps/a/package.json': { dependencies: { x: '^1.0.0' } } }, /Missing dependency lock/);
  const manifest = 'apps/a/package.json',
    lock = 'apps/a/package-lock.json';
  const locked = (spec, version) => ({
    lockfileVersion: 3,
    packages: { '': { dependencies: { x: spec } }, 'node_modules/x': { version } },
  });
  denies(
    { [manifest]: { dependencies: { x: '1.0.0-beta' } }, [lock]: locked('1.0.0-beta', '2.0.0') },
    /Lock drift/
  );
  const priorLock = new Map([
    ...old,
    [manifest, JSON.stringify({ dependencies: { x: '^1.0.0' } })],
    [lock, JSON.stringify(locked('^1.0.0', '1.0.0'))],
  ]);
  const drift = new Map([...priorLock, [lock, JSON.stringify(locked('^1.0.0', '1.1.0'))]]);
  assert.match(
    findings(priorLock, drift, new Set([lock])).join('\n'),
    /Missing changed ADR: dependency x@1.1.0/
  );
  denies(
    { [catalog]: { entries: [...items, { id: 'accounting', path: '/foo', port: 8001 }] } },
    /No domain and port assignment/
  );
  const second = { root: 'apps/b', domain: 'sample', kind: 'service', entries: [], ports: [8181] };
  const adr = {
    id: 'sample',
    domains: ['sample'],
    modules: ['apps/b'],
    events: ['service', 'port', 'infrastructure'],
  };
  const candidate = {
    [registry]: { ...record, modules: [own, portal, second] },
    'architecture/decisions/sample.md':
      '<!-- architecture: ' + JSON.stringify(adr) + ' -->\n' + 'Synthetic rationale. '.repeat(10),
    'apps/b/server.js': 'app.listen(8181)',
  };
  const rfc = 'architecture/rfc/sample.json';
  const candidateSnapshot = new Map([
    ...old,
    ...Object.entries(candidate).map(([file, data]) => [
      file,
      typeof data === 'string' ? data : JSON.stringify(data),
    ]),
  ]);
  const request = {
    id: 'sample',
    status: 'approved',
    module: 'apps/b',
    domain: 'sample',
    newService: true,
    ports: [8181],
    decision: 'sample',
    targetSha256: approvalTarget(old, candidateSnapshot, new Set(Object.keys(candidate)), second, 'sample'),
    proposer: 'author',
    owner: 'owner',
    reviewer: 'reviewer',
    reason: 'isolated-failure',
    justification: 'Independent workload',
    boundary: 'isolated data',
    alternatives: 'embedded module',
    rollback: 'disable candidate',
  };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keys = { reviewer: publicKey.export({ format: 'pem', type: 'spki' }) };
  const signed = (body) => ({
    ...body,
    signature: sign(null, Buffer.from(JSON.stringify(canonical(body))), privateKey).toString('base64'),
  });
  const otherDecision = { id: 'other', domains: ['sample'], modules: [portal.root], events: ['model'] };
  denies(
    {
      'apps/a/models.js': 'export const indices = [];',
      'architecture/decisions/other.md':
        '<!-- architecture: ' + JSON.stringify(otherDecision) + ' -->\n' + 'Different module. '.repeat(10),
    },
    /Missing changed ADR: model/
  );
  denies(candidate, /Missing signed RFC/);
  denies({ ...candidate, [rfc]: request }, /Invalid independent RFC/);
  assert.deepEqual(run({ ...candidate, [rfc]: signed(request) }, keys), []);
  for (const changedTarget of [
    { 'apps/b/server.js': 'other.listen(8181)' },
    { 'apps/b/handlers.js': 'export function handle() {}' },
    { 'architecture/decisions/sample.md': candidate['architecture/decisions/sample.md'] + 'new behavior' },
    { [registry]: { ...record, modules: [own, portal, { ...second, ports: [8181, 8120] }] } },
  ])
    assert.match(
      run({ ...candidate, [rfc]: signed(request), ...changedTarget }, keys).join('\n'),
      /Invalid independent RFC/
    );
  for (const record of [
    signed({ ...request, proposer: 'reviewer' }),
    signed({ ...request, owner: 'reviewer' }),
    { ...signed(request), ports: [8182] },
  ]) {
    assert.match(run({ ...candidate, [rfc]: record }, keys).join('\n'), /Invalid independent RFC/);
  }
  assert.match(
    run({ ...candidate, [rfc]: signed(request) }, keys, ['reviewer']).join('\n'),
    /Invalid independent RFC/
  );
  assert.deepEqual(run({ 'apps/a/view.js': 'document.body.focus()' }), []);
  console.log('Architecture guard positive and negative checks passed');
}

function main(args) {
  if (args.length === 1 && args[0] === '--self-test') {
    selfTest();
    return;
  }
  const staged = args[0] === '--staged';
  const committed = args[0] === '--base';
  const preview = args[0] === '--preview-stdin';
  const working = args[0] === '--working' || preview;
  const inventory = args[0] === '--inventory';
  if (
    (committed && args.length !== 2) ||
    (!committed && args.length !== (staged || working || inventory ? 1 : 0))
  )
    throw new Error(
      'Usage: architecture-guard.mjs [--working | --preview-stdin | --staged | --base REF | --inventory | --self-test]'
    );
  const base = committed
    ? git(['rev-parse', '--verify', '--end-of-options', args[1] + '^{commit}']).trim()
    : 'HEAD';
  const available = new Set(
    staged
      ? list(['diff', '--name-only', '--no-renames', '--cached', '-z', base, '--'])
      : committed
        ? list(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'])
        : working
          ? [
              ...list(['diff', '--name-only', '--no-renames', '-z', base, '--']),
              ...list(['ls-files', '--others', '--exclude-standard', '-z']),
            ]
          : []
  );
  const changed = preview ? previewSelection(readFileSync(0, 'utf8'), available) : available;
  if (preview)
    console.log('Preview only: HEAD plus ' + changed.size + ' selected changed paths. No index writes.');
  if ((staged || committed || working) && !changed.size) {
    console.log('No changed files');
    return;
  }
  const before = staged || committed || working ? loadSnapshot(base, changed) : null;
  const current = preview
    ? previewSnapshot(before, changed)
    : loadSnapshot(staged ? 'index' : committed ? 'HEAD' : 'worktree', changed);
  const authors = [process.env.GITHUB_ACTOR || ''];
  if (committed)
    authors.push(
      ...git(['log', '--format=%ae', base + '..HEAD'])
        .trim()
        .split('\n')
    );
  if (staged || working) authors.push(git(['var', 'GIT_AUTHOR_IDENT']).split('<')[1]?.split('>')[0] || '');
  const keys = before
    ? parse(process.env.ARCHITECTURE_APPROVERS_JSON || '{}', 'ARCHITECTURE_APPROVERS_JSON')
    : {};
  const issues = findings(before, current, changed, keys, authors);
  if (issues.length) throw new Error(issues.join('\n'));
  const { modules, reviews } = readJson(current, registry);
  const locks = paths(current).filter((f) => f.endsWith('package-lock.json'));
  if (inventory) {
    for (const file of list([
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      'architecture/contracts/*.openapi.json',
    ]))
      current.set(file, '');
    console.log(
      JSON.stringify(
        {
          ...reviewInventory(current, modules, reviews),
          locks,
          modules: modules.map(({ root, kind, domain }) => ({ root, kind, domain })),
        },
        null,
        2
      )
    );
  } else
    console.log(
      'Architecture guard passed: ' +
        modules.length +
        ' modules, ' +
        locks.length +
        ' dependency locks, ' +
        changed.size +
        ' changed files'
    );
}

export { loadSnapshot, findings };
try {
  if (import.meta.main) main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
