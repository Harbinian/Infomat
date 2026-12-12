// Starts the paired loopback-only responsibility preview. The first start copies
// the November 25 backup as bytes; future starts keep this preview's own records.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { configureMap } from './config.mjs';

const artifacts = fileURLToPath(new URL('../../artifacts/', import.meta.url));
const source = join(artifacts, 'data-lineage-review-service/master-data-release-20261125/backup/review-before-field-master-data.sqlite');
const expected = 'c44e7bcf87f7029c1b01abe488ad183774b6b4a1d474b97bf0de1ed390ea756b';
const dataDir = join(artifacts, 'data-map-service/matrix-candidate-data');
const database = join(dataDir, 'review.sqlite');

function checkExisting() {
  const metadata = JSON.parse(readFileSync(join(dataDir, 'seed.json'), 'utf8'));
  if (metadata.sourceSha256 !== expected || !statSync(database).isFile()) {
    throw new Error('职责预览目录的来源标记与归档不符，请核对该目录。');
  }
}

function preparePreview() {
  if (existsSync(dataDir)) return checkExisting();
  const wal = source + '-wal';
  if (existsSync(wal) && statSync(wal).size !== 0) throw new Error('归档存在未合并的 WAL，请核对归档版本。');
  mkdirSync(dirname(dataDir), { recursive: true });
  const staging = mkdtempSync(join(dirname(dataDir), 'matrix-candidate-seed-'));
  try {
    const copy = join(staging, 'review.sqlite');
    copyFileSync(source, copy, constants.COPYFILE_EXCL);
    const digest = createHash('sha256').update(readFileSync(copy)).digest('hex');
    if (digest !== expected) throw new Error('职责预览的初始数据库与指定备份摘要不符。');
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('职责预览初始数据库未通过完整性检查。');
      }
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM review_events').get();
      writeFileSync(join(staging, 'seed.json'), JSON.stringify({ sourceSha256: digest, reviewEvents: count }, null, 2));
    } finally {
      db.close();
    }
    try {
      renameSync(staging, dataDir);
    } catch (error) {
      if (!existsSync(dataDir)) throw error;
      checkExisting();
    }
  } finally {
    if (existsSync(staging)) {
      for (const name of ['review.sqlite','review.sqlite-wal','review.sqlite-shm','seed.json']) {
        if (existsSync(join(staging, name))) unlinkSync(join(staging, name));
      }
      rmdirSync(staging);
    }
  }
}

process.env.DATA_MAP_MATRIX_PORT ||= '19992';
const { matrixPort, port } = configureMap();
preparePreview();
Object.assign(process.env, {
  REVIEW_DATA_DIR: dataDir, REVIEW_RESPONSIBILITY_ONLY: '1', REVIEW_HOST_PORT: String(matrixPort),
  REVIEW_DATA_MAP_PORT: String(port), REVIEW_PREVIEW_PORT: String(matrixPort),
});
const [{ handleReviewRequest, reviewContextForMap }, { handleReviewPage }] = await Promise.all([
  import('../data-lineage-review-service/server.mjs'), import('../data-lineage-review-service/web.mjs'),
]);
const server = http.createServer((request, response) => {
  if (request.url?.startsWith('/api/')) return handleReviewRequest(request, response);
  return handleReviewPage(request, response);
});
server.listen(matrixPort, '127.0.0.1', () => console.log('职责评审候选 http://127.0.0.1:' + matrixPort + '/matrix'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => reviewContextForMap.store.close()));
}
