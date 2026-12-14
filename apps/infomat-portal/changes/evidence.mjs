import { isDigital, isManager, validHash } from './security.mjs';
import { applicationFields } from './policy.mjs';

const evaluation = new Set(['evaluate', 'confirm_evaluation']);
const technical = new Set(['assess', 'reassess', 'hold', 'check', 'release', 'supplement', 'reevaluate']);
const management = (actor) => actor.roles.includes('AUDITOR') || isManager(actor);
export function canSeeEvaluation(t, actor) {
  return (
    management(actor) ||
    (actor.department === '行政人事部' && actor.roles.includes('HR')) ||
    (actor.line === t.applicant.line && actor.roles.includes('LEADER'))
  );
}

// Derive access from the recorded purpose, never just possession of a digest.
// The same bytes may already have been independently submitted as ordinary application evidence.
export function filterEvidence(t, actor, events) {
  const allowed = new Set();
  const add = (hash) => {
    if (validHash(hash) && t.files[hash]) allowed.add(hash);
  };
  const collect = (fields, inputs) => {
    for (const f of fields ?? []) if (f.type === 'file') add(inputs?.[f.id]);
  };
  add(t.payload.file_hash);
  collect(applicationFields, t.payload.inputs);
  const audit = actor.roles.includes('AUDITOR');
  const plan =
    management(actor) ||
    isDigital(actor) ||
    (actor.department === '经营发展部' && actor.roles.some((r) => r === 'IT' || r === 'PLANNER')) ||
    (actor.line === t.applicant.line && actor.roles.includes('LEADER'));
  for (const { detail: d, operator_id } of events) {
    if (!audit && operator_id !== actor.id) {
      delete d.client_ip;
      if (d.submitter) {
        const { id, name, department, line } = d.submitter;
        d.submitter = { id, name, department, line };
      }
      if (d.action === 'download') delete d.file_hash;
      if (d.exception) delete d.exception.stack;
    }
    const restricted =
      (evaluation.has(d.action) && !canSeeEvaluation(t, actor)) || (technical.has(d.action) && !plan);
    if (restricted) {
      delete d.fields;
      delete d.inputs;
    } else collect(d.fields, d.inputs);
  }
  return allowed;
}
