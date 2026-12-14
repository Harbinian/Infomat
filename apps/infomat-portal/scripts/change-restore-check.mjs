// Stdin-only stage of the offline rehearsal. Compare an independent restore with the synthetic source.
// No DDL/DML and no application worker here. The second account only reads the restored schema.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { envelope, hash } from './changes/security.mjs';

const verify = (value) => {
  if (!value) throw Error('RESTORE_FAILED');
};
const config = {
  host: 'localhost',
  port: 3306,
  connectTimeout: 5000,
  ssl: { ca: readFileSync('/ephemeral/db-ca.pem'), rejectUnauthorized: true, verifyIdentity: true },
};
let source, restored;
async function compare() {
  source = await createConnection({
    ...config,
    user: 'change_app',
    password: process.env.SANDBOX_PASSWORD,
    database: 'change_control',
  });
  restored = await createConnection({
    ...config,
    user: 'restore_reader',
    password: process.env.RESTORE_PASSWORD,
    database: 'change_restore_check',
  });
  const mirror = async (query) => {
    const [original] = await source.query(query);
    const [copy] = await restored.query(query);
    verify(copy.length > 0 && isDeepStrictEqual(original, copy));
    return copy;
  };
  const rows = await mirror('SELECT * FROM tickets ORDER BY id');
  const events = await mirror('SELECT * FROM audit_events ORDER BY seq');
  const files = await mirror('SELECT * FROM evidence_objects ORDER BY uploader,file_hash');
  verify(rows.length === 1 && new Set(events.map((row) => row.kind)).size === 4);
  const { open } = envelope(Buffer.from(process.env.SANDBOX_KEY, 'hex'));
  const [row] = rows;
  const ticket = JSON.parse(open(row.id, row.sealed));
  verify(
    ticket.id === row.id &&
      ticket.trace_id === row.trace_id &&
      ticket.state === 'COMPLETED' &&
      ticket.stage === 'VERIFY'
  );
  verify(
    ticket.workflow === 'APPLICANT_DIGITAL_GM_V1' &&
      ticket.assessor_id === 'DIGITAL' &&
      ticket.authorizer_id === 'GM'
  );
  verify(events.some((e) => e.kind === 'TICKET_SNAPSHOT' && e.detail.workflow === ticket.workflow));
  const approval = events.filter((e) => e.detail.from_state === 'PENDING_REVIEW');
  verify(
    isDeepStrictEqual(
      approval.map((e) => [e.operator_id, e.detail.action]),
      [
        ['DIGITAL', 'assess'],
        ['GM', 'approve'],
      ]
    )
  );
  verify(
    ticket.delivery.next === null &&
      ticket.receipt.affected_rows === 1 &&
      ticket.receipt.ticket_id === ticket.id
  );
  verify(events.every((e) => e.ticket_id === row.id && e.trace_id === row.trace_id));
  verify(events.some((e) => isDeepStrictEqual(e.detail.webhook, ticket.receipt)));
  for (const { uploader, file_hash, sealed } of files) {
    verify(hash(open(uploader + '/' + file_hash, sealed)) === file_hash);
  }
  verify(
    Object.entries(ticket.files).every(([digest, actor]) =>
      files.some((f) => f.uploader === actor && f.file_hash === digest)
    )
  );
  let failed = false;
  try {
    envelope(randomBytes(32)).open(row.id, row.sealed);
  } catch {
    failed = true;
  }
  verify(failed);
  return {
    scope: 'fresh_schema_same_ephemeral_instance',
    identical_rows: true,
    tickets: rows.length,
    evidence_objects: files.length,
    audit_events: events.length,
    route_verified: true,
    receipt_verified: true,
    wrong_key_rejected: true,
  };
}

try {
  console.log(JSON.stringify(await compare()));
} catch {
  process.stderr.write('REHEARSAL_FAILED RESTORE_COMPARE\n');
  process.exitCode = 1;
} finally {
  await restored?.end();
  await source?.end();
}
