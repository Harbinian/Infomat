import { verifyJournal } from './gateway.mjs';
import { HubError, isDigest } from './catalog.mjs';
import { explain } from './pipeline.mjs';
import { join } from 'node:path';

const applications = (events) => [...new Set(events.map((e) => e.app))].sort();

// Only successful queries are evidence of a read. A permitted field might never be requested.
export function usage(release, directory, journal, head) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.ndjson$/.test(journal) || !isDigest(head))
    throw new HubError('请指定审计文件名和独立保存的尾部摘要。');
  const log = verifyJournal(join(directory, journal), head);
  if (log.some((e) => e.revision !== release.revision)) throw new HubError('调用记录不属于该供数版本。');
  const reads = log.filter((e) => e.route === 'query' && e.status === 200);
  const views = [];
  for (const view of release.models.ads) {
    const calls = reads.filter((e) => e.view === view.id);
    if (!calls.length) continue;
    const columns = [];
    for (const name of new Set(calls.flatMap((e) => e.columns))) {
      const selected = calls.filter((e) => e.columns.includes(name));
      const { steps, fields } = explain(release, view.id, name);
      columns.push({
        name,
        apps: applications(selected),
        maskedFor: applications(selected.filter((e) => e.masked.includes(name))),
        steps,
        fields: fields.filter((f) => f.role === 'value'),
      });
    }
    views.push({
      id: view.id,
      apps: applications(calls),
      calls: calls.length,
      columns,
      bytes: calls.reduce((n, e) => n + e.bytes, 0),
      rows: calls.reduce((n, e) => n + e.rows, 0),
    });
  }
  if (views.reduce((n, v) => n + v.calls, 0) !== reads.length) throw new HubError('审计视图与供数版本不符。');
  return {
    revision: release.revision,
    version: release.version,
    endpoint: '/api/v1/query',
    journal,
    head,
    reads: reads.length,
    apps: applications(reads),
    views,
  };
}
