// Isolated single writer. Keep the accepted prefix and the bounded reorder buffer in one ledger.
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openLedger } from '../inventory/ledger.mjs';
import { hash } from '../projections/journal.mjs';
import { check, envelope, symbol, windowBounds, quantity } from '../projections/cdm.mjs';

export function openStream({
  root,
  scope,
  create,
  capacity = 4096,
  expectedHead,
  now = Date.now,
  maxAgeMs = 60000,
}) {
  check(scope && quantity(capacity) && capacity && quantity(maxAgeMs) && maxAgeMs, 'CONFIG');
  const log = openLedger(join(root, 'stream'), expectedHead);
  const stamp = hash(scope);
  let engine = create(),
    position = 0,
    asOf = null,
    seenAt = null;
  const batches = new Map(),
    ids = new Set(),
    events = new Map();
  function apply(list) {
    if (engine.applyBatch) engine.applyBatch(list);
    else for (const event of list) engine.apply(event);
  }
  function recover() {
    engine = create();
    for (const { applied } of batches.values()) if (applied.length) apply(applied);
  }
  function ingest(record, persist) {
    const { batch, rows, at, signature, traceId } = record;
    check(record.stamp === stamp, 'SCOPE');
    const incoming = new Map(),
      fresh = new Set();
    for (const event of rows) {
      envelope(event);
      const known = events.get(event.seq) ?? incoming.get(event.seq);
      if (known) {
        check(hash(known) === hash(event), 'CONFLICT');
        continue;
      }
      check(!ids.has(event.id) && !fresh.has(event.id), 'CONFLICT');
      incoming.set(event.seq, event);
      fresh.add(event.id);
    }
    const duplicates = rows.length - incoming.size;
    if (!incoming.size) return { ...state(), accepted: 0, duplicates, traceId };
    const find = (seq) => incoming.get(seq) ?? events.get(seq);
    const count = events.size - position + incoming.size;
    check(count + Number(!find(position + 1)) <= capacity, 'BACKPRESSURE');
    const applied = [];
    let previous = events.get(position)?.at;
    for (let seq = position + 1; find(seq); seq++) {
      const event = find(seq);
      check(!previous || previous <= event.at, 'TIME');
      previous = event.at;
      applied.push(event);
    }
    try {
      if (applied.length) apply(applied);
      if (persist) log.append(record);
    } catch (error) {
      recover();
      throw error;
    }
    for (const [seq, event] of incoming) {
      events.set(seq, event);
      ids.add(event.id);
    }
    position += applied.length;
    if (applied.length) {
      asOf = at;
      if (persist) seenAt = now();
    }
    const receipt = { ...state(), accepted: applied.length, duplicates, traceId };
    batches.set(batch, { signature, receipt, applied, received: [...incoming.values()] });
    return { ...receipt };
  }
  for (const record of log.records()) ingest(record, false);
  function commit({ batch, events: input }) {
    try {
      check(symbol(batch) && Array.isArray(input) && input.length, 'PACKET');
      const rows = JSON.parse(JSON.stringify(input)),
        signature = hash(rows);
      if (batches.has(batch)) {
        const previous = batches.get(batch);
        check(previous.signature === signature, 'BATCH_CONFLICT');
        return { ...previous.receipt };
      }
      return ingest(
        { batch, stamp, signature, rows, at: new Date(now()).toISOString(), traceId: randomUUID() },
        true
      );
    } catch (error) {
      seenAt = null;
      throw error;
    }
  }
  function state() {
    const pending = events.size - position,
      age = seenAt === null ? Infinity : now() - seenAt;
    const mode = position && pending === 0 && age >= 0 && age < maxAgeMs ? 'current' : 'snapshot';
    return { revision: log.head(), position, pending, asOf, mode };
  }
  function read() {
    if (!position) return null;
    const info = state();
    // A stale handle must never combine a newer answer with the original watermark.
    const invoke = (name, args) => {
      check(info.revision === log.head(), 'STALE');
      return structuredClone(engine[name](...args));
    };
    return { ...info, get: (...args) => invoke('get', args), rows: () => invoke('rows', []) };
  }
  function replay({ batch, from, to }) {
    if (batch !== undefined) {
      check(from === undefined && to === undefined && batches.has(batch), 'REPLAY');
      return structuredClone(
        batches
          .get(batch)
          .received.filter((e) => e.seq <= position)
          .sort((a, b) => a.seq - b.seq)
      );
    }
    check(from && to, 'REPLAY');
    const includes = windowBounds(from, to);
    return structuredClone([...batches.values()].flatMap((b) => b.applied).filter((e) => includes(e.at)));
  }
  function hasBatch({ batch, events: input }) {
    if (batches.has(batch)) return batches.get(batch).signature === hash(input);
    // A redelivery under a new batch name intentionally has no second commit.
    return input.every((e) => events.has(e.seq) && hash(events.get(e.seq)) === hash(e));
  }
  return {
    state,
    read,
    commit,
    replay,
    hasBatch,
    heartbeat: (ok) => {
      seenAt = ok ? now() : null;
    },
  };
}
