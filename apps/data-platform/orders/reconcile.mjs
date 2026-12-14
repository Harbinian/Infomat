import { scheduleReconciliation } from '../inventory/reconcile.mjs';
import { check, quantity, symbol, text } from '../projections/cdm.mjs';
import { hash } from '../projections/journal.mjs';
import { toScaled } from './book.mjs';

// Keep scope names out of the audit record. Amounts are integers in millionths of that unit.
export const scopeKey = (ledger, unit) => hash([ledger, unit]).slice(0, 40);

function summarize(groups, rows, unmatched) {
  check(quantity(rows) && quantity(unmatched) && unmatched <= rows, 'SCOPE');
  const totals = { unmatched };
  let counted = 0;
  for (const { ledger, unit, rows, planned, actual } of groups) {
    const key = scopeKey(ledger, unit);
    check(
      symbol(ledger) &&
        text(unit, 64) &&
        quantity(rows) &&
        quantity(planned) &&
        quantity(actual) &&
        !Object.hasOwn(totals, 'rows' + key),
      'GROUP'
    );
    totals['rows' + key] = rows;
    totals['planned' + key] = planned;
    totals['actual' + key] = actual;
    counted += rows;
  }
  check(counted + unmatched === rows, 'DENOMINATOR');
  return { rows, totals };
}

export function orderChecks({ feed, summary, report, intervalMs }) {
  let boundary;
  return scheduleReconciliation({
    report,
    intervalMs,
    source: async (context) => {
      const expected = await summary(context);
      boundary = expected.position;
      const groups = expected.groups.map((g) => ({
        ...g,
        planned: toScaled(g.planned),
        actual: toScaled(g.actual),
      }));
      return summarize(groups, expected.rows, expected.unmatched);
    },
    read: () => {
      const view = feed.read();
      check(
        view?.mode === 'current' && view.position === boundary && !feed.deadLetters().length,
        'WATERMARK'
      );
      const rows = view.rows(),
        groups = new Map();
      for (const row of rows) {
        const { ledger, unit } = row,
          key = scopeKey(ledger, unit);
        const g = groups.get(key) ?? { ledger, unit, rows: 0, planned: 0, actual: 0 };
        g.rows++;
        g.planned += toScaled(row.planned);
        g.actual += toScaled(row.actual);
        groups.set(key, g);
      }
      return summarize(groups.values(), rows.length, 0);
    },
  });
}
