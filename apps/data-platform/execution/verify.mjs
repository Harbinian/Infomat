import assert from 'node:assert/strict';
import { verifyDomain } from '../domains/verify.mjs';
import { createExecutionPilot } from './service.mjs';
import { sample } from './sample.mjs';

const { ledger, workshop, events, line, equipment, tooling, control } = sample();
const q = { ledger, workshop, line },
  eq = { ledger, workshop, kind: 'equipment', resourceId: equipment };
await verifyDomain({
  domain: 'execution',
  create: (root) => createExecutionPilot({ root, ledger, workshop }),
  core: ['model', 'service', 'inbox'],
  probe: { op: 'order', q },
  exercise: async ({ pilot, wire, benchmark }) => {
    const start = performance.now();
    const packets = [
      events.slice(0, 510).toReversed(),
      events.slice(511).toReversed(),
      [events[510], events[20], events[507]],
    ];
    for (const [i, rows] of packets.entries()) pilot.enqueue({ batch: 'E' + i, events: rows });
    const burst = pilot.queueState();
    assert.equal(burst.queued, 1018);
    assert.equal(pilot.drain().accepted, 510);
    const mid = await wire('order', q);
    assert.equal(mid.item.actual, '2.250000');
    assert.equal(mid.item.operation, 'FINAL');
    const assigned = await wire('resource', eq);
    assert.equal(assigned.item.line, line);
    assert.equal(assigned.item.operation, 'CUT');
    assert.equal(pilot.drain().pending, 505);
    assert.equal((await wire('order', q)).meta.mode, 'snapshot');
    const end = pilot.drain();
    assert.equal(end.duplicates, 2);
    assert.equal(end.pending, 0);
    assert.equal(pilot.queueState().queued, 0);
    const final = await wire('order', q);
    assert.equal(final.item.state, 'closed');
    assert.equal(final.item.position, 1016);
    assert.equal(final.item.actual, '7.250000');
    assert.equal(final.item.scrap, '0.125000');
    assert.deepEqual(
      final.item.reports.map((r) => r.operation),
      ['CUT', 'CUT', 'FINAL', 'FINAL']
    );
    assert.deepEqual(
      final.item.transfers.map((t) => [t.from, t.to]),
      [
        [null, 'CUT'],
        ['CUT', 'FINAL'],
        ['FINAL', null],
      ]
    );
    for (const params of [eq, { ledger, workshop, kind: 'tooling', resourceId: tooling }]) {
      const result = await wire('resource', params);
      assert.equal(result.item.line, null);
      assert.equal(result.item.operation, null);
      assert.equal(result.item.status, 'idle');
    }
    const visibleMs = performance.now() - start;
    assert.ok(visibleMs < 10000);
    const replay = pilot.replay({
      from: events[0].at,
      to: new Date(Date.parse(events.at(-1).at) + 1).toISOString(),
    });
    pilot.enqueue({ batch: 'retry', events: replay });
    assert.equal(pilot.drain().duplicates, 1016);
    assert.deepEqual((await wire('order', q)).item, final.item);
    const reconciled = pilot.check(control);
    const metrics = await benchmark('order', q, (data) => {
      assert.equal(data.meta.mode, 'current');
      assert.deepEqual(data.item, final.item);
    });
    return {
      metrics,
      visibleMs,
      burst,
      control,
      reconciled,
      duplicates: end.duplicates,
      replayed: replay.length,
      inbox: pilot.queueState(),
      mid: mid.item,
      final: final.item,
    };
  },
});
