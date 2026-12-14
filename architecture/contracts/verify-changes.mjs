// Synthetic state, evidence, catalog and signed callbacks. Never start a worker.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createExchangeCheck } from './verify-exchange.mjs';
const root = new URL('../../apps/infomat-portal/changes/', import.meta.url);
if (!existsSync(root)) console.log('schemaOnly portal-changes (optional directory absent)');
else await run();
async function run() {
  const { createControl } = await import(new URL('api.mjs', root));
  const { check, hash, mac } = await import(new URL('security.mjs', root));
  const exchange = await createExchangeCheck('portal-changes');
  const tickets = new Map(),
    events = new Map(),
    files = new Map();
  const tx = {
    get(id) {
      check(tickets.has(id), 404, 'NOT_FOUND');
      return structuredClone(tickets.get(id));
    },
    events: (id) => structuredClone(events.get(id) ?? []),
    append(t, items) {
      events.set(t.id, [...this.events(t.id), ...structuredClone(items)]);
    },
    save(t, items) {
      t.version++;
      tickets.set(t.id, structuredClone(t));
      this.append(t, items);
    },
    object(owner, key) {
      const file = files.get(owner + key);
      check(file, 404, 'NOT_FOUND');
      return file;
    },
  };
  const store = {
    transaction: (fn) => fn(tx),
    put(owner, data) {
      const key = hash(data);
      files.set(owner + key, data);
      return key;
    },
    search() {
      return { items: [...tickets.values()], total: tickets.size };
    },
  };
  const applicant = { id: 'fixture', roles: ['APPLICANT'], department: 'A', line: 'F', tables: ['sample'] };
  let actor = applicant,
    authStatus = 200,
    paused = false;
  const principal = {
    identify() {
      check(authStatus === 200, authStatus, 'UNAVAILABLE');
      return structuredClone(actor);
    },
  };
  const gateway = {
    ttl: 30000,
    async catalog() {
      return {
        version: '1',
        tables: [{ id: 'sample', owners: ['A'], fields: [{ id: 'qty', data_type: 'integer' }] }],
        reasons: [{ value: 'TEST', label: 'Fixture' }],
        enums: {},
      };
    },
    cached: () => ({ total: 1, items: [{ record_id: 'a', label: 'A' }] }),
    snapshot: () => ({ record_id: 'a', row_version: '1', values: { qty: 1 }, snapshot_token: 'sample' }),
    original(_actor, body) {
      check(body.snapshot_token === 'sample', 409, 'STALE_SNAPSHOT');
      return { before_value: 1, row_version: '1' };
    },
    invalidate() {},
  };
  const webhookSecret = randomBytes(32).toString('hex');
  const controls = ['active', 'preview'].map((mode) =>
    createControl({ store, gateway, principal, webhookSecret, mode })
  );
  const server = createServer((req, res) =>
    controls[Number(paused)].handle(req, res, new URL(req.url, 'http://127.0.0.1'))
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    async function call(path, input, status = 200) {
      const headers = { 'X-Change-Request': '1' };
      const file = path === 'files',
        hook = path === 'webhook';
      const method = input === undefined ? 'GET' : 'POST';
      let body,
        invalid = '';
      if (method === 'POST') {
        headers['Content-Type'] = file ? 'application/octet-stream' : 'application/json';
        body = file ? input : JSON.stringify(input);
        if (status === 400) {
          body = '{';
          invalid = 'json';
        }
        if (status === 415) {
          headers['Content-Type'] = 'text/plain';
          invalid = 'media';
        }
        if (status === 413) body = file ? Buffer.alloc(5242881) : body.padEnd(hook ? 16385 : 262145);
        if (hook) {
          const stamp = String(Date.now());
          headers['X-Trace-Id'] = input.trace_id;
          headers['X-Change-Timestamp'] = stamp;
          headers['X-Change-Signature'] = mac(
            webhookSecret,
            stamp + '.' + body + (status === 401 ? 'bad' : '')
          );
        }
      }
      if (status === 422 && !hook) headers['X-Trace-Id'] = 'invalid';
      if (status === 403) headers['Sec-Fetch-Site'] = 'cross-site';
      if (!hook && [401, 503].includes(status)) authStatus = status;
      paused = hook && status === 503;
      const req = new Request('http://127.0.0.1:' + server.address().port + '/api/changes/' + path, {
        method,
        body,
        headers,
        redirect: 'error',
      });
      const res = await fetch(req.clone()).catch((e) => {
        throw Error(path + ' ' + status, { cause: e });
      });
      authStatus = 200;
      paused = false;
      assert.equal(res.status, status, path + ' expected ' + status + ' received ' + res.status);
      await exchange.verify(req, res, { invalid });
      if (res.headers.get('content-type').includes('json')) return res.json();
      return res.text();
    }
    const file = Buffer.from('fixture');
    const { file_hash: evidence } = await call('files', file);
    const snapshot = 'snapshot?table=sample&record_id=a',
      records = 'records?table=sample';
    const { snapshot_token } = await call(snapshot);
    await call(records);
    await call('catalog');
    const draft = {
      table: 'sample',
      field: 'qty',
      record_id: 'a',
      after_value: 2,
      reason: 'TEST',
      snapshot_token,
      inputs: { controlled: true, verified: true, risk: '1', urgency: 'NORMAL', evidence },
    };
    const first = (await call('tickets', draft)).ticket;
    const path = 'tickets/' + first.id;
    const edit = { ...draft, after_value: 3, version: first.version };
    const second = (await call(path + '/edit', edit)).ticket;
    const submit = { version: second.version };
    const review = (await call(path + '/submit', submit)).ticket;
    const attachment = path + '/files/' + evidence;
    assert.equal(await call(attachment), file.toString());
    actor = { ...applicant, id: 'reviewer', roles: ['DIGITAL'], department: '数字工程室' };
    const receipt = await call('files', Buffer.from('reply'));
    const decide = {
      action: 'reject',
      version: review.version,
      inputs: { reason: 'INCOMPLETE', evidence: receipt.file_hash },
    };
    const rejected = (await call(path + '/decide', decide)).ticket;
    assert.equal(rejected.state, 'REJECTED');
    actor = applicant;
    const clone = { version: rejected.version };
    assert.equal((await call(path + '/clone', clone)).ticket.parent_ticket_id, first.id);
    assert.equal((await call('tickets')).total, 2);
    assert((await call('export')).includes(first.id));
    assert((await call(path)).events.length >= 5);
    const missing = randomUUID();
    for (const [route, input] of [
      ['catalog'],
      [records],
      [snapshot],
      ['tickets'],
      ['export'],
      [path],
      [attachment],
      ['files', file],
      ['tickets', draft],
      [path + '/edit', edit],
      [path + '/submit', submit],
      [path + '/decide', decide],
      [path + '/clone', clone],
    ]) {
      for (const code of [401, 403, 422, 503]) await call(route, input, code);
      if (route.startsWith(path)) await call(route.replace(first.id, missing), input, 404);
      if (input) {
        for (const code of [413, 415]) await call(route, input, code);
        if (route !== 'files') {
          await call(route, input, 400);
          await call(
            route,
            route === 'tickets' ? { ...draft, snapshot_token: 'stale' } : { ...input, version: 0 },
            409
          );
        }
      }
    }
    const id = randomUUID(),
      trace = randomUUID();
    const data = {
      ticket_id: id,
      trace_id: trace,
      status: 'FAILED_CONFLICT',
      affected_rows: 0,
      row_version: '2',
      executed_at: Date.now(),
      idempotency_key: id + '.1',
    };
    tickets.set(id, {
      id,
      trace_id: trace,
      version: 1,
      state: 'EXECUTING',
      delivery: { key: data.idempotency_key },
    });
    for (const code of [400, 401, 413, 415, 503]) await call('webhook', data, code);
    await call('webhook', { ...data, ticket_id: missing }, 404);
    await call('webhook', { ...data, ticket_id: 'invalid' }, 422);
    await call('webhook', { ...data, idempotency_key: 'stale' }, 409);
    await call('webhook', data);
    await call('webhook', data);
    assert.equal(tx.get(id).version, 2);
    exchange.report();
  } finally {
    server.close();
  }
}
