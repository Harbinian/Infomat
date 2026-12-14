import { accessScope, canRead, check, envelope, hash } from './security.mjs';

function searchCriteria(actor, query) {
  const scope = accessScope(actor);
  const clauses = [],
    args = [],
    visible = [];
  if (!actor.tables.includes('*')) {
    clauses.push('table_id IN (' + actor.tables.map(() => '?').join() + ')');
    args.push(...actor.tables);
  }
  args.push(actor.id);
  if (scope.global) visible.push('TRUE');
  else {
    if (scope.department) {
      visible.push('department=?');
      args.push(actor.department);
    }
    if (scope.line) {
      visible.push('business_line=?');
      args.push(actor.line);
    }
    if (scope.owner) {
      visible.push('JSON_CONTAINS(owners,JSON_QUOTE(?))');
      args.push(actor.department);
    }
  }
  clauses.push("(applicant=? OR (state<>'DRAFT' AND (" + (visible.join(' OR ') || 'FALSE') + ')))');
  for (const [key, expr] of Object.entries({
    id: 'id=',
    table: 'table_id=',
    state: 'state=',
    reason: 'reason=',
    from: 'created_ms>=',
    to: 'created_ms<=',
    trace_id: 'trace_id=',
  })) {
    if (query[key] !== undefined) {
      clauses.push(expr + '?');
      args.push(query[key]);
    }
  }
  return { where: clauses.join(' AND '), args };
}

// Provisioning is external. Refuse a root, schema-wide, inherited or overprivileged runtime identity.
async function verifyGrants(pool) {
  const [rows] = await pool.query('SHOW GRANTS');
  const required = new Set(['tickets', 'audit_events', 'evidence_objects']);
  for (const row of rows) {
    const grant = Object.values(row)[0].replaceAll('`', '');
    if (/^GRANT USAGE ON \*\.\* TO /.test(grant) && !grant.includes('WITH GRANT OPTION')) continue;
    const [, privileges, table] = grant.match(/^GRANT ([A-Z, ]+) ON change_control\.(\w+) TO /) ?? [];
    const expected = table === 'tickets' ? 'INSERT,SELECT,UPDATE' : 'INSERT,SELECT';
    check(
      required.delete(table) &&
        privileges.split(', ').sort().join() === expected &&
        !grant.includes('WITH GRANT OPTION'),
      500,
      'UNSAFE_GRANTS'
    );
  }
  check(required.size === 0, 500, 'MISSING_GRANTS');
}

export async function createStore(config, key) {
  const { createPool } = await import('mysql2/promise');
  const pool = createPool({
    ...config,
    database: 'change_control',
    connectionLimit: 6,
    multipleStatements: false,
  });
  const { seal, open } = envelope(key);
  try {
    await verifyGrants(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const decode = (row) => JSON.parse(open(row.id, row.sealed));
  function repository(db) {
    return {
      async get(id, lock = false) {
        const [rows] = await db.execute(
          'SELECT id,sealed FROM tickets WHERE id=?' + (lock ? ' FOR UPDATE' : ''),
          [id]
        );
        check(rows.length, 404, 'NOT_FOUND');
        return decode(rows[0]);
      },
      async save(t, events) {
        const version = t.version;
        t.version++;
        t.updated_at = new Date(events.at(-1).at).toISOString();
        const columns = {
          trace_id: t.trace_id,
          parent_ticket_id: t.parent_ticket_id,
          version: t.version,
          state: t.state,
          applicant: t.applicant.id,
          department: t.applicant.department,
          business_line: t.applicant.line,
          owners: JSON.stringify(t.owners),
          table_id: t.payload.table,
          reason: t.payload.reason,
          created_ms: Date.parse(t.created_at),
          next_ms: t.delivery?.next ?? null,
          sealed: seal(t.id, Buffer.from(JSON.stringify(t))),
        };
        const fields = Object.keys(columns)
          .map((k) => k + '=?')
          .join();
        const values = Object.values(columns);
        if (version === 0) {
          try {
            await db.execute('INSERT INTO tickets SET id=?,' + fields, [t.id, ...values]);
          } catch (error) {
            check(error.code !== 'ER_DUP_ENTRY', 409, 'DUPLICATE_TRACE');
            throw error;
          }
        } else {
          const [result] = await db.execute('UPDATE tickets SET ' + fields + ' WHERE id=? AND version=?', [
            ...values,
            t.id,
            version,
          ]);
          check(result.affectedRows === 1, 409, 'STALE_TICKET');
        }
        await this.append(t, events);
      },
      async append(t, events) {
        await db.execute(
          'INSERT INTO audit_events (ticket_id,trace_id,kind,created_ms,operator_id,detail) VALUES ' +
            events.map(() => '(?,?,?,?,?,?)').join(),
          events.flatMap((e) => [
            t.id,
            t.trace_id,
            e.kind,
            Date.parse(e.at),
            e.operator_id,
            JSON.stringify(e.detail),
          ])
        );
      },
      async events(id) {
        const [rows] = await db.execute(
          'SELECT kind,created_ms,operator_id,detail FROM audit_events WHERE ticket_id=? ORDER BY seq',
          [id]
        );
        return rows.map(({ created_ms, ...e }) => ({ ...e, at: new Date(created_ms).toISOString() }));
      },
      async object(id, digest) {
        const [rows] = await db.execute(
          'SELECT sealed FROM evidence_objects WHERE uploader=? AND file_hash=?',
          [id, digest]
        );
        check(rows.length, 422, 'EVIDENCE_REQUIRED');
        const bytes = open(id + '/' + digest, rows[0].sealed);
        check(hash(bytes) === digest, 500, 'CORRUPT_EVIDENCE');
        return bytes;
      },
    };
  }
  async function transaction(fn) {
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      const result = await fn(repository(db));
      await db.commit();
      return result;
    } catch (error) {
      await db.rollback();
      throw error;
    } finally {
      db.release();
    }
  }
  return {
    ...repository(pool),
    transaction,
    close: () => pool.end(),
    async put(id, bytes) {
      const digest = hash(bytes);
      try {
        await pool.execute('INSERT INTO evidence_objects (uploader,file_hash,sealed) VALUES (?,?,?)', [
          id,
          digest,
          seal(id + '/' + digest, bytes),
        ]);
      } catch (error) {
        if (error.code !== 'ER_DUP_ENTRY') throw error;
        await repository(pool).object(id, digest);
      }
      return digest;
    },
    async inspect(expectedInstance) {
      const [[server]] = await pool.query(
        'SELECT @@server_uuid AS id, VERSION() AS version, @@max_allowed_packet AS packet'
      );
      check(!expectedInstance || server.id === expectedInstance, 500, 'WRONG_CONTROL_INSTANCE');
      check(/^8\.4\./.test(server.version) && server.packet >= 6 * 1024 * 1024, 500, 'INCOMPATIBLE_MYSQL');
      const [tables] = await pool.query(
        'SELECT TABLE_NAME,ENGINE FROM information_schema.tables WHERE table_schema=DATABASE()'
      );
      check(tables.length === 3 && tables.every((t) => t.ENGINE === 'InnoDB'), 500, 'INCOMPATIBLE_SCHEMA');
      await pool.query(
        'SELECT seq,ticket_id,trace_id,kind,created_ms,operator_id,detail FROM audit_events LIMIT 0'
      );
      const [tickets] = await pool.query(
        'SELECT id,trace_id,parent_ticket_id,version,state,applicant,department,business_line,' +
          'owners,table_id,reason,created_ms,next_ms,sealed FROM tickets ORDER BY created_ms DESC,id DESC LIMIT 1'
      );
      const [files] = await pool.query('SELECT uploader,file_hash,sealed FROM evidence_objects LIMIT 1');
      try {
        if (tickets.length) check(decode(tickets[0]).id === tickets[0].id);
        if (files.length) {
          const { uploader, file_hash, sealed } = files[0];
          check(hash(open(uploader + '/' + file_hash, sealed)) === file_hash);
        }
      } catch {
        check(false, 500, 'CONTROL_KEY_OR_DATA_MISMATCH');
      }
      const [counts] = await pool.query(
        "SELECT state, COUNT(*) AS n FROM tickets WHERE state IN ('APPROVED_QUEUED','EXECUTING') GROUP BY state"
      );
      const queue = Object.fromEntries(counts.map((r) => [r.state, r.n]));
      return {
        ticket_sample: tickets.length,
        object_sample: files.length,
        queued: queue.APPROVED_QUEUED ?? 0,
        executing: queue.EXECUTING ?? 0,
      };
    },
    async due(now, reconcileOnly = false) {
      const [rows] = await pool.execute(
        'SELECT id FROM tickets WHERE next_ms<=?' +
          (reconcileOnly ? " AND state='EXECUTING'" : '') +
          ' ORDER BY next_ms LIMIT 20',
        [now]
      );
      return rows.map((row) => row.id);
    },
    async search(actor, query, { offset, limit, actionable }) {
      const { where, args } = searchCriteria(actor, query);
      if (!actionable) {
        const [rows] = await pool.execute(
          'SELECT id,sealed FROM tickets WHERE ' +
            where +
            ' ORDER BY created_ms DESC,id DESC LIMIT ? OFFSET ?',
          [...args, String(limit), String(offset)]
        );
        const [[{ total }]] = await pool.execute(
          'SELECT COUNT(*) AS total FROM tickets WHERE ' + where,
          args
        );
        return { items: rows.map(decode).filter((t) => canRead(t, actor)), total };
      }
      // The inbox shares the domain decision, including signatory exclusions, with the write path.
      const items = [];
      let total = 0;
      for (let start = 0; ; start += 200) {
        const [rows] = await pool.execute(
          'SELECT id,sealed FROM tickets WHERE ' +
            where +
            " AND state IN ('PENDING_REVIEW','COMPLETED') ORDER BY created_ms DESC,id DESC LIMIT 200 OFFSET ?",
          [...args, String(start)]
        );
        for (const row of rows) {
          const t = decode(row);
          if (!canRead(t, actor) || !actionable(t)) continue;
          if (total >= offset && items.length < limit) items.push(t);
          total++;
        }
        if (rows.length < 200) return { items, total };
      }
    },
  };
}
