import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Only server-selected snapshots can be used as a shared review basis.
export async function architectureCatalog(key = 'main') {
  const path = { main: process.env.REVIEW_ARCHITECTURE_PATH, material: process.env.REVIEW_MATERIAL_ARCHITECTURE_PATH }[key];
  if (!['main', 'material'].includes(key) || !path) return null;
  const bytes = await readFile(path);
  const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  const digest = createHash('sha256').update('architecture-review-v1\0').update(bytes).digest('hex');
  return { data, digest, key };
}
