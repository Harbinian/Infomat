const { createHash, randomUUID } = require('node:crypto');
const { createRegisteredPool } = require('./mysqlPoolRegistry');
let pool;
function editionPool() {
  if (!pool) pool = createRegisteredPool(process.env, 'enterprise-editions');
  return pool;
}
function problem(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function json(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}
async function transaction(pool, work) {
  const db = await pool.getConnection();
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await db.beginTransaction();
    const result = await work(db);
    await db.commit();
    return result;
  } catch (err) {
    await db.rollback().catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}
async function serialize(db, name) {
  // The unique insert locks this one stream until commit, including during its first publication.
  await db.execute('INSERT INTO enterprise_edition_locks (lock_name) VALUES (?) ON DUPLICATE KEY UPDATE lock_name=lock_name', [name]);
}
async function publish(db, { category, objectKey, version, title, content, sourceRef, actor, reason }) {
  const id = randomUUID();
  await db.execute(`INSERT INTO enterprise_editions
    (id, category_key, object_key, version_no, title, row_count, content_hash, content_json, source_ref, actor_account_id, actor_person_id, change_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [id, category, objectKey, version, title, content.rows.length, digest(content),
    JSON.stringify(content), sourceRef, actor?.accountId ?? null, actor?.personId ?? null, reason ?? null]);
  return id;
}
const metadata = 'id,category_key AS category,object_key AS objectKey,title,version_no AS version,published_at AS publishedAt,row_count AS rowCount';
async function listEditions(db, grants, category) {
  if (category && !grants.includes(category)) throw problem(403,'EDITION_DENIED','尚未获得此类别的领取授权');
  const allowed = category ? [category] : grants;
  if (!allowed.length) return { rows: [] };
  const [rows] = await db.execute(`SELECT ${metadata} FROM enterprise_editions WHERE category_key IN (${allowed.map(() => '?').join(',')})
    ORDER BY published_at DESC, id DESC`, allowed);
  return {rows};
}
async function readEdition(db, grants, id) {
  const missing = () => problem(404,'EDITION_NOT_FOUND','版本不存在或当前账号无权领取');
  if (!grants.length) throw missing();
  const [rows] = await db.execute(`SELECT ${metadata},content_json FROM enterprise_editions
    WHERE id=? AND category_key IN (${grants.map(() => '?').join(',')})`, [id,...grants]);
  if (!rows.length) throw missing();
  const {content_json, ...meta} = rows[0];
  const content = json(content_json);
  let previousEditionId = null;
  if (meta.version > 1) {
    const [[prior]] = await db.execute('SELECT id FROM enterprise_editions WHERE category_key=? AND object_key=? AND version_no=?',
      [meta.category,meta.objectKey,meta.version-1]);
    previousEditionId = prior?.id ?? null;
  }
  return {...meta, previousEditionId, headers: content.headers, rows: content.rows};
}
module.exports = { editionPool, problem, digest, json, transaction, serialize, publish, listEditions, readEdition };
