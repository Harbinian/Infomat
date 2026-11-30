const replyKey = (key,version) => JSON.stringify([key,version]);
export const opinionFeedbackKey = opinionId => JSON.stringify(['opinion',opinionId]);

export function createFeedbackReplyLookup(replies = []) {
  const byVersion = new Map(replies.map(reply => [replyKey(reply.key,reply.version),reply]));
  return (key,version) => byVersion.get(replyKey(key,version));
}

export const feedbackSourceVersion = (record,at) => record.feedbackRevision === undefined ? `legacy:${at || ''}` : `revision:${record.feedbackRevision}`;

export const quickOpinionTexts = Object.freeze({
  no_reservations:'无保留意见',
  department_not_involved:'部门不涉及'
});
const routineTexts = new Set(Object.values(quickOpinionTexts));
export const isRoutineFeedback = text => typeof text === 'string' && routineTexts.has(text.trim());

export function feedbackOwnerDepartments(state) {
  const owners = new Map(state.materials.map(material => [material.id, material.declaredDepartment]));
  const departments = new Map(state.users.map(user => [user.id, user.department]));
  const assigned = new Set();
  for (const review of state.jointReviews || []) {
    for (const materialId of review.materialIds) {
      owners.set(materialId, departments.get(review.plan.ownerId));
      assigned.add(materialId);
    }
  }
  for (const material of state.materials) {
    if (material.batchVersion && !assigned.has(material.id)) {
      owners.set(material.id,owners.get(material.batchVersion.baselineId));
    }
  }
  return owners;
}

export function canHandleFeedback(actor, ownerDepartment) {
  return Boolean(ownerDepartment && actor.department === ownerDepartment && actor.roles.includes('representative'));
}

export function canReadAllLedgerReplies(actor) {
  return actor.roles.includes('pmo') || actor.roles.includes('recorder');
}

export function validFeedbackReplies(replies) {
  if (!Array.isArray(replies)) return false;
  const seen = new Set();
  for (const reply of replies) {
    if (!reply || !['id','key','version','materialId','ownerDepartment','actorId','text','at'].every(field =>
      typeof reply[field] === 'string' && reply[field].trim()) || typeof reply.proposerDepartment !== 'string') return false;
    const key = replyKey(reply.key,reply.version);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export function listFeedback(state, {includeDeletedReplies=false} = {}) {
  const owners = feedbackOwnerDepartments(state);
  const batches = new Map(state.batches.map(batch => [batch.id, batch]));
  const findReply = createFeedbackReplyLookup(state.feedbackReplies);
  const entries = [];
  function add({key, record, materialId, batchId, opinion, proposerDepartment, text, at}) {
    const version = feedbackSourceVersion(record,at);
    const reply = findReply(key,version);
    if (opinion?.removal?.deleted && !(includeDeletedReplies && reply)) return;
    entries.push({
      key, version, materialId, batchId, batchTitle:batches.get(batchId)?.title, opinion, proposerDepartment,
      ownerDepartment:owners.get(materialId), text, at, requiresReply:!isRoutineFeedback(text), reply
    });
  }
  for (const opinion of state.opinions) {
    if (opinion.status !== 'submitted') continue;
    add({
      key:opinionFeedbackKey(opinion.id), record:opinion, materialId:opinion.materialId, batchId:opinion.batchId,
      opinion, proposerDepartment:opinion.attribution?.proposer.department || '', text:opinion.text, at:opinion.updatedAt || opinion.createdAt
    });
  }
  for (const batch of batches.values()) {
    for (const [materialId,coverage] of Object.entries(batch.coverage || {})) {
      for (const [department,feedback] of Object.entries(coverage.feedbackByDepartment || {})) {
        add({
          key:JSON.stringify(['batch',batch.id,materialId,department]), record:feedback, materialId, batchId:batch.id,
          proposerDepartment:department, text:feedback.note, at:feedback.at
        });
      }
    }
  }
  return entries;
}
