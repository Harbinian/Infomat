// Each commit is a fully flushed file. Hard linking publishes it without replacing a concurrent writer.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../catalog.mjs';

const filename = (n) => String(n).padStart(12, '0') + '.json';
export function openLedger(dir, expectedHead) {
  mkdirSync(dir, { recursive: true });
  const entries = [];
  let head = null;
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .sort()) {
    const { checksum, ...body } = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (
      name !== filename(entries.length + 1) ||
      body.previous !== head ||
      digest(JSON.stringify(body)) !== checksum
    )
      throw new Error('事件批次内容或前后顺序不符。');
    head = checksum;
    entries.push(body.record);
  }
  if (expectedHead !== undefined && head !== expectedHead) throw new Error('事件批次与外部检查点不符。');
  function append(record) {
    const body = { previous: head, record: JSON.parse(JSON.stringify(record)) };
    const checksum = digest(JSON.stringify(body));
    const stage = join(dir, randomUUID() + '.pending');
    writeFileSync(stage, JSON.stringify({ ...body, checksum }), { flag: 'wx', mode: 0o600, flush: true });
    try {
      linkSync(stage, join(dir, filename(entries.length + 1)));
    } finally {
      try {
        unlinkSync(stage);
      } catch {
        /* unpublished files never participate in reads */
      }
    }
    entries.push(body.record);
    head = checksum;
    return head;
  }
  return { append, head: () => head, records: () => structuredClone(entries) };
}
