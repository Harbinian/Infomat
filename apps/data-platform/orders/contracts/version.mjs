import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const manifest = '0d2ff378b1ddd80fba57f26c991a6bb25c32992288db4a84b279376f029af326';
const original = (name) => readFileSync(new URL(name, import.meta.url));
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function verifyLock({ read = original } = {}) {
  function checked(name, expected) {
    const bytes = read(name);
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error(name === 'lock-v1.json' ? 'LOCK_MANIFEST' : 'LOCK_DIGEST');
    return bytes;
  }
  const lock = JSON.parse(checked('lock-v1.json', manifest));
  const load = (name) => checked(name, lock.files[name]);
  const openapi = JSON.parse(load('openapi-v1.json'));
  const schema = JSON.parse(load('orders-v1.schema.json'));
  load('REVIEW.md');
  if (
    lock.scope !== 'isolated' ||
    lock.version !== '1.0.0' ||
    schema.version !== lock.version ||
    openapi.info.version !== lock.version ||
    schema.$defs.Meta.properties.contract.const !== lock.version
  )
    throw new Error('LOCK_VERSION');
  return freeze({ openapi, schema, version: lock.version, scope: lock.scope, lock });
}
