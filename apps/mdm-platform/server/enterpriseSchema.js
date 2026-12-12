const { compareCreateStatements, schemaComponents } = require('./processV7M0Baseline');

const statements = [
  ...require('./enterpriseIdentitySchema').statements,
  ...require('./enterpriseRegistrySchema').statements,
  ...require('./enterpriseEditionSchema').statements
];
const tables = statements.map(sql => {
  const [,name] = sql.match(/^CREATE TABLE IF NOT EXISTS (enterprise_\w+)\s*\(/i);
  const components = schemaComponents(sql);
  const columns = [...components].filter(([key]) => key.startsWith('column:')).map(([,value]) => value.name);
  return {name,columns,components,sql};
});

function columnProbes() {
  return tables.map(({name,columns}) => 'SELECT '+columns.map(c => '`'+c+'`').join(',')+' FROM `'+name+'` LIMIT 0');
}

// MySQL adds a supporting index when a foreign key does not have a covering index already.
function isAutomaticForeignKeyIndex(difference, expected) {
  if (difference.difference !== 'unexpected' || !difference.component.startsWith('index:')) return false;
  const index = difference.actual, fk = expected.get('foreign_key:'+index.name);
  return fk && !index.unique && JSON.stringify(fk.columns) === JSON.stringify(index.columns);
}
async function inspect(db) {
  const names = tables.map(t => t.name);
  const [rows] = await db.execute('SELECT TABLE_NAME name,ENGINE engine,TABLE_COLLATION collation_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('+names.map(() => '?').join(',')+')',names);
  const existing = new Map(rows.map(row => [row.name,row]));
  const missing = [], incompatible = [];
  for (const {name,components,sql} of tables) {
    const row = existing.get(name);
    if (!row) { missing.push(name); continue; }
    const [[actual]] = await db.query('SHOW CREATE TABLE `'+name+'`');
    const { differences } = compareCreateStatements(sql,actual['Create Table']);
    const collation = sql.match(/COLLATE=(\w+)/i)?.[1];
    if (row.engine !== 'InnoDB' || (collation && collation !== row.collation_name) ||
        differences.some(d => !isAutomaticForeignKeyIndex(d,components))) incompatible.push(name);
  }
  return { missing,incompatible,ready:missing.length === 0 && incompatible.length === 0 };
}
module.exports = { statements,tables,columnProbes,inspect };
