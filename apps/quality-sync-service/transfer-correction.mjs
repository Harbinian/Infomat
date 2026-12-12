import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { RequestError, validatePart, validateTarget } from './workflow.mjs';

export const transferKind = 'transfer-correction';
// Only a confirmed issuance ends a partly committed two-order correction.
// The operator must start a separate, fresh full-scope preview and confirm it.
export function canResumeInFullScope(previous,actor,target,queriedAt) {
  return previous.kind===transferKind && previous.status==='conflict' && previous.ownCardStatus==='issued' &&
    previous.ownCards?.length>0 && previous.operator===actor && previous.target===target &&
    Date.parse(queriedAt)>Date.parse(previous.updatedAt);
}

const destinations = ['kfu','qinzhe'];
const operationId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function validateId(id) {
  if (typeof id !== 'string' || !operationId.test(id)) throw new RequestError(400,'更正单或预览标识无效。');
}

function checkKind(op) {
  if (op.kind !== transferKind) throw new RequestError(409,'这张单据不属于转入质量编号更正。');
  return op;
}

// JSON is also the MySQL journal's storage format. Compare by stable row IDs
// and named evidence, independent of JSON object property order on reload.
function sameEvidence(before,after) {
  const key = row => JSON.stringify([row.part,row.template,row.instance,row.row,row.drawing,row.quality]);
  return isDeepStrictEqual(before.map(key).sort(),after.map(key).sort());
}

function readbackIssues(op,live) {
  const base = op.baseline;
  const issues = [...live.issues];
  if (live.part!==op.part || live.drawing!==base.drawing || !sameEvidence(base.evidence,live.evidence) ||
      !sameEvidence(base.targetEvidence,live.targetEvidence)) issues.push('零件、图号或已下发追溯页的占号记录已变化。');
  const current = new Map(live.rows.map(row=>[JSON.stringify([row.system,row.id]),row]));
  if (current.size!==base.rows.length || live.rows.length!==base.rows.length ||
      base.rows.some(row=>{
        const found = current.get(JSON.stringify([row.system,row.id]));
        return !found || found.sourceKey!==row.sourceKey || found.fingerprint!==row.fingerprint;
      })) return [...issues,'KFU 或勤哲中间表的行范围或归属已变化。'];
  for (const domain of op.domains) {
    const rows = base.rows.filter(row=>row.system===domain.name);
    const values = rows.map(row=>current.get(JSON.stringify([row.system,row.id])).before);
    const unchanged = rows.every((row,i)=>row.before===values[i]);
    const atTarget = values.every(value=>value===op.target);
    if (domain.confirmedAt ? !atTarget : !(unchanged || (domain.attempted && atTarget)))
      issues.push((domain.name==='kfu'?'KFU':'勤哲中间表')+' 的质量编号与本单预览或已确认的回读不符。');
  }
  return issues;
}

function view(op) {
  const {baseline,conflictToken,predecessorToken,...result} = op;
  return result;
}

function sourceState({ownCardStatus,ownCards,ownCardIssues,kfuCheck}) {
  return {ownCardStatus,ownCards,ownCardIssues,...(kfuCheck && {kfuCheck})};
}

function sourceError(error) {
  return error instanceof RequestError ? error : new RequestError(503,'无法确认转入记录或已下发追溯页，请核对数据库连接和权限后重试。');
}

export function createTransferService(journal,actor,{connect,writeEnabled},clock=Date.now) {
  if (typeof connect!=='function' || typeof writeEnabled!=='boolean') throw new Error('转入质量编号更正缺少连接配置。');
  const drafts = new Map();
  const now = () => new Date(clock()).toISOString();
  function forgetExpired() {
    for (const [id,entry] of drafts) if (entry.until<=clock()) drafts.delete(id);
  }
  async function withConnection(part,write,run) {
    let connection;
    try {
      try {connection=await connect(part,write);}
      catch (error) {throw sourceError(error);}
      return await run(connection);
    } finally {
      if (connection) {
        try {await connection.close();}
        catch {throw new RequestError(503,'转入更正连接关闭未确认。请查看本件记录后再办理。');}
      }
    }
  }
  async function inspect(connection,part,target,original) {
    let result;
    try {result=await connection.inspect(target,original);}
    catch (error) {throw sourceError(error);}
    if (!result || result.part!==part || !Array.isArray(result.rows) || !Array.isArray(result.evidence) ||
        !Array.isArray(result.targetEvidence) || !Array.isArray(result.issues) || !Array.isArray(result.permissionIssues))
      throw new RequestError(503,'未取得完整的转入记录与追溯页核对结果。');
    if (!Array.isArray(result.ownCards) || !Array.isArray(result.ownCardIssues) ||
        result.ownCardStatus!==(result.ownCards.length?'issued':result.ownCardIssues.length?'uncertain':'not_issued'))
      throw new RequestError(503,'未能确认本件流转卡下发状态，请重新查询。');
    if (result.ownCardStatus!=='not_issued') {
      const reasons=result.ownCardIssues.length ? result.ownCardIssues : ['本件已下发流转卡，不能只改两处订单。'];
      return {...result,writeAllowed:false,issues:[...new Set([...reasons,...result.issues])]};
    }
    return result;
  }
  function previewIssues(base,target) {
    const issues=[...base.issues];
    const keys = new Set(base.rows.map(row=>row.sourceKey));
    const ids = new Set(base.rows.map(row=>JSON.stringify([row.system,row.id])));
    if (!base.drawing || !destinations.every(name=>base.rows.some(row=>row.system===name)) || keys.size!==1 ||
        ids.size!==base.rows.length || base.rows.some(row=>!destinations.includes(row.system) || !row.id || !row.sourceKey ||
          !row.fingerprint || row.after!==target)) issues.push('两处生产记录未能唯一核实到同一零件。');
    if (!base.evidence.length && !issues.length) issues.push('未查到另一零件已下发的同图号、同质量编号追溯页。');
    if (base.targetEvidence.length && !issues.length) issues.push('指定的新质量编号也已被同图号的已下发追溯页使用。');
    if (base.rows.every(row=>row.before===target) && !issues.length) issues.push('两处记录已是目标值。');
    return issues;
  }
  async function previewTransfer(part,target) {
    validatePart(part);validateTarget(target);
    const base=await withConnection(part,false,connection=>inspect(connection,part,target));
    const issues=previewIssues(base,target);
    const pending=await journal.pending(part);
    const predecessor=pending.length===1 && pending[0].kind===transferKind && pending[0].operator===actor &&
      pending[0].part===part && !pending[0].supersededBy && pending[0].conflictToken ? pending[0] : undefined;
    if (pending.length && !predecessor) issues.push('本件有未办结的调整，请先从对应原单续办。');
    const createdAt=now(),id=randomUUID(),until=clock()+30*60*1000;
    const op={kind:transferKind,id,part,target,drawing:base.drawing,status:issues.length?'needs_review':'preview',
      baseline:base,...sourceState(base),rows:base.rows.map(({system,id,label,before,after})=>({system,id,label,before,after})),
      evidence:base.evidence,targetEvidence:base.targetEvidence,issues,writeAllowed:writeEnabled && base.writeAllowed===true,
      permissionIssues:base.permissionIssues,operator:actor,createdAt,updatedAt:createdAt,
      ...(predecessor && {supersedes:predecessor.id,predecessorToken:predecessor.conflictToken}),
      domains:destinations.map(name=>({name,status:'pending'}))};
    forgetExpired();
    if (drafts.size>=64) drafts.delete(drafts.keys().next().value);
    drafts.set(id,{op:structuredClone(op),until});
    return {...view(op),expiresAt:new Date(until).toISOString()};
  }

  function updateValues(op,live) {
    const values=new Map(live.rows.map(row=>[JSON.stringify([row.system,row.id]),row.before]));
    for (const row of op.rows) {
      const key=JSON.stringify([row.system,row.id]);
      if (values.has(key)) row.readback=values.get(key);
    }
  }
  async function run(op,session,connection,predecessor) {
    const original=op.baseline.rows.find(row=>row.system==='qinzhe').before;
    async function verify() {
      const live=await inspect(connection,op.part,op.target,original);
      updateValues(op,live);
      Object.assign(op,sourceState(live));
      op.permissionIssues=live.permissionIssues;
      op.writeAllowed=live.writeAllowed===true && writeEnabled;
      const issues=readbackIssues(op,live);
      if (issues.length) {
        const error=new RequestError(409,issues.join(' '));
        if (live.kfuCheck?.status==='multiple') error.kfuCheck=live.kfuCheck;
        error.observed={drawing:live.drawing,rows:live.rows.map(({system,id,before})=>({system,id,value:before})),
          evidence:live.evidence,targetEvidence:live.targetEvidence,issues,observedAt:now()};
        throw error;
      }
      return live;
    }
    const fail=async(error,domain)=>{
      const reason=sourceError(error);
      if (reason.kfuCheck) {op.kfuCheck=reason.kfuCheck;op.writeAllowed=false;}
      if (predecessor) throw reason;
      const attempted=op.domains.some(item=>item.attempted);
      const issued=reason.observed && op.ownCardStatus==='issued';
      if (issued || (reason.status===409 && !attempted && !op.supersedes)) op.status='conflict';
      else op.status=op.domains.some(item=>item.confirmedAt)?'partial':'failed';
      if (reason.observed) {
        op.observedConflict=reason.observed;
      }
      if (reason.observed && op.ownCardStatus==='not_issued' && (attempted || op.supersedes)) op.conflictToken=randomUUID();
      else delete op.conflictToken;
      if (domain && domain.status==='running') domain.status=issued?'conflict':'failed';
      op.message=reason.message;
      if (issued && (attempted || op.supersedes))
        op.message+=' 请核对两处回读结果，由原办理人按原目标重新预览并确认三库调整。';
      await session.save(op,{action:'transfer_interrupted',system:domain?.name,reason:op.message});
      return view(op);
    };
    let live;
    try {
      live=await verify();
      if (!op.writeAllowed && live.rows.some(row=>row.before!==op.target))
        throw new RequestError(403,'两处转入记录的写入权限未通过。'+op.permissionIssues.join(' '));
    } catch(error) {
      if (!op.domains.some(item=>item.attempted) && error?.status===403) throw error;
      return fail(error);
    }
    op.status='running';delete op.message;delete op.conflictToken;
    if (predecessor) {
      predecessor.supersededBy=op.id;
      predecessor.status='conflict';
      predecessor.message='原单已由重新确认的两处更正接替。';
      await session.replace(predecessor,op);
      predecessor=undefined;
    }
    for (const domain of op.domains) {
      if (domain.confirmedAt) continue;
      if (live.rows.some(row=>row.system===domain.name && row.before!==op.target)) {
        domain.attempted=true;domain.status='running';
        await session.save(op,{action:'transfer_write_intent',system:domain.name});
        try {
          await connection.apply(domain.name,op.target,op.baseline);
          live=await verify();
          if (live.rows.some(row=>row.system===domain.name && row.before!==op.target))
            throw new RequestError(409,'提交后复读的质量编号与指定值不一致。');
        } catch(error) {
          // A card can appear between the initial read and the locked SQL check.
          // Re-read after rollback before recording a permanent handoff.
          if (error.status===409 && !error.observed) {
            try {await verify();}
            catch (freshError) {return fail(freshError,domain);}
          }
          return fail(error,domain);
        }
      }
      domain.confirmedAt=now();domain.status='complete';
      await session.save(op,{action:'transfer_readback',system:domain.name});
    }
    try {await verify();} catch(error) {return fail(error);}
    op.status='complete';op.verifiedAt=now();
    await session.save(op,{action:'transfer_complete'});
    return view(op);
  }

  return {
    previewTransfer,
    async transferHistory(part) {
      validatePart(part);
      return (await journal.list(part)).filter(op=>op.kind===transferKind);
    },
    async transferDetail(part,id) {
      validatePart(part);validateId(id);
      return view(checkKind(await journal.detail(part,id)));
    },
    async executeTransfer(part,id,target,confirmed) {
      validatePart(part);validateId(id);validateTarget(target);
      if (!writeEnabled) throw new RequestError(403,'本工作台当前仅开放转入更正预览。');
      if (confirmed!==true) throw new RequestError(400,'请核对本件及目标质量编号后确认两处更正。');
      return journal.withPart(part,async session=>{
        let op;
        try {op=checkKind(await session.get(id));}
        catch(error) {if (!(error instanceof RequestError) || error.status!==404) throw error;}
        const fromDraft=!op;
        if (fromDraft) {
          forgetExpired();
          const entry=drafts.get(id);
          if (!entry || entry.op.part!==part || entry.op.target!==target) throw new RequestError(409,'转入更正预览已失效或与本次确认不符，请重新预览。');
          op=structuredClone(entry.op);
          if (op.status!=='preview') throw new RequestError(409,'本件还未通过预览核对，请查看冲突证据与两处记录。');
          if (!op.writeAllowed) throw new RequestError(403,'预览时未取得两处字段的写入权限，权限调整后请重新预览。');
        }
        if (op.operator!==actor || op.part!==part || op.target!==target) throw new RequestError(409,'更正单的账号、零件或目标与本次确认不符。');
        if (op.supersededBy) throw new RequestError(409,'原单已由新更正单接替，请查看后续单据。');
        if (op.status==='complete') return view(op);
        if (op.status==='conflict') throw new RequestError(409,op.ownCardStatus==='issued' ? op.message : '本单原值或冲突证据已变化，请重新预览。');
        const pending=(await session.pending()).filter(other=>other.id!==id);
        let predecessor;
        if (fromDraft && op.supersedes) {
          predecessor=pending.find(other=>other.id===op.supersedes && other.kind===transferKind && other.operator===actor &&
            other.part===part && !other.supersededBy && other.conflictToken && other.conflictToken===op.predecessorToken);
          if (!predecessor || pending.length!==1) throw new RequestError(409,'待接替的更正单状态已变化，请重新预览。');
        } else if (pending.length) throw new RequestError(409,'本件有未办结的调整，请先从对应原单续办。');
        return withConnection(part,op.domains.some(domain=>!domain.confirmedAt),connection=>run(op,session,connection,predecessor));
      });
    },
  };
}
