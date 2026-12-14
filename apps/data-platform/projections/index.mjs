import { check, envelope, policyFor, quantity } from './cdm.mjs';
export { workshopPolicy } from './cdm.mjs';
import { chain, hash, verifyJournal } from './journal.mjs';
export { verifyJournal, fileJournal } from './journal.mjs';
import { applyOrder, applyResource, resourceKey, snapshotAt, history } from './orders.mjs';
import { applySupply, supplyState, refreshOrder, materialize, readiness } from './readiness.mjs';
import { applyQuality, qualityState, trace, traceBy } from './quality.mjs';
import { sampleEvents } from './sample.mjs';
import { runWorkshop } from './workshop.mjs';
export { workshopEvents } from './workshop.mjs';
export { sampleEvents };

function initialState() {
  return {
    ...qualityState(),
    ...supplyState(),
    materials: new Map(),
    orders: new Map(),
    history: new Map(),
    executions: new Map(),
    transfers: new Map(),
    resources: new Map(),
    at: null,
    seq: 0,
  };
}

function apply(state, event, policy) {
  envelope(event);
  check(event.seq === state.seq + 1, 'GAP');
  check(!state.at || event.at >= state.at, 'TIME');
  if (event.type === 'resource-state') {
    applyResource(state, event);
  } else if (!applySupply(state, event) && !applyQuality(state, event)) {
    applyOrder(state, event, policy);
    if (event.type !== 'material' && event.type !== 'operation-transfer')
      refreshOrder(state, event.data.orderId);
  }
  state.seq = event.seq;
  state.at = event.at;
}

export function createProjections({ policy, capacity = 1024, batchSize = 128, log, expectedHead } = {}) {
  check(quantity(capacity) && capacity && quantity(batchSize) && batchSize, 'CAPACITY');
  check(!log || (typeof log.read === 'function' && typeof log.append === 'function'), 'LOG');
  let state = initialState();
  const rules = policyFor(policy);
  const policyDigest = hash(rules);
  const records = log ? structuredClone(log.read()) : [];
  let { head } = verifyJournal(records, expectedHead);
  const ids = new Map();
  for (const row of records) {
    check(row.policyDigest === policyDigest, 'POLICY');
    apply(state, row.event, rules);
    ids.set(row.event.id, row.event.seq);
  }
  materialize(state, rules);

  const pending = new Map();
  const watermark = () => ({
    head,
    seq: state.seq,
    at: state.at,
    pending: pending.size,
    next: state.seq + 1,
  });
  function enqueue(batch) {
    check(Array.isArray(batch));
    const candidates = new Map();
    const added = new Set();
    let duplicates = 0;
    for (const event of batch) {
      envelope(event);
      const { seq, id } = event;
      const known = records[seq - 1]?.event ?? pending.get(seq) ?? candidates.get(seq);
      if (known) {
        check(hash(known) === hash(event), 'CONFLICT');
        duplicates++;
        continue;
      }
      check(!ids.has(id) && !added.has(id), 'CONFLICT');
      check(pending.size + candidates.size < capacity, 'BACKPRESSURE');
      candidates.set(seq, structuredClone(event));
      added.add(id);
    }
    // Reserve one slot for the missing predecessor to prevent deadlock.
    const gap = !pending.has(state.seq + 1) && !candidates.has(state.seq + 1);
    check(pending.size + candidates.size + Number(gap) <= capacity, 'BACKPRESSURE');
    for (const [seq, event] of candidates) {
      pending.set(seq, event);
      ids.set(event.id, seq);
    }
    return { accepted: candidates.size, duplicates, pending: pending.size };
  }
  function drain() {
    const batch = [];
    for (let seq = state.seq + 1; batch.length < batchSize && pending.has(seq); seq++)
      batch.push(pending.get(seq));
    if (!batch.length) return { applied: 0, ...watermark() };
    const candidate = structuredClone(state);
    for (const event of batch) apply(candidate, event, rules);
    materialize(candidate, rules);
    const entries = chain(batch, head, policyDigest);
    if (log) {
      const receipt = log.append(structuredClone(entries), head);
      check(receipt !== false && typeof receipt?.then !== 'function', 'LOG');
    }
    for (const entry of entries) {
      records.push(entry);
      pending.delete(entry.event.seq);
    }
    state = candidate;
    head = entries.at(-1).digest;
    return { applied: batch.length, ...watermark() };
  }
  function discardPending() {
    const count = pending.size;
    for (const event of pending.values()) ids.delete(event.id);
    pending.clear();
    return count;
  }
  return {
    enqueue,
    drain,
    watermark,
    discardPending,
    journal: () => structuredClone(records),
    trace: (id, options) => trace(state, id, options),
    traceBy: (query, options) => traceBy(state, query, options),
    readiness: (ids, options) => readiness(state, ids, options),
    order: (id, options) => snapshotAt(state.history.get(id), options),
    material: (code) => structuredClone(state.materials.get(code) ?? null),
    executions: (id, options) => history(state.executions.get(id), options),
    operationHistory: (id, options) => history(state.transfers.get(id), options),
    resource: (kind, id, options) => snapshotAt(state.resources.get(resourceKey(kind, id)), options),
    resourceHistory: (kind, id, options) => history(state.resources.get(resourceKey(kind, id)), options),
  };
}

export function replay(events, { policy } = {}) {
  check(Array.isArray(events));
  const size = Math.max(1, events.length);
  const engine = createProjections({ policy, capacity: size + 1, batchSize: size });
  engine.enqueue(events);
  engine.drain();
  check(!engine.watermark().pending, 'GAP');
  return engine;
}

export function exercise() {
  const events = sampleEvents();
  const engine = createProjections({ batchSize: 8 });
  engine.enqueue([...events].reverse());
  engine.enqueue([events[0]]);
  while (engine.drain().applied) {
    // Each call drains one batch. Stop when the replay reaches its watermark.
  }
  const summary = (instance) => ({
    position: instance.watermark(),
    material: instance.material('P'),
    snapshot: instance.order('O0'),
    ready: instance.readiness(['O0'])[0].status,
    qualityNodes: instance.trace('Q3', { direction: 'upstream' }).nodes.length,
  });
  const result = summary(engine);
  return { ...result, replayed: hash(result) === hash(summary(replay(events))) };
}

export function exerciseWorkshop() {
  return runWorkshop(createProjections, replay);
}
