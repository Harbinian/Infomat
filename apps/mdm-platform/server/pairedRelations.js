// Only code-owned identifiers enter query templates. No SQL or table name comes from callers.
const schema = require('../shared/paired-storage.schema.json');
const version = schema.properties.version.const;
const interfaces = schema.definitions.readInterfaces.const;
const base = Object.freeze(
  Object.fromEntries(
    [...Object.keys(interfaces.master), ...Object.keys(interfaces.directory)].map((name) => [name, name])
  )
);
const readers = Object.fromEntries(
  Object.entries(interfaces).map(([role, mappings]) => {
    const selected = { ...base };
    for (const [table, [relation, fields]] of Object.entries(mappings)) {
      if (![table, relation, ...fields.split(',')].every((key) => /^[a-z][a-z0-9_]{0,63}$/.test(key)))
        throw new Error('PAIRED_IDENTIFIER_INVALID');
      selected[table] = relation;
    }
    return [role, Object.freeze(selected)];
  })
);

function paired(env = process.env) {
  return env.NODE_ENV === 'test' && env.DIRECTORY_SPLIT_ISOLATED === '1' && !!env.PAIRED_MANIFEST_DIGEST;
}
function relations(role, env = process.env) {
  if (!Object.hasOwn(readers, role)) throw new Error('PAIRED_ROLE_INVALID');
  return paired(env) ? readers[role] : base;
}

module.exports = { interfaces, version, paired, relations };
