import {feedbackSourceVersion, isRoutineFeedback} from './feedback-tasks.js';

export {quickOpinionTexts} from './feedback-tasks.js';
export const isRoutineOpinion = opinion => isRoutineFeedback(opinion?.text);

export const opinionSubmittedAt = opinion => opinion.updatedAt || opinion.createdAt || '';
export const opinionSourceVersion = opinion => feedbackSourceVersion(opinion,opinionSubmittedAt(opinion));
export const opinionRemovalVersion = opinion => JSON.stringify([
  opinionSourceVersion(opinion), opinion.status, opinion.history?.length ?? 0, opinion.removal?.revision ?? null
]);

export function validOpinionRemoval(opinion) {
  const removal = opinion.removal;
  return removal === undefined || Boolean(removal && typeof removal.deleted === 'boolean' &&
    Number.isSafeInteger(removal.revision) && removal.revision > 0 &&
    typeof removal.actorId === 'string' && removal.actorId === opinion.authorId &&
    typeof removal.at === 'string' && removal.at.trim());
}

export function archivedOpinionVersions(opinion, includeCurrent) {
  // Reuse submitted snapshots so corrections and older data need no archive migration.
  const versions = new Map();
  const snapshots = Array.isArray(opinion.history) ? opinion.history.map(entry => entry?.before) : [];
  if (includeCurrent) snapshots.push(opinion);
  for (const snapshot of snapshots) {
    if (snapshot?.status !== 'submitted' || !isRoutineOpinion(snapshot)) continue;
    const version = opinionSourceVersion(snapshot);
    versions.set(version, {
      version,
      opinion: { ...opinion, text: snapshot.text, attribution: snapshot.attribution, updatedAt: opinionSubmittedAt(snapshot) },
      archivedAt: opinionSubmittedAt(snapshot)
    });
  }
  for (const handling of opinion.handledVersions || []) {
    versions.set(handling.version, {
      version: handling.version,
      opinion: { ...opinion, text: handling.text, attribution: handling.attribution, updatedAt: handling.submittedAt },
      archivedAt: handling.handledAt,
      handling
    });
  }
  return [...versions.values()];
}

export function validOpinionHandlings(opinion) {
  if (opinion.handledVersions === undefined) return true;
  if (opinion.status !== 'submitted' || !Array.isArray(opinion.handledVersions)) return false;
  const versions = new Set();
  for (const record of opinion.handledVersions) {
    if (!record || !['version','handledBy','handledAt','text'].every(key =>
      typeof record[key] === 'string' && record[key].trim()) ||
      typeof record.submittedAt !== 'string' || !isRoutineOpinion(record) || versions.has(record.version)) return false;
    if (record.attribution !== undefined && !record.attribution?.proposer?.department) return false;
    versions.add(record.version);
  }
  return true;
}
