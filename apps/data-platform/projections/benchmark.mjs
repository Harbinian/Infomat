import { performance } from 'node:perf_hooks';
import { check } from './cdm.mjs';
import { createProjections, sampleEvents, verifyJournal } from './index.mjs';

export function summarize(values, targetMs, criterion) {
  check(
    ['max', 'p95'].includes(criterion) && values.length && values.every((v) => Number.isFinite(v) && v >= 0)
  );
  const sorted = values.slice().sort((a, b) => a - b);
  const result = {
    samples: sorted.length,
    p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
    targetMs,
    criterion,
  };
  return { ...result, pass: result[criterion] < targetMs };
}

export function benchmark({ log } = {}) {
  const load = { orders: 1000, components: 8, graphNodes: 128, burst: 800 };
  const events = sampleEvents(load);
  const batchSize = 128;
  const engine = createProjections({ capacity: events.length, batchSize, log });
  check(engine.watermark().seq === 0, 'NONEMPTY_LOG');
  const timings = { material: [], order: [], report: [] };
  let batches = 0;
  function ingest(batch) {
    const reversed = batch.slice().reverse();
    const start = performance.now();
    engine.enqueue(reversed);
    let previous = engine.watermark().seq;
    while (engine.watermark().pending) {
      const { seq, applied } = engine.drain();
      check(applied > 0 && applied <= batchSize);
      batches++;
      for (let i = previous; i < seq; i++) {
        const { type, data } = events[i];
        if (type === 'material') check(engine.material(data.code).label === data.label);
        else if (type === 'order') check(engine.order(data.orderId).planned === data.quantity);
        else if (type === 'report') check(engine.order(data.orderId).actual === data.good);
        else continue;
        timings[type].push(performance.now() - start);
      }
      previous = seq;
    }
  }
  ingest(events.slice(0, -load.burst));
  ingest(events.slice(-load.burst));
  verifyJournal(engine.journal(), engine.watermark().head);
  const readiness = [],
    trace = [],
    history = [];
  const samples = 300;
  const bulk = 50;
  for (let n = 0; n < samples; n++) {
    const ids = Array.from({ length: bulk }, (_, i) => 'O' + ((n * 7 + i) % load.orders));
    let start = performance.now();
    const rows = engine.readiness(ids);
    readiness.push(performance.now() - start);
    check(
      rows.length === bulk &&
        rows.every((row) => row.status === 'ready' && row.items.length === load.components)
    );
    start = performance.now();
    const result = engine.trace('Q' + (n % load.graphNodes));
    trace.push(performance.now() - start);
    check(result.nodes.length === load.graphNodes && result.edges.length === load.graphNodes - 1);
    start = performance.now();
    const old = engine.order(ids[0], { at: events[events.length - load.burst - 1].at });
    history.push(performance.now() - start);
    check(old.actual === 0);
  }
  const metrics = {
    materialVisible: summarize(timings.material, 60000, 'max'),
    orderVisible: summarize(timings.order, 60000, 'max'),
    executionVisible: summarize(timings.report, 10000, 'max'),
    readinessBatch: summarize(readiness, 500, 'p95'),
    qualityTrace: summarize(trace, 500, 'p95'),
    orderSnapshot: summarize(history, 500, 'p95'),
  };
  return {
    scope: log ? 'local-synthetic-journal' : 'local-synthetic-in-memory',
    node: process.version,
    measuredAt: new Date().toISOString(),
    watermark: engine.watermark(),
    load: { ...load, events: events.length, batchSize, batches, bulk },
    units: 'ms',
    metrics,
    pass: Object.values(metrics).every((item) => item.pass),
  };
}

if (import.meta.main) {
  const result = benchmark();
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
}
