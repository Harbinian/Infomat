import assert from 'node:assert/strict';
import { verifyDomain } from '../domains/verify.mjs';
import { createKittingPilot } from './service.mjs';
import { sample } from './sample.mjs';

const { ledger, warehouse, lines, events, control } = sample();
const one = { ledger, warehouse, line: lines[0] },
  batch = { ledger, warehouse, lines: lines.join(',') };
await verifyDomain({
  domain: 'kitting',
  create: (root) => createKittingPilot({ root, ledger, warehouse }),
  probe: { op: 'line', q: one },
  exercise: async ({ pilot, wire, benchmark }) => {
    const initial = pilot.commit({ batch: 'initial', events: events.toReversed() });
    assert.equal(initial.position, control.position);
    assert.equal((await wire('line', one)).item.status, 'ready');
    const result = await wire('batch', batch);
    assert.deepEqual(
      result.items.map((i) => i.line),
      lines
    );
    assert.equal(result.items[49].items[0].reserved, '2.000000');
    assert.equal(result.items[49].items[0].short, '8.000000');
    assert.equal(result.items.filter((i) => i.status === 'ready').length, 30);
    assert.equal(result.items.filter((i) => i.status === 'short').length, 20);
    const replay = pilot.commit({ batch: 'repeat', events: pilot.replay({ batch: 'initial' }) });
    assert.equal(replay.duplicates, events.length);
    assert.equal(replay.revision, initial.revision);
    const expired = {
      ...events.at(-1),
      id: 'remove',
      seq: 55,
      type: 'invalidate',
      data: { code: '0002', kind: 'inventory' },
    };
    pilot.commit({ batch: 'expire', events: [expired] });
    const unknown = (await wire('line', one)).item;
    assert.equal(unknown.status, 'unknown');
    assert.equal(unknown.items[0].short, null);
    assert.equal(pilot.check({ ...control, position: 55 }).pass, false);
    pilot.commit({
      batch: 'restore',
      events: [{ ...events.at(-3), id: 'restore', seq: 56, at: expired.at }],
    });
    const reconciled = pilot.check({ ...control, position: 56 });
    const metrics = await benchmark('batch', batch, (body) => {
      assert.equal(body.meta.mode, 'current');
      assert.equal(body.items.length, 50);
      assert.ok(
        body.items.every(
          (i, n) => i.position === 56 && i.line === lines[n] && i.status === (n < 30 ? 'ready' : 'short')
        )
      );
    });
    return { metrics, reconciled, control, ready: 30, short: 20, repeated: replay.duplicates, unknown };
  },
});
