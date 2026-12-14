const {directoryEmployment} = require('./directoryPersonnel');

const headers = ['工号','姓名','所属部门','在职状态'];
const statusLabels = {active:'在职',active_regular:'在职已转正',active_probation:'在职试用期',
  active_internship:'在职实习期',leave:'离职',suspended:'停职',inactive:'停用'};

async function employeeRows(db, scope) {
  if (scope && !scope.keys.length) return [];
  const filter = scope ? ' WHERE ' + (scope.departments ? 'd.code' : 'p.employee_no') + ' IN (?)' : '';
  const [rows] = await db.query(`SELECT CAST(p.person_id AS CHAR) id,p.employee_no,p.person_name,
    d.name AS department,p.current_department_id,p.employment_status,p.employment_stage
    FROM person p LEFT JOIN departments d ON d.id=p.current_department_id` + filter + ' ORDER BY p.employee_no',
    scope ? [scope.keys] : []);
  return rows.map(row => {
    const status = statusLabels[directoryEmployment(row)];
    if (!status || (!row.department && row.current_department_id !== null)) throw new Error('Invalid employee projection');
    return {id:row.id,values:[row.employee_no,row.person_name,row.department || '',status]};
  });
}

// Called inside the source save transaction, after its directory writer lock.
async function captureEmployeeChanges(db, kind, changes, apply) {
  const departments = kind === 'organization';
  const affected = changes.filter(c => !c.same && (!departments ||
    (c.entity !== 'office' && c.existing && c.existing.name !== c.desired.name)));
  const scope = {departments,keys:affected.map(c => departments ? c.desired.code : c.desired.employee_no)};
  const before = new Map((await employeeRows(db,scope)).map(r => [r.id,r.values]));
  await apply();
  const after = await employeeRows(db,scope);
  return after.filter(r => !before.has(r.id) || r.values.some((v,i) => before.get(r.id)[i] !== v));
}

const protocol = 'employee-directory-changes-v1';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const cursorPattern = new RegExp('^[0-9a-f]{64}\\.(?:0|' + uuid + ')$');
const kinds = "p.kind IN ('roster','organization')";
async function readEmployeeFeed(pool, after, retainedStream) {
  const db = await pool.getConnection();
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await db.beginTransaction();
    const [[source]] = await db.query("SELECT SHA2(CONCAT_WS('/',DATABASE(),@@server_uuid),256) stream");
    // An isolated, verified copy keeps the source stream so existing consumers
    // can continue from their last publication, including an empty baseline.
    const stream = retainedStream ?? source.stream;
    if (!/^[a-f0-9]{64}$/.test(stream)) throw new Error('Invalid directory stream');
    let result;
    if (after === undefined) {
      const [[last]] = await db.execute('SELECT publication_ref ref FROM mdm_publications p WHERE '+kinds+' ORDER BY p.id DESC LIMIT 1');
      result = {protocol,mode:'baseline',cursor:stream+'.'+(last?.ref || '0'),employees:await employeeRows(db)};
    } else {
      if (typeof after !== 'string' || !cursorPattern.test(after) || !after.startsWith(stream+'.')) throw new Error('Invalid employee cursor');
      const ref = after.split('.')[1];
      const [[anchor]] = ref === '0' ? [[{id:'0'}]] : await db.execute('SELECT CAST(id AS CHAR) id FROM mdm_publications p WHERE '+kinds+' AND publication_ref=?',[ref]);
      if (!anchor) throw new Error('Employee cursor missing');
      const [items] = await db.execute(`SELECT p.publication_ref ref,
        JSON_EXTRACT(a.metadata_json,'$.employee_changes') AS employees FROM mdm_publications p
        LEFT JOIN mdm_version_log a ON a.entity_type='publication' AND a.entity_id=p.id AND a.operation IN ('publish','directory_change')
        WHERE ${kinds} AND p.id>CAST(? AS SIGNED) ORDER BY p.id LIMIT 21`,[anchor.id]);
      const events = [], page = items.slice(0,20);
      for (const item of page) {
        const employees = typeof item.employees === 'string' ? JSON.parse(item.employees) : item.employees;
        if (!Array.isArray(employees)) throw new Error('Employee change history incomplete');
        if (employees.length) events.push({ref:item.ref,employees});
      }
      result = {protocol,mode:'changes',after,cursor:page.length ? stream+'.'+page.at(-1).ref : after,events,hasMore:items.length>20};
    }
    await db.commit();
    return result;
  } catch (err) {
    await db.rollback();
    throw err;
  } finally { db.release(); }
}
module.exports = {headers, statusLabels, protocol, cursorPattern, captureEmployeeChanges, readEmployeeFeed};
