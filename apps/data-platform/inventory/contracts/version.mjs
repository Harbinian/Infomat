import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// Pinned separately so rewriting the files and their manifest together cannot pass CI.
const lockHash = 'ca42a0c960b7ca156b8cb86d510bda890aae59fbbdc2803eff58d07607791ff7';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const original = (name) => readFileSync(new URL(name, import.meta.url));
function requireGate(ok, code) {
  if (!ok) throw Object.assign(new Error(code), { code });
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const x of Object.values(value)) freeze(x);
    Object.freeze(value);
  }
  return value;
}

export function verifyLock({ read = original } = {}) {
  const raw = read('lock-v1.json');
  requireGate(digest(raw) === lockHash, 'LOCK_MANIFEST');
  const lock = JSON.parse(raw);
  const load = (name) => {
    const bytes = read(name);
    requireGate(digest(bytes) === lock.files[name], 'LOCK_DIGEST');
    return bytes.toString('utf8');
  };
  const bundle = {
    version: lock.version,
    scope: lock.scope,
    lock,
    schema: JSON.parse(load('inventory-v1.schema.json')),
    openapi: JSON.parse(load('openapi-v1.json')),
    review: load('REVIEW.md'),
  };
  requireGate(
    bundle.version === '1.0.0' &&
      bundle.scope === 'isolated' &&
      bundle.schema.version === bundle.version &&
      bundle.openapi.info.version === bundle.version,
    'LOCK_VERSION'
  );
  inspect(bundle);
  return freeze(bundle);
}

const present = (s) => typeof s === 'string' && s.trim().length > 0;
function parse(version) {
  requireGate(
    typeof version === 'string' && /^[1-9]\d*\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    'SEMVER_STABLE'
  );
  const parts = version.split('.').map(Number);
  requireGate(parts.every(Number.isSafeInteger), 'SEMVER_RANGE');
  return parts;
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Only local JSON pointers and the matching major's schema file are allowed.
function references(value, root, schema, file) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, '$ref')) {
    const parts = typeof value.$ref === 'string' ? value.$ref.split('#/') : [];
    requireGate(parts.length === 2 && (!parts[0] || parts[0] === file), 'REFERENCE_SCOPE');
    let cursor = parts[0] ? schema : root;
    for (const part of parts[1].split('/')) {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
      requireGate(cursor && Object.hasOwn(cursor, key), 'REFERENCE_TARGET');
      cursor = cursor[key];
    }
  }
  for (const child of Object.values(value)) references(child, root, schema, file);
}

function inspect(bundle) {
  const { version, scope, schema, openapi, review } = bundle;
  const release = parse(version);
  requireGate(isDeepStrictEqual(bundle, JSON.parse(JSON.stringify(bundle))), 'BUNDLE_JSON');
  requireGate(
    scope === 'isolated' &&
      schema?.version === version &&
      openapi?.info?.version === version &&
      schema.$id === 'urn:infomat:inventory:' + version &&
      present(review),
    'BUNDLE_VERSION'
  );
  const wire = schema.$defs?.Meta?.properties?.contract?.const;
  requireGate(
    wire === schema.$defs?.Notification?.properties?.contract?.const &&
      parse(wire)[0] === release[0] &&
      compare(parse(wire), release) <= 0,
    'WIRE_VERSION'
  );
  const prefix = '/api/inventory/v' + release[0] + '/';
  const paths = Object.keys(openapi.paths || {});
  requireGate(
    paths.length &&
      paths.every(
        (path) =>
          path.startsWith(prefix) && /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path.slice(prefix.length))
      ),
    'ROUTE_VERSION'
  );
  const topic = openapi['x-topic'];
  const topicPrefix = 'inventory.v' + release[0] + '.';
  requireGate(
    present(topic?.name) &&
      topic.name.startsWith(topicPrefix) &&
      /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(topic.name.slice(topicPrefix.length)) &&
      present(topic.message?.$ref),
    'TOPIC_VERSION'
  );
  const operations = new Set();
  for (const path of paths) {
    const operation = openapi.paths[path]?.get;
    requireGate(
      present(operation?.operationId) &&
        !operations.has(operation.operationId) &&
        operation.responses?.['200'],
      'OPERATION_INVALID'
    );
    operations.add(operation.operationId);
  }
  const file = 'inventory-v' + release[0] + '.schema.json';
  references(schema, schema, schema, file);
  references(openapi, openapi, schema, file);
  return release;
}

// Compare the accepted and returned JSON shapes, including undocumented constraints.
// A new label for a package does not change the strict, literal wire version.
function meaning({ review, version, lock: _lock, ...content }) {
  const copy = structuredClone(content);
  delete copy.schema.version;
  delete copy.schema.$id;
  delete copy.openapi.info.version;
  copy.review = review.replace('# 存货供数契约 ' + version + ' 技术评审', '# 存货供数契约 技术评审');
  return copy;
}
function verifyBaseline(bundle) {
  if (bundle.version === '1.0.0') {
    const pinned = verifyLock();
    requireGate(isDeepStrictEqual({ lock: pinned.lock, ...bundle }, pinned), 'BASELINE_MISMATCH');
  }
}
function changesBetween(a, b, prefix, changes) {
  if (isDeepStrictEqual(a, b)) return;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
    changes.push(prefix);
    return;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    changesBetween(a[key], b[key], prefix ? prefix + '.' + key : key, changes);
  }
}

export function assertEvolution(oldBundle, nextBundle, transition = {}) {
  verifyBaseline(oldBundle);
  const from = inspect(oldBundle),
    to = inspect(nextBundle);
  requireGate(compare(to, from) > 0, 'SEMVER_ORDER');
  const changes = [];
  changesBetween(meaning(oldBundle), meaning(nextBundle), '', changes);
  const additions = new Set(
    Object.keys(nextBundle.openapi.paths)
      .filter((path) => {
        const entry = nextBundle.openapi.paths[path];
        return (
          !Object.hasOwn(oldBundle.openapi.paths, path) &&
          Object.keys(entry).length === 1 &&
          !['security', 'servers', 'callbacks'].some((key) => Object.hasOwn(entry.get, key))
        );
      })
      .map((path) => 'openapi.paths.' + path)
  );
  const breaking = changes.some((change) => !additions.has(change));
  requireGate(!breaking || to[0] > from[0], 'MAJOR_REQUIRED');
  requireGate(!additions.size || to[0] > from[0] || to[1] > from[1], 'MINOR_REQUIRED');
  requireGate(transition?.retainOld === true && present(transition.legacyCheck), 'COMPATIBILITY_EVIDENCE');
  const level = to[0] > from[0] ? 'major' : to[1] > from[1] ? 'minor' : 'patch';
  if (level === 'major') {
    for (const key of ['parallel', 'comparison', 'migration', 'subscriptions', 'rollback', 'retirement']) {
      requireGate(present(transition[key]), 'TRANSITION_REQUIRED_' + key);
    }
  }
  return freeze({ from: oldBundle.version, to: nextBundle.version, level, breaking, changes });
}

// Mount distinct Node HTTP handlers without rewriting URLs or borrowing another version's auth.
export function createVersionRouter(mounts, transition) {
  requireGate(Array.isArray(mounts) && mounts.length >= 1 && mounts.length <= 2, 'ROUTE_MOUNTS');
  const routes = new Map();
  for (const { bundle, handler } of mounts) {
    inspect(bundle);
    requireGate(typeof handler === 'function', 'ROUTE_HANDLER');
    for (const path of Object.keys(bundle.openapi.paths)) {
      requireGate(!routes.has(path), 'ROUTE_COLLISION');
      routes.set(path, handler);
    }
  }
  if (mounts.length === 2) {
    const decision = assertEvolution(mounts[0].bundle, mounts[1].bundle, transition);
    requireGate(decision.level === 'major', 'ROUTE_MAJOR');
  } else {
    const bundle = mounts[0].bundle;
    if (bundle.version === '1.0.0') verifyBaseline(bundle);
    else assertEvolution(verifyLock(), bundle, transition);
  }
  return (req, res) => {
    const handler = routes.get(req.url.split('?', 1)[0]);
    if (handler) return handler(req, res);
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    res.end();
  };
}
