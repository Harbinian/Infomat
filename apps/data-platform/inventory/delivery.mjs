import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openLedger } from './ledger.mjs';
import { hash } from './store.mjs';

function runner(work) {
  let active = null,
    timer;
  function run(...args) {
    if (!active)
      active = Promise.resolve()
        .then(() => work(...args))
        .finally(() => {
          active = null;
        });
    return active;
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
  }
  function start(intervalMs, onFailure) {
    if (
      !Number.isSafeInteger(intervalMs) ||
      intervalMs < 1 ||
      intervalMs > 2147483647 ||
      typeof onFailure !== 'function'
    )
      throw new Error('请设置有效间隔和异常处理。');
    if (!timer) timer = setInterval(() => run().catch(onFailure), intervalMs);
  }
  return { run, start, stop };
}

// pull(after) must supply the next committed envelope or null for a verified idle source.
export function sourcePump({ root, pull, accept, heartbeat, report, verifyPosition }) {
  const log = openLedger(join(root, 'positions'));
  const position = log.records().at(-1);
  if (position && verifyPosition && !verifyPosition(position))
    throw new Error('增量检查点缺少对应的持久批次。');
  let seq = position?.seq ?? 0;
  return runner(async () => {
    const traceId = randomUUID();
    let code = 'SOURCE_UNAVAILABLE',
      result;
    try {
      const next = await pull(seq);
      if (next === null) result = { seq, idle: true, traceId };
      else {
        code = 'SOURCE_GAP';
        if (next.seq !== seq + 1) throw new Error();
        code = 'CAPTURE_FAILED';
        const receipt = accept({
          batch: 'source-' + next.seq,
          editions: next.editions,
          links: next.links,
          traceId,
        });
        // A crash before this marker redelivers the same batch to an idempotent writer.
        const position = { seq: next.seq, traceId: receipt.traceId, revision: receipt.revision };
        log.append(position);
        seq = next.seq;
        result = {
          ...position,
          accepted: receipt.accepted,
          alerts: receipt.alerts,
          dead: receipt.dead.length,
        };
      }
      heartbeat(!result.alerts?.some((a) => a.code === 'SOURCE_DELAY'));
    } catch {
      heartbeat(false);
      result = { seq, error: code, traceId };
    }
    await report(result);
    return result;
  });
}

// The committed event list is the local durable queue. Each authorized consumer
// owns an acknowledgement ledger. A transport failure may redeliver the same event ID.
export function subscription({ root, app, grantId, read, authorize, deliver, audit }) {
  const log = openLedger(join(root, 'subscriptions', hash([app, grantId])));
  const done = new Set(log.records().map((r) => r.eventId));
  function guard() {
    const view = read();
    const grant = authorize(app, view);
    if (grant.id !== grantId || view.mode !== 'current')
      throw new Error('订阅授权已变化或当前只能读取历史快照。');
    return { view, grant };
  }
  return runner(async (replay) => {
    const { view, grant } = guard();
    const ids = replay ? new Set(replay.events.map((e) => e.eventId)) : null;
    const candidates = view.events.filter(
      (e) =>
        (!ids || ids.has(e.eventId)) &&
        !done.has(e.eventId) &&
        grant.allows(e.item) &&
        grant.allows(view.get(e.item.code))
    );
    let sent = 0;
    for (const e of candidates) {
      const current = guard();
      if (current.view.revision !== view.revision) break;
      const start = performance.now();
      let ack = false;
      try {
        ack = (await deliver(structuredClone(e))) === e.eventId;
      } catch {
        /* Retry the same identity. */
      }
      const receipt = {
        app,
        traceId: e.traceId,
        eventId: e.eventId,
        at: new Date().toISOString(),
        status: ack ? 'ack' : 'retry',
        inputDigest: hash(e),
        durationMs: performance.now() - start,
      };
      await audit(receipt);
      if (!ack) break;
      log.append(receipt);
      done.add(e.eventId);
      sent++;
    }
    return { sent, pending: candidates.length - sent, head: log.head() };
  });
}
