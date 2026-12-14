import { isDeepStrictEqual } from 'node:util';
import { check, nonempty, uuid } from './security.mjs';
import { event, movement, position, transition } from './domain.mjs';
import { visiblePayload } from './gateway.mjs';
import { startVerification } from './policy.mjs';

const terminal = ['COMPLETED', 'FAILED_CONFLICT', 'FAILED_SYSTEM'];
const worker = 'change-worker';
const inWindow = (t, at) => t.window_start <= at && at < t.window_end;
const rejection = (code, error) =>
  (code === 400 && error === 'INVALID_COMMAND') ||
  (code === 422 && ['INVALID_FIELD_VALUE', 'UNCHANGED_VALUE'].includes(error));

// Only codes defined by the DaaS contract belong in the immutable audit.
function problem(code, data) {
  if (!data || Object.keys(data).length !== 1) return 'INVALID_RESPONSE';
  if (
    rejection(code, data.error) ||
    data.error === 'KEY_REUSED' ||
    (code === 404 && data.error === 'UNKNOWN_COMMAND')
  )
    return data.error;
  return 'INVALID_RESPONSE';
}

function command(t, p = t.payload) {
  const { table, field, record_id, row_version, before_value, after_value, catalog_version } = p;
  return {
    idempotency_key: t.delivery.key,
    ticket_id: t.id,
    trace_id: t.trace_id,
    operator_id: t.operator_id,
    table,
    field,
    record_id,
    row_version,
    before_value,
    after_value,
    catalog_version,
    window_end: t.window_end,
  };
}
function isReceipt(t, data) {
  return (
    data &&
    Object.keys(data).length === 7 &&
    Number.isSafeInteger(data.executed_at) &&
    data.executed_at > 0 &&
    data.idempotency_key === t.delivery?.key &&
    data.ticket_id === t.id &&
    data.trace_id === t.trace_id &&
    terminal.includes(data.status) &&
    data.affected_rows === (data.status === 'COMPLETED' ? 1 : 0) &&
    nonempty(data.row_version, 256)
  );
}
function finish(t, status, events, now, receipt) {
  const from = position(t);
  transition(t, status);
  t.delivery.next = null;
  t.delivery.dead_letter = false;
  delete t.delivery.reconciliation_issue;
  t.receipt = receipt;
  if (status === 'COMPLETED') startVerification(t, receipt.executed_at);
  else {
    t.stage = status;
    t.stage_label = status === 'FAILED_CONFLICT' ? '原记录或目录版本已变化' : '执行失败，请核查回执';
  }
  events.push(movement(t, from, 'daas', now, 'result', t.stage_label));
}

// Contradictory results need investigation. No new write can settle a disagreement.
function quarantine(t, issue, detail, now) {
  const d = t.delivery;
  d.mode = 'query';
  d.manual_review = true;
  d.dead_letter = true;
  d.reconciliation_issue = issue;
  d.next = now + 60000;
  Object.assign(detail, {
    reconciliation_issue: issue,
    dead_letter: true,
    next_check: new Date(d.next).toISOString(),
  });
}

function settleReceipt(t, data, events, now) {
  if (t.delivery.manual_review || (data.status === 'COMPLETED' && !inWindow(t, data.executed_at))) {
    quarantine(
      t,
      t.delivery.manual_review ? t.delivery.reconciliation_issue : 'OUTSIDE_EXECUTION_WINDOW',
      events[0].detail,
      now
    );
  } else finish(t, data.status, events, now, data);
}

// A timeout is ambiguous. Persist the lease before I/O and query by the same key before a resend.
export function createDelivery({
  store,
  gateway,
  clock = Date.now,
  leaseMs = 30000,
  baseMs = 1000,
  maxAttempts = 5,
  reconcileOnly = false,
}) {
  // Read the latest policy without holding the ticket row lock over network I/O.
  // Recheck eligibility under lock. A race or failed refresh can only increase masking.
  async function auditCatalog(id) {
    if (reconcileOnly) return;
    const pending = await store.get(id);
    if (pending.delivery?.mode !== 'send' || pending.sensitive || !inWindow(pending, clock())) return;
    try {
      return await gateway.catalog(pending.trace_id, { force: true });
    } catch {
      return;
    }
  }

  async function claim(id) {
    const catalog = await auditCatalog(id);
    return store.transaction(async (tx) => {
      const t = await tx.get(id, true);
      const d = t.delivery,
        now = clock(),
        events = [];
      if (d?.next == null || d.next > now) return;
      if (reconcileOnly && t.state !== 'EXECUTING') return;
      const from = position(t);
      if (t.state === 'APPROVED_QUEUED') {
        transition(t, 'EXECUTING');
        events.push(movement(t, from, worker, now, 'dispatch', '开始处理授权指令'));
      }
      check(t.state === 'EXECUTING', 409, 'INVALID_TRANSITION');
      if (!reconcileOnly && d.mode === 'send' && !d.attempts && !inWindow(t, now)) {
        events.push(event('EXECUTION_RECEIPT', worker, now, { error: 'WINDOW_CLOSED', http_status: null }));
        finish(t, 'FAILED_SYSTEM', events, now);
        await tx.save(t, events);
        return;
      }
      const send =
        !reconcileOnly && d.mode === 'send' && !d.manual_review && !d.query_only && inWindow(t, now);
      d.attempts++;
      d.mode = 'query';
      d.next = now + leaseMs;
      const path = send ? 'commands' : 'commands/' + encodeURIComponent(d.key);
      if (send) {
        const field = catalog?.tables
          .find((x) => x.id === t.payload.table)
          ?.fields.find((f) => f.id === t.payload.field);
        d.masked = Boolean(d.masked || t.sensitive || !field || field.sensitive);
      }
      const request = {
        method: send ? 'POST' : 'GET',
        path: '/v1/' + path,
        trace_id: t.trace_id,
        body: send ? command(t, visiblePayload({ ...t, sensitive: d.masked })) : null,
      };
      events.push(event('EXECUTION_RECEIPT', worker, now, { attempt: d.attempts, request }));
      await tx.save(t, events);
      return { t, path, send, request };
    });
  }

  function retry(t, detail, send, code, error, accepted, now) {
    const d = t.delivery;
    const missing = !send && code === 404 && error === 'UNKNOWN_COMMAND';
    if (d.manual_review || error === 'KEY_REUSED') {
      quarantine(t, d.manual_review ? d.reconciliation_issue : error, detail, now);
      return;
    }
    // An acknowledgement, nonstandard receipt or ambiguous client error is never
    // permission to resubmit. Only an authoritative absence can clear a transport failure.
    const uncertain = !accepted && !missing && code !== null && code < 500 && code !== 429;
    if (accepted || uncertain) d.query_only = true;
    if (uncertain) d.reconciliation_issue = 'UNCONFIRMED_RESPONSE';
    else if (missing && (d.query_only || !inWindow(t, now))) d.reconciliation_issue ??= 'RECEIPT_MISSING';
    else if (!accepted && !missing) d.reconciliation_issue ??= 'DELIVERY_UNCERTAIN';
    const resend = missing && !reconcileOnly && !d.query_only && inWindow(t, now);
    d.mode = resend ? 'send' : 'query';
    d.dead_letter = Boolean(uncertain || d.dead_letter || d.attempts >= maxAttempts);
    d.next = now + (d.dead_letter ? 60000 : baseMs * 2 ** (d.attempts - 1));
    Object.assign(detail, {
      next_check: new Date(d.next).toISOString(),
      dead_letter: d.dead_letter,
      reconciliation_issue: d.reconciliation_issue,
    });
  }

  async function run(id) {
    const job = await claim(id);
    if (!job) return;
    const { t: claimed, path, send, request } = job;
    const start = performance.now();
    let code = null,
      data = null,
      exception;
    try {
      ({ code, data } = await gateway.request(path, claimed.trace_id, send ? command(claimed) : undefined));
    } catch (error) {
      // Preserve call sites without exception messages, request URLs, headers or upstream bodies.
      exception = {
        name:
          error?.message === 'CIRCUIT_OPEN'
            ? 'CircuitOpen'
            : error?.name === 'TimeoutError'
              ? 'TimeoutError'
              : 'TransportError',
        stack: String(error?.stack)
          .split('\n')
          .slice(1)
          .filter((s) => /^\s+at /.test(s))
          .slice(0, 10),
      };
    }
    const duration_ms = Math.round(performance.now() - start);
    await store.transaction(async (tx) => {
      const t = await tx.get(id, true);
      const d = t.delivery,
        now = clock();
      const done =
        isReceipt(t, data) && ((code === 409 && data.status === 'FAILED_CONFLICT') || code === 200);
      const accepted = send && code === 202 && data?.idempotency_key === d.key && data.status === 'EXECUTING';
      let response = null;
      if (done) response = data;
      else if (accepted) response = { idempotency_key: d.key, status: data.status };
      else if (data) response = { error: problem(code, data) };
      const detail = {
        attempt: claimed.delivery.attempts,
        request,
        response,
        http_status: code,
        duration_ms,
        exception,
      };
      const events = [event('EXECUTION_RECEIPT', worker, now, detail)];
      // A callback may already have finished this job while its HTTP response was in flight.
      if (t.state === 'EXECUTING' && d.attempts === claimed.delivery.attempts) {
        if (done) settleReceipt(t, data, events, now);
        else if (send && d.attempts === 1 && rejection(code, response?.error))
          finish(t, 'FAILED_SYSTEM', events, now);
        else retry(t, detail, send, code, response?.error, accepted, now);
      }
      await tx.save(t, events);
    });
    gateway.invalidate();
  }
  async function callback(data) {
    check(uuid(data?.ticket_id), 422, 'INVALID_RECEIPT');
    await store.transaction(async (tx) => {
      const t = await tx.get(data.ticket_id, true);
      check(isReceipt(t, data), 409, 'INVALID_RECEIPT');
      if (terminal.includes(t.state)) {
        check(isDeepStrictEqual(t.receipt, data), 409, 'CONFLICTING_RECEIPT');
        return;
      }
      check(t.state === 'EXECUTING', 409, 'INVALID_TRANSITION');
      const now = clock();
      const events = [event('EXECUTION_RECEIPT', 'daas', now, { webhook: data, http_status: 200 })];
      settleReceipt(t, data, events, now);
      await tx.save(t, events);
    });
    gateway.invalidate();
  }
  let active;
  function tick() {
    active ??= store
      .due(clock(), reconcileOnly)
      .then(async (ids) => {
        const results = await Promise.allSettled(ids.map(run));
        if (results.some((result) => result.status === 'rejected')) throw new Error('CHANGE_DISPATCH_FAILED');
      })
      .finally(() => {
        active = null;
      });
    return active;
  }
  // tick reports a sanitized failure to the scheduler. Shutdown still awaits every job.
  return { tick, callback, drain: () => active?.catch(() => {}) };
}
