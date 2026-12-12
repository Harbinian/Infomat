const { editionPool, problem, transaction, serialize, publish, json } = require('./enterpriseEditions');
const { headers, statusLabels, protocol, cursorPattern } = require('./directoryEmployeeFeed');
const statuses = new Set(Object.values(statusLabels));
const invalid = () => problem(502,'EMPLOYEE_FEED_INVALID','员工变更记录不完整，同步位置已保留');
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function storeEmployees(db, employees, baseline) {
  if (!Array.isArray(employees)) throw invalid();
  const seen = new Set();
  for (const {id,values} of employees) {
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(id) || seen.has(id) ||
        !Array.isArray(values) || values.length !== 4 || values.some(v => typeof v !== 'string') ||
        !values[0].trim() || !values[1].trim() || !statuses.has(values[3])) throw invalid();
    seen.add(id);
    await db.execute('INSERT INTO enterprise_employee_current (person_id,values_json) VALUES (?,?)' +
      (baseline ? '' : ' ON DUPLICATE KEY UPDATE values_json=?'), baseline
      ? [id,JSON.stringify(values)] : [id,JSON.stringify(values),JSON.stringify(values)]);
  }
}

async function syncEmployeePage(pool, read) {
  return transaction(pool, async db => {
    await serialize(db,'employees');
    const [[state]] = await db.execute('SELECT source_cursor FROM enterprise_employee_sync WHERE singleton=1');
    const after = state?.source_cursor;
    const page = await read(after);
    if (page?.protocol !== protocol || typeof page.cursor !== 'string' || !cursorPattern.test(page.cursor)) throw invalid();
    if (!state) {
      if (page.mode !== 'baseline') throw invalid();
      await storeEmployees(db,page.employees,true);
      await db.execute('INSERT INTO enterprise_employee_sync (singleton,source_cursor) VALUES (1,?)',[page.cursor]);
      return {hasMore:false};
    }
    if (page.mode !== 'changes' || page.after !== after || page.cursor.split('.')[0] !== after.split('.')[0] ||
        !Array.isArray(page.events) || typeof page.hasMore !== 'boolean' ||
        (page.cursor === after && (page.hasMore || page.events.length))) throw invalid();
    for (const event of page.events) {
      if (!refPattern.test(event?.ref) || !event.employees?.length) throw invalid();
      await storeEmployees(db,event.employees,false);
      const rows = event.employees.map(employee => employee.values);
      await publish(db,{category:'employees',objectKey:'change:'+event.ref,version:1,title:'员工变更记录',
        content:{headers,rows},sourceRef:'3130/'+event.ref});
    }
    await db.execute('UPDATE enterprise_employee_sync SET source_cursor=?, synced_at=CURRENT_TIMESTAMP(6) WHERE singleton=1',[page.cursor]);
    return {hasMore:page.hasMore};
  });
}

async function currentEmployees(db,grants) {
  if (!grants.includes('employees')) throw problem(403,'EDITION_DENIED','尚未获得员工名录领取权');
  // Hold the checkpoint while reading rows, including under READ COMMITTED.
  const [[state]] = await db.execute('SELECT synced_at AS syncedAt FROM enterprise_employee_sync WHERE singleton=1 FOR SHARE');
  if (!state) throw problem(503,'EMPLOYEE_BASELINE_PENDING','当前员工名录尚未完成首次同步，请稍后再试');
  const [records] = await db.execute('SELECT values_json FROM enterprise_employee_current');
  const rows = records.map(row => json(row.values_json)).sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return {title:'当前完整员工名录',headers,rows,syncedAt:state.syncedAt};
}

function startEmployeeEditionSync({env=process.env, pool, fetchImpl=globalThis.fetch, onError} = {}) {
  const address = env.MDM_EMPLOYEE_DIRECTORY_URL, token = env.MDM_EMPLOYEE_DIRECTORY_TOKEN;
  if (!address && !token) return {enabled:false, stop:async () => {}, runOnce:async () => ({enabled:false})};
  const invalid = () => problem(503,'EMPLOYEE_SOURCE_CONFIG','3130 目录读取连接配置不完整');
  let url;
  try {url = new URL(address);} catch {throw invalid();}
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['/api/integration/v1/directory','/api/integration/v1/directory/employees'].includes(url.pathname) ||
      !(url.protocol === 'https:' || (loopback && url.protocol === 'http:')) || !/^[A-Za-z0-9_-]{43,128}$/.test(token || '')) throw invalid();
  const interval = Number(env.MDM_EMPLOYEE_SYNC_INTERVAL_MS || 30000);
  if (!Number.isSafeInteger(interval) || interval < 1000 || interval > 2147483647) throw invalid();
  let pending, stopped = false;
  url.pathname = '/api/integration/v1/directory/employees';
  const read = async after => {
    const request = new URL(url);
    if (after !== undefined) request.searchParams.set('after',after);
    const response = await fetchImpl(request, {headers:{Authorization:'Bearer ' + token}, redirect:'error', signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw problem(502,'EMPLOYEE_SOURCE_UNAVAILABLE','3130 目录暂不可读');
    return response.json();
  };
  function runOnce() {
    if (stopped) return Promise.resolve({stopped:true});
    if (!pending) pending = (async () => {
      let page;
      do { page = await syncEmployeePage(pool || editionPool(),read); } while (page.hasMore && !stopped);
      return page;
    })().finally(() => {pending = null;});
    return pending;
  }
  const tick = () => runOnce().catch(() => {
    if (onError) onError('EMPLOYEE_SYNC_FAILED');
    else console.warn('[enterprise-editions] EMPLOYEE_SYNC_FAILED');
  });
  const timer = setInterval(tick, interval);
  timer.unref();
  tick();
  return {enabled:true, runOnce, async stop() {stopped = true; clearInterval(timer); await pending?.catch(() => {});}};
}
module.exports = {currentEmployees, syncEmployeePage, startEmployeeEditionSync};
