const { detailSelect } = require('../mdm-platform/server/directoryPersonnel');

const columns = {
  employment_stage:"enum('regular','probation','internship')",
  job_title:'varchar(128)',
  gender:"enum('male','female')",
  hire_date:'date',
  personnel_category:"enum('staff','worker')",
  oa_no:'varchar(128)'
};
const personnelColumns = Object.keys(columns);

async function personnelColumnsReady(db, database) {
  const [rows] = await db.execute(`SELECT COLUMN_NAME AS name,COLUMN_TYPE AS type,IS_NULLABLE AS nullable
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='person'`, [database]);
  const existing = rows.filter(({name}) => Object.hasOwn(columns,name));
  if (!existing.length) return false;
  if (existing.length !== personnelColumns.length ||
      existing.some(({name,type,nullable}) => type !== columns[name] || nullable !== 'YES')) {
    throw new Error('Directory personnel column definition differs');
  }
  return true;
}

// Run only as an explicit schema preparation step against a verified directory.
async function preparePersonnelColumns(db, database) {
  if (!/^directory_[a-z0-9_]{1,54}$/.test(database)) throw new Error('Invalid directory personnel database');
  const [[gate]] = await db.query(`SELECT singleton FROM ${database}.directory_authority_lock WHERE singleton=1`);
  const [[table]] = await db.execute("SELECT TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME='person'",[database]);
  if (!gate || table?.type !== 'BASE TABLE') throw new Error('Directory personnel target is not prepared');
  if (await personnelColumnsReady(db,database)) return false;
  const additions = personnelColumns.map(name => `ADD COLUMN ${name} ${columns[name]} NULL`);
  await db.query(`ALTER TABLE ${database}.person ${additions.join(', ')}`);
  return true;
}

function verifyPersonnelColumns(db) {
  return db.query(`SELECT person_id${detailSelect} FROM person LIMIT 0`);
}

module.exports = {personnelColumns, personnelColumnsReady, preparePersonnelColumns, verifyPersonnelColumns};
