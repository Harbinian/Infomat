import {createHash} from 'node:crypto';
import {journalEvent,RequestError,validatePart} from './workflow.mjs';
import {canResumeInFullScope,transferKind} from './transfer-correction.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const lockFor = (scope,part) => hash('quality-sync-operation\0'+scope+'\0'+part);
export const operationTables = [
  `CREATE TABLE IF NOT EXISTS qp_operations (
    scope_key CHAR(64) CHARACTER SET ascii NOT NULL,id CHAR(36) CHARACTER SET ascii NOT NULL,
    owner_key CHAR(64) CHARACTER SET ascii NOT NULL,part VARCHAR(128) CHARACTER SET ascii NOT NULL,
    state VARCHAR(32) CHARACTER SET ascii NOT NULL,updated_at DATETIME(3) NOT NULL,body JSON NOT NULL,
    PRIMARY KEY(scope_key,id),KEY qp_op_part(scope_key,part,state),KEY qp_op_owner(scope_key,owner_key,part,updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS qp_operation_events (
    sequence_no BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,scope_key CHAR(64) CHARACTER SET ascii NOT NULL,
    operation_id CHAR(36) CHARACTER SET ascii NOT NULL,body JSON NOT NULL,
    KEY qp_op_event(scope_key,operation_id,sequence_no)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS qp_operation_images (
    scope_key CHAR(64) CHARACTER SET ascii NOT NULL,operation_id CHAR(36) CHARACTER SET ascii NOT NULL,
    sha256 CHAR(64) CHARACTER SET ascii NOT NULL,png MEDIUMBLOB NOT NULL,
    PRIMARY KEY(scope_key,operation_id,sha256)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
];

export function recoverInterrupted(op) {
  if (op.status === 'running') {
    op.status = op.domains.some(d=>d.confirmedAt) ? 'partial' : 'failed';
    op.message = op.kind === 'transfer-correction'
      ? '上次更正中断，请在原单核对两处现值后续办。'
      : '上次执行中断。请从本单重试，工作台会先核对三库现值。';
  }
  return op;
}

export function mysqlOperations(pool,dataset,actor) {
  if (typeof dataset!=='string' || !dataset || typeof actor!=='string' || !actor) throw new Error('缺少调整台账作用域。');
  const scope = hash(dataset), owner = hash(actor);
  const where = 'scope_key=? AND owner_key=? AND part=? AND id=?';
  async function read(part,id,db=pool) {
    const [[row]] = await db.execute('SELECT body FROM qp_operations WHERE '+where,[scope,owner,part,id]);
    if (!row) throw new RequestError(404,'未找到本件的调整单。');
    return row.body;
  }
  async function displayed(part,op,db=pool) {
    if (op.status === 'running') {
      const [[row]] = await db.execute('SELECT IS_USED_LOCK(?) AS holder',[lockFor(scope,part)]);
      if (row.holder===null) recoverInterrupted(op);
    }
    return op;
  }
  async function pending(part,db) {
    const [rows] = await db.execute("SELECT body FROM qp_operations WHERE scope_key=? AND part=? AND state IN ('running','partial','failed','certificate_pending','conflict','preview')",[scope,part]);
    return rows.map(r=>r.body).filter(op=>!op.supersededBy && (op.supersedes || op.readbackOnly || op.sqlVerifiedAt || op.domains.some(d=>d.attempted)));
  }
  // Older saved links contain the operation and hash only. Bind the image to
  // its owning operation and dataset in the same query for both URL formats.
  async function readImage(id,sha,part) {
    const [[row]] = await pool.execute(`SELECT img.png FROM qp_operations op
      JOIN qp_operation_images img ON img.scope_key=op.scope_key AND img.operation_id=op.id
      WHERE op.scope_key=? AND op.owner_key=? AND op.id=? AND img.sha256=? AND (? IS NULL OR op.part=?)`,
      [scope,owner,id,sha,part,part]);
    if (!row) throw new RequestError(404,'本单没有此项留存图片。');
    return row.png;
  }
  return {
    pending:part=>pending(part,pool),
    async list(part) {
      const [rows] = await pool.execute('SELECT body FROM qp_operations WHERE scope_key=? AND owner_key=? AND part=? ORDER BY updated_at DESC,id DESC',[scope,owner,part]);
      return Promise.all(rows.map(async ({body})=>{
        const {id,target,status,createdAt,updatedAt,supersededBy,kind} = await displayed(part,body);
        return {id,part,target,status,createdAt,updatedAt,...(kind && {kind}),...(supersededBy && {supersededBy})};
      }));
    },
    async detail(part,id) {
      const db=await pool.getConnection();
      try {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await db.beginTransaction();
        const op = await displayed(part,await read(part,id,db),db);
        const [events] = await db.execute('SELECT body FROM qp_operation_events WHERE scope_key=? AND operation_id=? ORDER BY sequence_no',[scope,id]);
        await db.commit();
        return {...op,events:events.map(e=>e.body)};
      } catch(error) { await db.rollback().catch(()=>{});throw error; }
      finally {db.release();}
    },
    image(part,id,sha) {
      validatePart(part);
      return readImage(id,sha,part);
    },
    savedImage: (id,sha) => readImage(id,sha,null),
    async withPart(part,action) {
      const key = lockFor(scope,part);
      const db = await pool.getConnection();
      let locked = false;
      try {
        const [[row]] = await db.execute('SELECT GET_LOCK(?,0) AS held',[key]);
        if (Number(row.held)!==1) throw new RequestError(409,'这个零件正在办理，请稍后查看原单。');
        locked = true;
        async function persist(op,audit,images=[]) {
          if (op.part!==part || op.operator!==actor) throw new RequestError(403,'调整单不属于本件和当前办理人。');
          const event = journalEvent(op,actor,audit);
          const [[existing]] = await db.execute('SELECT owner_key,part FROM qp_operations WHERE scope_key=? AND id=? FOR UPDATE',[scope,op.id]);
          if (existing && (existing.owner_key!==owner || existing.part!==part)) throw new RequestError(403,'调整单归属不符。');
          const body = JSON.stringify(op);
          if (existing) await db.execute('UPDATE qp_operations SET state=?,updated_at=?,body=? WHERE '+where,
            [op.status,new Date(op.updatedAt),body,scope,owner,part,op.id]);
          else await db.execute('INSERT INTO qp_operations(scope_key,id,owner_key,part,state,updated_at,body) VALUES(?,?,?,?,?,?,?)',
            [scope,op.id,owner,part,op.status,new Date(op.updatedAt),body]);
          for (const image of images) {
            await db.execute('INSERT INTO qp_operation_images(scope_key,operation_id,sha256,png) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE sha256=qp_operation_images.sha256',
              [scope,op.id,hash(image),image]);
          }
          await db.execute('INSERT INTO qp_operation_events(scope_key,operation_id,body) VALUES(?,?,?)',[scope,op.id,JSON.stringify(event)]);
        }
        async function commit(run) {
          await db.beginTransaction();
          try {
            const [[lock]] = await db.execute('SELECT IS_USED_LOCK(?)=CONNECTION_ID() AS held',[key]);
            if (Number(lock.held)!==1) throw new RequestError(409,'本件办理锁已失效，请从原单重试。');
            await run();
            await db.commit();
          } catch (error) {await db.rollback().catch(()=>{});throw error;}
        }
        return await action({
          get:id=>read(part,id,db),
          async save(op,audit={},images=[]) {await commit(()=>persist(op,audit,images));return op;},
          async replace(previous,next) {
            const fullScope=next.kind===undefined && next.status==='preview' &&
              canResumeInFullScope(previous,actor,next.target,next.queriedAt);
            if (previous.kind!==transferKind || (!fullScope && next.kind!==transferKind) || previous.id===next.id ||
                next.supersedes!==previous.id || previous.supersededBy!==next.id) throw new RequestError(409,'更正单的接替关系不一致。');
            await commit(async()=>{
              await persist(previous,{action:'transfer_superseded',successor:next.id});
              await persist(next,{action:fullScope?'issued_transfer_handoff':'transfer_successor',previous:previous.id});
            });
          },
          pending:()=>pending(part,db),
        });
      } finally {
        if (locked) {
          try {
            const [[row]] = await db.execute('SELECT RELEASE_LOCK(?) AS released',[key]);
            if (Number(row.released)!==1) db.destroy();
          } catch {db.destroy();}
        }
        db.release();
      }
    },
  };
}
