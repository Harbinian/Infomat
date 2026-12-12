import {createHash} from 'node:crypto';
import {ReviewError} from './domain.mjs';
import {archiveVersions} from './public/archive-versions.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const invalid = message => { throw new ReviewError(message,'ARCHIVE_INPUT'); };
const conflict = message => { throw new ReviewError(message,'ARCHIVE_CONFLICT',409); };
const database = 'infomat_approved_reviews_rehearsal';

function field(input, label, max) {
  if (typeof input !== 'string' || !input.trim() || !input.isWellFormed() ||
      input.includes('\0') || [...input].length > max ||
      /【(?:批次名称|流程名称|文件名或批次版本|文件或位置)】/.test(input)) invalid('请填写实际的'+label+'。');
  return input.trim();
}

export async function prepareArchive(state, store, actorId, input) {
  if (input.unanimous !== true) invalid('请核对全体表决人已对所选版本明确赞成。');
  const batchId = field(input.batchName,'固化批次名称',190);
  const opinions = field(input.opinions,'全部意见正文或归档位置',12000);
  const ballots = field(input.ballots,'本轮逐人表决记录或归档位置',12000);
  if (!Array.isArray(input.materials) || !input.materials.length) invalid('请明确选择会上通过的流程版本。');
  const choices = new Map(archiveVersions(state).map(v => [v.id,v]));
  const bases = new Set(), selected = [];
  for (const choice of input.materials) {
    const version = choices.get(choice?.id);
    if (!version || version.sha256!==choice.sha256) conflict('所选版本已变化，请重新核对本轮材料。');
    if (bases.has(version.base)) invalid('同一流程在本批只能选择一个通过版本。');
    bases.add(version.base);
    const original = Buffer.from((await store.material(version.id)).rawText,'utf8');
    if (hash(original)!==version.sha256) conflict('材料原文与表决版本的摘要不一致。');
    selected.push({...version,original});
  }
  selected.sort((a,b)=>a.id.localeCompare(b.id,'en'));
  const versions = selected.map(({original,position,...v})=>v);
  const confirmation = JSON.stringify({format:'pmo-archive-v1',actorId,unanimous:true,opinions,ballots,versions});
  if (Buffer.byteLength(confirmation)>65535) invalid('依据超出成果库容量，请填写可定位的归档位置。');
  const source = state.reviewRound.sourceRoot;
  return {batchId,selected,confirmation,source,fingerprint:hash(JSON.stringify([batchId,source,confirmation]))};
}

// Only the loopback rehearsal can acquire a writer. The running archive database has a different name.
export async function openRehearsalArchive(host,port,env=process.env) {
  if (!env.REVIEW_PMO_ARCHIVE_MODE) return null;
  const dbPort = Number(env.REVIEW_ARCHIVE_TEST_PORT);
  if (env.REVIEW_PMO_ARCHIVE_MODE!=='rehearsal' || host!=='127.0.0.1' || port===3090 ||
      !Number.isInteger(dbPort) || dbPort<1 || dbPort>65535 || !env.REVIEW_ARCHIVE_TEST_USER || !env.REVIEW_ARCHIVE_TEST_PASSWORD)
    throw new Error('固化演练须使用独立的回环候选服务和演练成果库。');
  const {createPool} = await import('mysql2/promise');
  const pool = createPool({host:'127.0.0.1',port:dbPort,database,user:env.REVIEW_ARCHIVE_TEST_USER,
    password:env.REVIEW_ARCHIVE_TEST_PASSWORD,charset:'utf8mb4',connectionLimit:3,connectTimeout:3000});
  try {
    await pool.query('SELECT batch_id FROM approved_batches LIMIT 0');
    await pool.query('SELECT original_bytes FROM approved_materials LIMIT 0');
  } catch {
    await pool.end();
    throw new Error('隔离成果库未准备，请先核对演练库连接和表结构。');
  }
  async function lookup(connection,id) {
    const [records] = await connection.execute('SELECT batch_id,source_root,confirmation,batch_sha256,material_count FROM approved_batches WHERE batch_id=?',[id]);
    if (!records.length) return null;
    const record = records[0];
    const evidence = JSON.parse(record.confirmation);
    const [materials] = await connection.execute('SELECT relative_path,sha256,LOWER(SHA2(original_bytes,256)) AS stored_hash FROM approved_materials WHERE batch_id=? ORDER BY ordinal',[id]);
    if (record.batch_sha256!==hash(JSON.stringify([record.batch_id,record.source_root,record.confirmation])) ||
        materials.length!==record.material_count || materials.length!==evidence.versions.length ||
        materials.some((m,i)=>m.sha256!==m.stored_hash || m.sha256!==evidence.versions[i].sha256 || m.relative_path!==evidence.versions[i].relativePath))
      throw new Error('隔离成果库回读校验失败');
    return {batchId:id,fingerprint:record.batch_sha256,...evidence};
  }
  return {
    close:()=>pool.end(), lookup:id=>lookup(pool,field(id,'固化批次名称',190)),
    async save(batch) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        try {
          await conn.execute("INSERT INTO approved_batches(batch_id,source_root,outcome,confirmation,batch_sha256,material_count) VALUES(?,?,'unanimous',?,?,?)",
            [batch.batchId,batch.source,batch.confirmation,batch.fingerprint,batch.selected.length]);
          for (const [i,v] of batch.selected.entries()) await conn.execute(
            'INSERT INTO approved_materials(batch_id,ordinal,relative_path,sha256,original_bytes) VALUES(?,?,?,?,?)',
            [batch.batchId,i+1,v.relativePath,v.sha256,v.original]);
        } catch (error) {
          await conn.rollback();
          if (error.code!=='ER_DUP_ENTRY') throw error;
          const existing=await lookup(conn,batch.batchId);
          if (existing?.fingerprint!==batch.fingerprint) conflict('同名固化批次已有不同记录，请核对原批次。');
          return {...existing,status:'already-recorded'};
        }
        const receipt=await lookup(conn,batch.batchId);
        if (receipt?.fingerprint!==batch.fingerprint) throw new Error('隔离固化记录不一致');
        await conn.commit();
        return {...receipt,status:'recorded'};
      } catch(error) {
        await conn.rollback(); throw error;
      } finally {conn.release();}
    }
  };
}
