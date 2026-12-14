import { randomUUID } from 'node:crypto';
import { check, validHash, nonempty } from './security.mjs';
import { schemaFor, checkValue, visiblePayload } from './gateway.mjs';
import {
  actionsFor,
  applicationFields,
  decide,
  startReview,
  validateApplication,
  resolveFollowup,
  workflow,
} from './policy.mjs';

const transitions = new Map([
  ['DRAFT', ['PENDING_REVIEW']],
  ['PENDING_REVIEW', ['APPROVED_QUEUED', 'REJECTED']],
  ['APPROVED_QUEUED', ['EXECUTING']],
  ['EXECUTING', ['COMPLETED', 'FAILED_CONFLICT', 'FAILED_SYSTEM']],
]);
export function transition(t, next) {
  check(transitions.get(t.state)?.includes(next), 409, 'INVALID_TRANSITION');
  t.state = next;
}
export const event = (kind, operator_id, now, detail) => ({
  kind,
  operator_id,
  at: new Date(now).toISOString(),
  detail,
});
export const position = (t) => ({ from_state: t?.state ?? null, from_stage: t?.stage ?? null });
export const movement = (t, from, id, now, action, comment, extra) =>
  event('TRANSITION_EVENT', id, now, {
    ...from,
    to_state: t.state,
    to_stage: t.stage,
    action,
    comment,
    ...extra,
  });

function verifyChoice(t, catalog, actor) {
  const p = t.payload;
  const table = schemaFor(catalog, actor, p.table);
  const field = table.fields.find((f) => f.id === p.field);
  check(
    field &&
      p.catalog_version === catalog.version &&
      JSON.stringify(t.owners) === JSON.stringify(table.owners) &&
      t.core === !!field.core &&
      t.sensitive === !!field.sensitive,
    409,
    'STALE_CATALOG'
  );
  checkValue(catalog, field, p.after_value);
  check(p.before_value !== p.after_value, 422, 'UNCHANGED_VALUE');
  check(catalog.reasons.some((r) => r.value === p.reason));
  check(!(t.core || p.reason === 'OTHER') || validHash(p.file_hash), 422, 'ATTACHMENT_REQUIRED');
  validateApplication(p);
}

async function bindFiles(tx, t, actor, hashes) {
  for (const digest of new Set(hashes)) {
    check(validHash(digest), 422, 'EVIDENCE_REQUIRED');
    await tx.object(actor.id, digest);
    t.files[digest] = actor.id;
  }
}
const evidence = (fields, inputs) =>
  fields.filter((f) => f.type === 'file' && (f.required || inputs?.[f.id])).map((f) => inputs?.[f.id]);

async function fill(tx, t, actor, body, catalog, gateway) {
  const { table, field, record_id, after_value, reason, file_hash, inputs } = body;
  check(
    nonempty(record_id, 256) &&
      Object.keys(body).every((k) =>
        [
          'table',
          'field',
          'record_id',
          'after_value',
          'reason',
          'file_hash',
          'inputs',
          'snapshot_token',
          'version',
        ].includes(k)
      )
  );
  const schema = schemaFor(catalog, actor, table);
  const f = schema.fields.find((x) => x.id === field);
  check(f);
  const original = gateway.original(actor, body, catalog.version);
  t.owners = schema.owners;
  t.core = !!f.core;
  t.sensitive = !!f.sensitive;
  t.payload = {
    table,
    field,
    record_id,
    ...original,
    after_value,
    reason,
    file_hash: file_hash || null,
    inputs,
    catalog_version: catalog.version,
  };
  verifyChoice(t, catalog, actor);
  t.files = {};
  await bindFiles(tx, t, actor, [...evidence(applicationFields, inputs), ...(file_hash ? [file_hash] : [])]);
}
const own = (t, actor) =>
  actor.roles.includes('APPLICANT') &&
  actor.id === t.applicant.id &&
  actor.department === t.applicant.department &&
  actor.line === t.applicant.line;
export const editable = (t, actor) => own(t, actor) && t.state === 'DRAFT';
export const cloneable = (t, actor) =>
  own(t, actor) &&
  !t.child_id &&
  (t.state === 'REJECTED' ||
    t.requires_new_ticket ||
    (t.followup && ['FAILED_SYSTEM', 'FAILED_CONFLICT'].includes(t.state)));

export async function draft(tx, ctx, body, parent) {
  const { actor, now, trace, catalog, gateway } = ctx;
  check(actor.roles.includes('APPLICANT') && (!parent || cloneable(parent, actor)), 403, 'FORBIDDEN');
  const t = {
    id: randomUUID(),
    version: 0,
    workflow,
    parent_ticket_id: parent?.id ?? null,
    trace_id: trace,
    applicant: actor,
    created_at: new Date(now).toISOString(),
    state: 'DRAFT',
    stage: 'DRAFT',
    stage_label: '编制申请',
  };
  if (!parent) await fill(tx, t, actor, body, catalog, gateway);
  else {
    const { payload, owners, core, sensitive } = parent;
    const files = Object.fromEntries(Object.entries(parent.files).filter(([, id]) => id === actor.id));
    Object.assign(t, {
      payload,
      owners,
      core,
      sensitive,
      files,
      refresh_required: true,
      risk_floor: parent.risk ?? parent.risk_floor,
    });
    if (parent.requires_new_ticket) {
      t.followup = {
        root_id: parent.id,
        table: payload.table,
        record_id: payload.record_id,
        field: payload.field,
      };
      parent.child_id = t.id;
      await tx.save(parent, [
        movement(parent, position(parent), actor.id, now, 'followup', '关联重新申请', { child_id: t.id }),
      ]);
    } else if (parent.followup) {
      t.followup = parent.followup;
      parent.child_id = t.id;
      await tx.save(parent, [
        movement(parent, position(parent), actor.id, now, 'followup', '关联重新申请', { child_id: t.id }),
      ]);
    }
  }
  await tx.save(t, [
    movement(t, position(), actor.id, now, parent ? 'clone' : 'create', parent ? '复制申请' : '新建申请', {
      parent_ticket_id: t.parent_ticket_id,
    }),
  ]);
  return t;
}

export async function update(tx, t, ctx, operation, body) {
  const { actor, now, catalog, gateway, ip } = ctx;
  check(body.version === t.version, 409, 'STALE_TICKET');
  if (operation === 'clone') return draft(tx, ctx, body, t);
  const before = position(t);
  const events = [];
  let comment,
    action = operation,
    extra;
  if (operation === 'edit' || operation === 'submit') {
    check(editable(t, actor), 403, 'FORBIDDEN');
    if (operation === 'edit') {
      if (t.followup)
        check(
          ['table', 'field', 'record_id'].every((k) => t.followup[k] === body[k]),
          422,
          'FOLLOWUP_SCOPE'
        );
      await fill(tx, t, actor, body, catalog, gateway);
      t.refresh_required = false;
      comment = '保存草稿';
    } else {
      check(Object.keys(body).length === 1 && !t.refresh_required, 409, 'STALE_SNAPSHOT');
      verifyChoice(t, catalog, actor);
      await bindFiles(tx, t, actor, Object.keys(t.files));
      transition(t, 'PENDING_REVIEW');
      startReview(t);
      const payload = visiblePayload(t);
      events.push(
        event('TICKET_SNAPSHOT', actor.id, now, {
          payload,
          workflow: t.workflow,
          submitter: actor,
          client_ip: ip,
          trace_id: t.trace_id,
          parent_ticket_id: t.parent_ticket_id,
          owners: t.owners,
          core: t.core,
          sensitive: t.sensitive,
        }),
        event('DATA_DIFF', actor.id, now, {
          before_snapshot: { [payload.field]: payload.before_value },
          after_snapshot: { [payload.field]: payload.after_value },
          sensitive: t.sensitive,
        })
      );
      comment = '提交申请';
    }
  } else {
    check(
      operation === 'decide' && Object.keys(body).every((k) => ['version', 'action', 'inputs'].includes(k))
    );
    check(['PENDING_REVIEW', 'COMPLETED'].includes(t.state), 409, 'INVALID_TRANSITION');
    const spec = actionsFor(t, actor).find((a) => a.id === body.action);
    check(spec, 403, 'FORBIDDEN');
    if (body.action === 'assess' || body.action === 'approve') verifyChoice(t, catalog, actor);
    const next = decide(t, actor, { action: body.action, inputs: body.inputs }, now);
    await bindFiles(tx, t, actor, evidence(spec.fields, body.inputs));
    if (next) transition(t, next);
    if (next === 'APPROVED_QUEUED') {
      check(
        t.operator_id === actor.id && t.authorizer_id === actor.id && now < t.window_end,
        409,
        'WINDOW_CLOSED'
      );
      t.delivery = { key: t.id + '.1', next: Math.max(now, t.window_start), attempts: 0, mode: 'send' };
    }
    if (t.stage === 'CLOSED' && t.followup) {
      const parent = await tx.get(t.followup.root_id, true);
      const previous = position(parent);
      resolveFollowup(parent, t, now);
      await tx.save(parent, [
        movement(parent, previous, actor.id, now, 'reverify', '关联申请关闭，重新验证', { child_id: t.id }),
      ]);
    }
    action = spec.id;
    comment = spec.label;
    extra = { fields: spec.fields, inputs: body.inputs, department: actor.department, roles: actor.roles };
  }
  events.push(movement(t, before, actor.id, now, action, comment, extra));
  await tx.save(t, events);
  return t;
}
