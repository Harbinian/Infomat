import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export async function readCheckReport(folder, invalid) {
  const report = JSON.parse(await readFile(join(folder, 'review.json'), 'utf8'));
  const path = join(folder, 'rows.ndjson');
  // Verify the original bytes before parsing, even when the rows are malformed.
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== report.rows?.sha256) invalid();

  const rows = [];
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (line) rows.push(JSON.parse(line));
  }
  return { report, rows };
}
