import { randomUUID } from 'node:crypto';
import { ReviewError, createInitialState } from './domain.mjs';
import { decodeReviewMaterial, decodeReviewState } from './store.mjs';

export const mysqlReviewSchema = [
  `CREATE TABLE state (
    id TINYINT PRIMARY KEY CHECK (id = 1), value LONGTEXT NOT NULL CHECK (JSON_VALID(value))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE materials (
    id VARCHAR(128) PRIMARY KEY, source_path TEXT NOT NULL, sha256 CHAR(64) NOT NULL, raw_text LONGTEXT NOT NULL,
    source_key BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(source_path,256))) STORED,
    UNIQUE KEY source_version (source_key,sha256)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE audit (
    sequence BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, id VARCHAR(128) NOT NULL UNIQUE,
    actor_id VARCHAR(128) NOT NULL, time VARCHAR(40) NOT NULL, operation VARCHAR(128) NOT NULL,
    detail LONGTEXT NOT NULL CHECK (JSON_VALID(detail))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  ...['materials', 'audit'].flatMap(table => ['UPDATE', 'DELETE'].map(operation =>
    `CREATE TRIGGER ${table}_no_${operation.toLowerCase()} BEFORE ${operation} ON ${table}
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Historical review records are immutable'`))
];

const unavailable = () => new ReviewError('评审库未准备，请核对隔离库与迁移结果', 'MYSQL_REVIEW_NOT_PREPARED', 503);

async function readState(db, lock = false) {
  const [state] = await db.execute(`SELECT value FROM state WHERE id=1${lock ? ' FOR UPDATE' : ''}`);
  if (!state[0]) throw unavailable();
  const [audit] = await db.execute('SELECT * FROM audit ORDER BY sequence');
  return decodeReviewState(state[0].value, audit);
}

async function readMaterial(db, id) {
  const [rows] = await db.execute('SELECT raw_text FROM materials WHERE id=?', [id]);
  return rows[0];
}

export async function createMysqlReviewStore(env = process.env) {
  const { createPool } = await import('mysql2/promise');
  const { REVIEW_MYSQL_HOST = '127.0.0.1', REVIEW_MYSQL_PORT, REVIEW_MYSQL_DATABASE, REVIEW_MYSQL_USER, REVIEW_MYSQL_PASSWORD } = env;
  const port = Number(REVIEW_MYSQL_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !REVIEW_MYSQL_DATABASE || !REVIEW_MYSQL_USER || !REVIEW_MYSQL_PASSWORD) {
    throw new ReviewError('请配置独立评审库连接', 'MYSQL_REVIEW_CONFIG_INVALID');
  }
  return new MysqlReviewStore(createPool({ host: REVIEW_MYSQL_HOST, port, database: REVIEW_MYSQL_DATABASE,
    user: REVIEW_MYSQL_USER, password: REVIEW_MYSQL_PASSWORD, charset: 'utf8mb4', connectionLimit: 4, queueLimit: 16,
    connectTimeout: 3000, supportBigNumbers: true, bigNumberStrings: true }));
}

export class MysqlReviewStore {
  storage = 'isolated-mysql';

  constructor(pool) {
    this.pool = pool;
  }

  async inTransaction(action, readOnly = false) {
    const db = await this.pool.getConnection();
    try {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      if (readOnly) await db.query('START TRANSACTION READ ONLY');
      else await db.beginTransaction();
      const result = await action(db);
      await db.commit();
      return result;
    } catch (error) {
      await db.rollback().catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  read() { return this.inTransaction(readState, true); }

  async material(id) { return decodeReviewMaterial(await readMaterial(this.pool, id)); }

  transaction(expectedRevision, actorId, operation, mutate, { materialId } = {}) {
    return this.inTransaction(async db => {
      // Take the single state lock before reading history or preparing side effects.
      const state = await readState(db, true);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== state.revision) {
        throw new ReviewError('记录已发生变化，请刷新后核对再提交；本次输入未写入', 'REVISION_CONFLICT', 409);
      }
      const pendingMaterials = [];
      const row = typeof materialId === 'string' ? await readMaterial(db, materialId) : undefined;
      const result = mutate(state, {
        material: id => decodeReviewMaterial(id === materialId ? row : undefined),
        putMaterial: record => pendingMaterials.push(record)
      }) || {};
      if (result.unchanged) return state;
      for (const record of pendingMaterials) {
        await db.execute('INSERT INTO materials (id,source_path,sha256,raw_text) VALUES (?,?,?,?)',
          [record.id, record.sourcePath, record.sha256, record.rawText]);
      }
      state.revision += 1;
      const { audit, ...persisted } = state;
      await db.execute('UPDATE state SET value=? WHERE id=1', [JSON.stringify(persisted)]);
      await db.execute('INSERT INTO audit (id,actor_id,time,operation,detail) VALUES (?,?,?,?,?)',
        [randomUUID(), actorId, new Date().toISOString(), operation, JSON.stringify(result.detail || {})]);
      return readState(db);
    });
  }

  close() { return this.pool.end(); }
}

export async function initializeMysqlReviewSchema(db, state = createInitialState()) {
  for (const sql of mysqlReviewSchema) await db.query(sql);
  const { audit, ...persisted } = state;
  await db.execute('INSERT INTO state (id,value) VALUES (1,?)', [JSON.stringify(persisted)]);
}
