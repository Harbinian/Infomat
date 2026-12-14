// Run after --generate. Exercise the optional change API using only synthetic identities,
// a stub catalog and loopback HTTP. Do not open a database or start the delivery worker.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import * as checks from '../../artifacts/app-contracts/portal-changes.mjs';
import {
  getApiChangesCatalog_response200 as catalog,
  postApiChangesFiles_response503 as noUpload,
  postApiChangesTickets_response503 as noCreate,
} from '../../artifacts/app-contracts/portal-changes.mjs';
const app = new URL('../../apps/infomat-portal/changes/', import.meta.url);
const skip = existsSync(app) ? false : 'Optional change application is not in this checkout';
for (const mode of ['preview', 'drain', 'active']) {
  test('catalog, scoped choices and operation mode: ' + mode, { skip }, async (t) => {
    const { createControl } = await import(new URL('api.mjs', app));
    const tables = ['assigned', 'other'].map((id) => ({ id, fields: [{ enum_ref: id }] }));
    const options = [{ label: 'Synthetic choice', value: 'a' }];
    const gateway = {
      ttl: 30000,
      catalog: async () => ({
        version: '1',
        tables,
        reasons: options,
        enums: { assigned: options, other: options },
      }),
    };
    const actor = {
      id: 'fixture-id',
      department: 'fixture',
      line: 'test',
      roles: ['APPLICANT'],
      tables: ['assigned'],
      client_ip: '127.0.0.1',
    };
    const principal = { identify: async () => structuredClone(actor) };
    const ticket = {
      id: randomUUID(),
      trace_id: randomUUID(),
      version: 1,
      state: 'PENDING_REVIEW',
      stage: 'GM',
      workflow: 'legacy',
      applicant: actor,
      payload: {
        table: 'assigned',
        field: 'key',
        before_value: 'private-original',
        after_value: 'private-after',
      },
      files: {},
      rating: 'private-rating',
      owners: [],
    };
    const tx = {
      get: async (id) => {
        assert.equal(id, ticket.id);
        return structuredClone(ticket);
      },
      events: async () => [
        {
          kind: 'TRANSITION_EVENT',
          at: new Date(0).toISOString(),
          operator_id: 'synthetic-other',
          detail: { action: 'evaluate', inputs: { score: 'private-evidence' }, client_ip: '127.0.0.1' },
        },
      ],
    };
    const control = createControl({
      mode,
      store: { transaction: async (cb) => cb(tx) },
      gateway,
      principal,
      webhookSecret: randomBytes(32).toString('hex'),
    });
    const server = createServer((req, res) => control.handle(req, res, new URL(req.url, 'http://127.0.0.1')));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const get = (name, opts = {}) =>
      fetch('http://127.0.0.1:' + server.address().port + '/api/changes/' + name, {
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
        ...opts,
      });
    const response = await get('catalog');
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(catalog(data));
    assert.equal(data.mode, mode);
    assert.equal(data.can_create, mode === 'active');
    assert.deepEqual(data.tables, [tables[0]]);
    assert.deepEqual(data.enums, { assigned: options });
    assert.ok(!Object.hasOwn(data.actor, 'client_ip'));
    assert.ok(!catalog({ ...data, mode: 'unknown' }));
    assert.ok(!catalog({ ...data, actor }));
    assert.ok(!catalog({ ...data, enums: { assigned: [{ value: 1 }] } }));
    assert.ok(catalog({ ...data, version: '🚩'.repeat(256) }));
    assert.ok(!catalog({ ...data, version: '🚩'.repeat(257) }));
    if (mode !== 'active') assert.equal(catalog({ ...data, can_create: true }), false);
    const detail = await get('tickets/' + ticket.id);
    assert.equal(detail.status, 200);
    const view = await detail.json();
    assert.ok(checks.getApiChangesTicketsId_response200(view));
    assert.deepEqual(view.actions, []);
    assert.deepEqual(view.ticket.downloadable, []);
    assert.doesNotMatch(JSON.stringify(view), /127\.0\.0\.1|private-/);
    const deniedReceipt = await get('webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(deniedReceipt.status, mode === 'preview' ? 503 : 401);
    assert.ok(checks['postApiChangesWebhook_response' + deniedReceipt.status](await deniedReceipt.json()));
    const invalidPage = await get('records?table=assigned&page=0&size=101');
    assert.equal(invalidPage.status, 422);
    assert.ok(checks.getApiChangesRecords_response422(await invalidPage.json()));
    actor.roles = ['AUDITOR'];
    const review = await (await get('catalog')).json();
    assert.ok(catalog(review));
    assert.equal(review.can_create, false);
    const refused = await get('records?table=assigned');
    assert.equal(refused.status, 403);
    assert.ok(checks.getApiChangesRecords_response403(await refused.json()));
    actor.roles = ['APPLICANT'];
    if (mode === 'active') return;
    for (const [path, check] of [
      ['tickets', noCreate],
      ['files', noUpload],
    ]) {
      const denied = await get(path, {
        method: 'POST',
        headers: {
          'x-change-request': '1',
          'content-type': path === 'files' ? 'application/octet-stream' : 'application/json',
        },
        body: '{}',
      });
      const error = await denied.json();
      assert.equal(denied.status, 503);
      assert.ok(check(error));
      assert.equal(error.error, 'CHANGE_READ_ONLY');
    }
  });
}
test('client validation rejects invalid changes, evidence paths, paging and incomplete callback headers', () => {
  const digest = 'a'.repeat(64),
    id = randomUUID();
  const headers = { 'X-Trace-Id': id };
  assert.equal(checks.postApiChangesWebhook_header(headers), false);
  assert.ok(
    checks.postApiChangesWebhook_header({
      ...headers,
      'X-Change-Timestamp': '1'.repeat(13),
      'X-Change-Signature': digest,
    })
  );
  assert.ok(checks.getApiChangesTicketsIdFilesDigest_path({ id, digest }));
  assert.equal(checks.getApiChangesTicketsIdFilesDigest_path({ id: 'foo', digest: 'bad' }), false);
  assert.ok(checks.getApiChangesRecords_query({ table: 'assigned', page: '1', size: '100' }));
  assert.equal(checks.getApiChangesRecords_query({ table: 'assigned', page: '0', size: '101' }), false);
  const body = {
    table: 'assigned',
    field: 'key',
    record_id: 'r1',
    after_value: 'b',
    reason: 'OTHER',
    snapshot_token: 'synthetic',
    inputs: { controlled: true, verified: true, risk: '4', urgency: 'NORMAL', evidence: digest },
    file_hash: digest,
  };
  assert.ok(checks.postApiChangesTickets_request(body));
  assert.equal(checks.postApiChangesTickets_request({ ...body, inputs: {} }), false);
  assert.equal(checks.postApiChangesTickets_request({ ...body, file_hash: null }), false);
  assert.equal(checks.postApiChangesTicketsIdSubmit_request({ version: 1, extra: true }), false);
  assert.equal(
    checks.postApiChangesTicketsIdDecide_request({ version: 1, action: 'release', inputs: {} }),
    false
  );
  assert.equal(
    checks.getApiChangesTicketsId_response200({ ticket: {}, events: [null], actions: [null] }),
    false
  );
});
