import { randomUUID } from 'node:crypto';
import { createJournalWorkflow, RequestError, sourceOfPreview, systems, validatePart, validateTarget, writesConfirmed } from './workflow.mjs';
import { recoverInterrupted } from './operation-journal.mjs';
import { canResumeInFullScope, createTransferService, transferKind } from './transfer-correction.mjs';

export function createPlatform(store, actor, {clock = Date.now, operations, transfer} = {}) {
  const drafts = new Map();
  const lifetime = 30 * 60 * 1000;
  function expire() {
    for (const [id, draft] of drafts) {
      if (draft.validUntil <= clock()) drafts.delete(id);
    }
  }
  function findDraft(part,id) {
    expire();
    const draft = drafts.get(id);
    if (!draft || draft.preview.part !== part) throw new RequestError(409,'本次预览已失效，请重新生成预览。');
    return draft;
  }
  const platform = {
    health: () => store.health(),
    catalog: () => store.catalog(),
    history: part => store.listPreviews(part, actor),
    async detail(part, id) {
      const record = await store.getPreview(part, id, actor);
      if (!record) throw new RequestError(404, '未找到本件的预览记录。');
      return record;
    },
    remember(preview) {
      expire();
      if (drafts.size >= 64) drafts.delete(drafts.keys().next().value);
      const id = randomUUID();
      const source = operations && sourceOfPreview(preview);
      drafts.set(id, {preview:structuredClone(preview), source:source && structuredClone(source), validUntil:clock() + lifetime});
      return id;
    },
    async save(part, id) {
      return store.savePreview(findDraft(part,id).preview, actor);
    },
  };
  if (transfer) {
    if (!transfer.dataset || (operations && operations.dataset !== transfer.dataset))
      throw new Error('转入更正与常规改号必须共用同一来源和零件锁。');
    Object.assign(platform,createTransferService(store.operationJournal(transfer.dataset,actor),actor,transfer,clock));
  }
  if (!operations) return platform;
  const selectedPart = operations.scope === 'selected-part';
  if (operations.scope !== undefined && (!selectedPart || operations.part !== undefined))
    throw new Error('调整台账的零件范围配置不一致。');
  if (!selectedPart) validatePart(operations.part);
  if (typeof operations.connectWrite!=='function' || typeof operations.connectRead!=='function' || !operations.dataset)
    throw new Error('正式改号需要指定生产来源、读写连接及办理范围。');
  const journal = store.operationJournal(operations.dataset,actor);
  function ordinary(op) {
    if (op?.kind===transferKind) throw new RequestError(409,'请从转入质量编号更正入口打开此单。');
    return op;
  }
  function authorize(part,id) {
    if (!selectedPart && part !== operations.part) throw new RequestError(403,'此零件未开放正式改号。');
    validatePart(part);
    if (id!==undefined && (typeof id!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)))
      throw new RequestError(400,'调整单标识无效。');
  }
  function engine(session,adapters,writeEnabled) {
    return createJournalWorkflow({journal:session,adapters,operator:actor,writeEnabled,certificateReader:operations.certificateReader});
  }
  async function withConnection(open,part,action,onOpenFailure) {
    let connection;
    try {
      try {connection = await open(part);}
      catch (error) {
        const problem = error instanceof RequestError ? error : new RequestError(503,'无法建立本件的三库连接，请从原单重试。');
        if (onOpenFailure) await onOpenFailure(problem);
        throw problem;
      }
      return await action(connection.adapters);
    } finally {
      if (connection) {
        try {await connection.close();}
        catch {throw new RequestError(503,'连接未正常关闭，请查看原单记录后再办理。');}
      }
    }
  }
  async function manual(method,part,id,data,reader) {
    authorize(part,id);
    const readExport = reader ?? operations.readExport;
    if (typeof readExport!=='function') throw new RequestError(503,'尚未配置本机导出文件核验。');
    return journal.withPart(part,async session=>{
      const op = ordinary(await session.get(id));
      if (op.supersededBy) throw new RequestError(409,'本单已由重新确认的预览接替。');
      return withConnection(operations.connectRead,part,adapters=>engine(session,adapters,false)[method](id,data,readExport));
    });
  }
  function canReplace(previous,target,queriedAt) {
    if (previous.kind===transferKind) return canResumeInFullScope(previous,actor,target,queriedAt);
    return previous.operator===actor && previous.target===target && previous.status!=='certificate_pending' &&
      previous.domains.some(d=>d.status==='conflict') && Date.parse(queriedAt)>Date.parse(previous.updatedAt);
  }
  return Object.assign(platform,{
    async operations(part) {authorize(part);return (await journal.list(part)).filter(op=>op.kind!==transferKind);},
    async operation(part,id) {authorize(part,id);return ordinary(await journal.detail(part,id));},
    image(part,id,sha) {authorize(part,id);return journal.image(part,id,sha);},
    savedImage(id,sha) {
      if (!selectedPart) return platform.image(operations.part,id,sha);
      return journal.savedImage(id,sha);
    },
    checkExport:(part,id,data,reader)=>manual('checkExport',part,id,data,reader),
    recordExport:(part,id,data,reader)=>manual('recordExport',part,id,data,reader),
    manualComplete:(part,id,data,reader)=>manual('manualComplete',part,id,data,reader),
    async recovery(part,target,queriedAt) {
      authorize(part);
      const pending=await journal.pending(part);
      return pending.length>0 && pending.every(op=>canReplace(op,target,queriedAt));
    },
    async recheck(part,id) {
      authorize(part,id);
      return journal.withPart(part,async session=>{
        const op = ordinary(await session.get(id));
        if (op.supersededBy || !writesConfirmed(op)) throw new RequestError(409,'本单尚未确认三域提交，不能直接办理最终回读。');
        if (op.status==='complete') return op;
        return withConnection(operations.connectRead,part,adapters=>engine(session,adapters,false).execute(id));
      });
    },
    async execute(part,id,target,confirmed) {
      authorize(part,id);
      validateTarget(target);
      if (confirmed!==true) throw new RequestError(400,'请核对本件及目标质量编号后确认正式执行。');
      return journal.withPart(part,async session=>{
        let op;
        try {op = ordinary(await session.get(id));}
        catch (error) {if (!(error instanceof RequestError) || error.status!==404) throw error;}
        let draft;
        if (!op) {
          draft = findDraft(part,id);
          if (draft.preview.target!==target) throw new RequestError(409,'输入的新号与本次预览不符，请重新预览。');
          if (!draft.source || draft.source.part!==part || draft.preview.status!=='preview' ||
              draft.source.domains.some(d=>d.issues.length || !d.rows.length || d.rows.some(r=>!r.fingerprint)))
            throw new RequestError(409,'本次预览存在未核实的记录，无法开始改号。');
        } else {
          if (op.part!==part || op.target!==target) throw new RequestError(409,'调整单的零件或目标质量编号与本次确认不符。');
          if (op.supersededBy) throw new RequestError(409,'本单已由新预览接替，请查看后续调整单。');
          if (op.status==='complete') return op;
        }
        // A crashed worker leaves its durable intent in MySQL. The same draft ID
        // resumes it. A new draft may replace an explicitly conflicted operation
        // only after a fresh inspection for the same target and operator.
        const pending = (await session.pending()).filter(other=>other.id!==id);
        const queriedAt = draft?.preview.queriedAt ?? op?.queriedAt;
        const transferOrder=pending.find(other=>other.kind===transferKind);
        if (transferOrder && (pending.length!==1 || !canReplace(transferOrder,target,queriedAt)))
          throw new RequestError(409,'本件有未办结的转入改号，请从原单核对进度。已核实下发流转卡后，由原办理人按原目标重新预览三库调整。');
        if (pending.some(other=>!canReplace(other,target,queriedAt))) {
          throw new RequestError(409,'本件有尚未办结的改号，请在调整记录中继续原单。');
        }
        if (!op) {
          const readbackOnly = !draft.preview.domains.some(d=>d.rows.some(r=>r.action==='change'));
          if (readbackOnly && !pending.length) throw new RequestError(409,'各字段已是目标质量编号，无需执行改号。');
          const prepare = engine(session,systems.map(name=>({name})),false);
          op = await prepare.fromSnapshot(structuredClone(draft.source),target,id,queriedAt,{readbackOnly});
          if (op.status!=='preview') return op;
        }
        for (const other of pending) {
          if (other.kind===transferKind) {
            other.supersededBy=id;
            other.message='本件已下发流转卡，已由重新确认的三库调整单接替。';
            op.supersedes=other.id;
            await session.replace(other,op);
            continue;
          }
          other.supersededBy=id;other.status='conflict';other.message='本单的冲突由新预览接替。';
          await session.save(other,{action:'superseded',successor:id});
        }
        if (op.status==='running') await session.save(recoverInterrupted(op),{action:'recovered'});
        const verifyOnly = writesConfirmed(op);
        return withConnection(verifyOnly ? operations.connectRead : operations.connectWrite,part,
          adapters=>engine(session,adapters,!verifyOnly).execute(id),
          async problem=>{
            if (!verifyOnly) op.status = op.domains.some(d=>d.confirmedAt) ? 'partial' : 'failed';
            if (problem.kfuCheck) op.domains.find(d=>d.name==='kfu').kfuCheck=problem.kfuCheck;
            op.message=problem.message;
            await session.save(op,{action:'connection_rejected',reason:problem.message});
          });
      });
    },
  });
}
