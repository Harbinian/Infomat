import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

// Keep the pin in the caller. Replacing a contract and its manifest together must fail.
export function verifyContract(directory, pin) {
  if (!(directory instanceof URL) || directory.protocol !== 'file:' || !directory.pathname.endsWith('/'))
    throw new Error('LOCK_DIRECTORY');
  function checked(name, expected) {
    const bytes = readFileSync(new URL(name, directory));
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error(name === 'lock-v1.json' ? 'LOCK_MANIFEST' : 'LOCK_DIGEST');
    return bytes;
  }
  const lock = JSON.parse(checked('lock-v1.json', pin));
  const files = Object.keys(lock.files);
  const names = files.filter((n) => /^[a-z][a-z0-9-]*-v1\.schema\.json$/.test(n));
  if (
    files.length !== 3 ||
    names.length !== 1 ||
    !files.includes('openapi-v1.json') ||
    !files.includes('REVIEW.md')
  )
    throw new Error('LOCK_FILES');
  const load = (name) => checked(name, lock.files[name]);
  const openapi = JSON.parse(load('openapi-v1.json'));
  const schema = JSON.parse(load(names[0]));
  load('REVIEW.md');
  const { version, scope } = lock;
  if (
    scope !== 'isolated' ||
    !/^1\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    schema.version !== version ||
    openapi.info.version !== version ||
    schema.$defs.Meta.properties.contract.const !== version
  )
    throw new Error('LOCK_VERSION');
  return freeze({ openapi, schema, version, scope, lock });
}
