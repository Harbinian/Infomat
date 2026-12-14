import assert from 'node:assert/strict';
import { verifyDomain } from '../domains/verify.mjs';
import { createTracePilot } from './service.mjs';
import { sample } from './sample.mjs';

const { ledger, workshop, events, serial, batch, supplierId, expected, control } = sample({ extraLots: 128 });
const scope = { ledger, workshop },
  q = { ...scope, serial };
const affected = (items) =>
  [
    ...new Set(
      items
        .flatMap((t) => t.nodes)
        .filter((n) => n.kind === 'finished')
        .map((n) => n.details.serial)
    ),
  ].sort();
await verifyDomain({
  domain: 'traceability',
  create: (root) => createTracePilot({ root, ...scope }),
  probe: { op: 'serial', q },
  exercise: async ({ pilot, wire, benchmark }) => {
    const initial = events.slice(0, -2);
    pilot.commit({ batch: 'first', events: initial.toReversed() });
    const before = (await wire('serial', q)).items[0];
    assert.equal(before.inspections.length, 1);
    assert.equal(before.inspections[0].outcome, 'fail');
    const tail = events.slice(-2);
    pilot.commit({ batch: 'correction', events: tail });
    const after = (await wire('serial', q)).items[0];
    assert.deepEqual(
      after.nodes.map((n) => n.nodeId),
      expected.upstream
    );
    assert.equal(new Set(after.nodes.map((n) => n.nodeId)).size, 135);
    const [original, correction] = after.inspections;
    assert.deepEqual(original, before.inspections[0]);
    assert.equal(correction.corrects, original.inspectionId);
    assert.equal(correction.outcome, 'pass');
    assert.ok(correction.reason);
    const op = after.nodes.find((n) => n.nodeId === original.nodeId);
    assert.equal(op.details.equipmentId, original.equipmentId);
    assert.ok(op.details.parameters.length && op.details.personId && op.details.toolingId);
    const byBatch = (await wire('batch', { ...scope, batch })).items;
    const bySupplier = (await wire('supplier', { ...scope, supplierId })).items;
    assert.equal(byBatch.length, 2);
    assert.equal(new Set(byBatch.map((b) => b.root)).size, 2);
    assert.deepEqual(affected(byBatch), expected.byBatch);
    assert.deepEqual(affected(bySupplier), expected.bySupplier);
    assert.ok(byBatch.every((b) => b.direction === 'both'));
    assert.ok(bySupplier.every((b) => b.direction === 'downstream'));
    const duplicate = pilot.commit({ batch: 'retry', events: pilot.replay({ batch: 'correction' }) });
    assert.equal(duplicate.duplicates, 2);
    const reconciled = pilot.check(control);
    const upstream = await benchmark(
      'serial',
      q,
      (body) => {
        assert.equal(body.meta.mode, 'current');
        assert.deepEqual(
          body.items[0].nodes.map((n) => n.nodeId),
          expected.upstream
        );
        assert.equal(body.items[0].inspections.length, 2);
      },
      4,
      30
    );
    const downstream = await benchmark(
      'supplier',
      { ...scope, supplierId },
      (body) => {
        assert.equal(body.meta.mode, 'current');
        assert.deepEqual(affected(body.items), expected.bySupplier);
      },
      4,
      30
    );
    return {
      metrics: { upstream, downstream },
      control,
      reconciled,
      inspections: after.inspections,
      roots: byBatch.map((b) => b.root),
      fromBatch: affected(byBatch),
      fromSupplier: affected(bySupplier),
      ancestorsIncludingSelf: after.nodes.length,
      duplicateCorrections: duplicate.duplicates,
    };
  },
});
