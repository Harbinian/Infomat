// node apps/process-review-service/verify-workspace.mjs [--contracts]
// Exercise the HTTP handlers with synthetic materials and an isolated SQLite store.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createExchangeCheck } from '../../architecture/contracts/verify-exchange.mjs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './server.mjs';
import { initialSection, previousSnapshots, workspaceSection } from './public/workspace.js';

const checks = process.argv.includes('--contracts')
  ? await createExchangeCheck('process-joint-review')
  : null;
const root = fileURLToPath(new URL('../../artifacts/review-workspace/', import.meta.url));
await mkdir(root, { recursive: true });
const dataDir = await mkdtemp(path.join(root, 'fixture-'));
const support = '{\n  "fixture": "only the supplied bytes are authoritative"\n}\n';
const sha = createHash('sha256').update(support).digest('hex');
const reviewContext = {
  supporting: new Map([[sha, { rawText: support }]]),
  bySha: new Map(),
};
const service = createApp({ dataDir, reviewContext, reviewRound: null, frontendRoot: null });
const server = createServer(service.handler);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
try {
  const original = await (await fetch(origin + '/')).text();
  for (const [path, tab, area] of [
    ['/', 'overview', 'overview'],
    ['/review-home', 'overview', 'overview'],
    ['/review-home?view=feedback', 'feedback', 'overview'],
    ['/review-home?view=opinions', 'opinions', 'overview'],
    ['/materials', 'materials', 'materials'],
    ['/materials?view=history', 'history', 'materials'],
    ['/intake', 'intake', 'intake'],
  ]) {
    assert.equal(initialSection(new URL(path, origin)), tab);
    assert.equal(workspaceSection(tab), area);
    const page = await fetch(origin + path);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), original, path + ' must preserve the workspace entry');
    assert.match(original, /foundation\/tokens\.css/);
  }
  async function api(path, session, body, status = 200, invalid) {
    const method = body === undefined ? 'GET' : 'POST';
    const request = new Request(origin + '/api/' + path, {
      redirect: 'error',
      method,
      headers: {
        Origin: origin,
        'Content-Type': invalid === 'media' ? 'text/plain' : 'application/json',
        Cookie: session?.cookie ?? '',
        'X-Review-CSRF': session?.token ?? '',
      },
      body: JSON.stringify(body),
    });
    const response = await fetch(request.clone());
    assert.equal(response.status, status, path);
    await checks?.verify(request, response, { invalid });
    if (path.startsWith('intake/') && response.ok) {
      assert.match(response.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
      assert.equal(
        response.headers.get('content-type').split(';')[0],
        path === 'intake/download' ? 'application/zip' : 'application/json'
      );
      return Buffer.from(await response.arrayBuffer());
    }
    if (path === 'export' && status === 200)
      assert.match(
        response.headers.get('content-disposition'),
        /attachment; filename="process-review-local-export.json"/
      );
    if (path.startsWith('review-support/') && response.ok) {
      assert.match(response.headers.get('content-disposition'), /attachment/);
      assert.equal(await response.clone().text(), support);
    }
    const result = await response.json();
    if (['session', 'health'].includes(path) && response.ok)
      assert.equal(result.intakeContract, 'department-facts-draft-1');
    if (['bootstrap', 'export', 'commands', 'import'].includes(path) && response.ok)
      assert(Array.isArray((result.state ?? result).intakeTasks));
    if (path === 'session' && body && response.ok)
      return { cookie: response.headers.get('set-cookie').split(';')[0], token: result.csrfToken };
    return result;
  }
  assert.equal((await api('health')).mode, 'local-isolated');
  assert.equal((await api('session')).currentUser, null);
  await api('session', null, { userId: 'unknown-fixture' }, 400);
  await api('review-support/' + sha, null, undefined, 401);
  await api('bootstrap', null, undefined, 401);
  await api('export', null, undefined, 401);
  const actor = await api('session', null, { userId: 'local-pmo' });
  const peer = await api('session', null, { userId: 'local-dept-01' });
  const files = ['初稿', '二稿', '后续稿'].map((name, index) => ({
    sourcePath: 'fixture/财务部/' + index + '.json',
    content: JSON.stringify({
      schema_version: 'process-governance-v8',
      process: { process_ref: 'S' + index, process_name: '隔离演练' + name, owning_department: '财务部' },
      behaviors: [
        { behavior_ref: 'node-1', behavior_name: '填写' },
        { behavior_ref: 'node-2', behavior_name: '检查' },
      ],
      flow_relations: [{ relation_ref: 'edge', from_behavior_ref: 'node-1', to_behavior_ref: 'node-2' }],
      data_objects: [],
      forms: [],
      terms: [],
    }),
  }));
  const input = { files, expectedRevision: 0 };
  await api('import', null, input, 401);
  for (const malformed of [
    [],
    Array(251).fill(files[0]),
    [{ sourcePath: files[0].sourcePath }],
    [{ content: files[0].content }],
    [{ ...files[0], content: '   ' }],
    [{ ...files[0], sourcePath: 'x'.repeat(4097) }],
    [files[0], { ...files[1], content: 123 }],
  ]) {
    await api('import', actor, { files: malformed, expectedRevision: 0 }, 400, 'body');
  }
  assert.deepEqual(await api('review-support/' + sha, actor), JSON.parse(support));
  await api('review-support/' + '0'.repeat(64), actor, undefined, 404);
  await api('materials/unregistered-fixture', actor, undefined, 404);
  await api('import', peer, input, 403);
  await api('import', { ...actor, token: '' }, input, 403);
  const { state } = await api('import', actor, input);
  const [prior, middle, current] = state.materials;
  const material = await api('materials/' + prior.id, actor, undefined);
  assert.equal(material.rawText, files[0].content);
  const link = {
    type: 'material.link_version',
    payload: { materialId: middle.id, predecessorId: prior.id, changeNote: '合成变更' },
    expectedRevision: state.revision,
  };
  await api('commands', null, link, 401);
  await api('commands', peer, link, 403);
  const first = await api('commands', actor, link);
  const updated = await api('commands', actor, {
    ...link,
    expectedRevision: first.state.revision,
    payload: { ...link.payload, materialId: current.id, predecessorId: middle.id },
  });
  await api('commands', actor, link, 409);
  await api(
    'commands',
    actor,
    {
      ...link,
      expectedRevision: updated.state.revision,
      payload: { ...link.payload, materialId: prior.id, predecessorId: current.id },
    },
    400
  );
  const chain = new Map(updated.state.materials.map((item) => [item.id, item]));
  const saved = chain.get(current.id);
  assert.deepEqual(previousSnapshots(saved, chain), {
    snapshots: [chain.get(middle.id), chain.get(prior.id)],
    incomplete: false,
  });
  for (const [index, item] of state.materials.entries()) {
    const historical = await api('materials/' + item.id, peer, undefined);
    assert.equal(historical.rawText, files[index].content);
    assert.equal(historical.sha256, chain.get(item.id).sha256);
  }
  chain.set(prior.id, { ...chain.get(prior.id), predecessorId: current.id });
  assert(previousSnapshots(saved, chain).incomplete);
  chain.delete(prior.id);
  assert(previousSnapshots(saved, chain).incomplete);
  await api('commands', actor, {
    type: 'opinion.save',
    payload: { materialId: current.id, text: '草稿仅供本人查看', submit: false },
    expectedRevision: updated.state.revision,
  });
  const own = await api('bootstrap', actor, undefined);
  assert.equal(own.opinions.length, 1);
  const ownExport = await api('export', actor, undefined);
  assert.deepEqual(ownExport.opinions, own.opinions);
  const attempt = {
    type: 'opinion.save',
    expectedRevision: own.revision,
    payload: { opinionId: own.opinions[0].id, materialId: current.id, text: '越权尝试', submit: false },
  };
  await api('commands', peer, attempt, 403);
  await api('commands', { ...actor, token: peer.token }, attempt, 403);
  assert.deepEqual((await api('bootstrap', peer)).opinions, []);
  const lookup = 'approved-archive?batch=fixture-receipt';
  const decision = {
    batchName: 'fixture-receipt',
    unanimous: true,
    materials: [{ id: current.id, sha256: current.sha256 }],
    opinions: 'synthetic note',
    ballots: 'synthetic record',
  };
  await api(lookup, null, undefined, 401);
  await api('approved-archive', null, decision, 401);
  await api(lookup, peer, undefined, 403);
  await api('approved-archive', peer, decision, 403);
  assert.equal((await api(lookup, actor, undefined, 403)).code, 'ARCHIVE_DISABLED');
  const exported = await api('export', peer, undefined);
  assert.deepEqual(
    exported.materials.map((m) => m.rawText),
    files.map((f) => f.content)
  );
  assert.equal(exported.opinions.length, 0);
  assert(!JSON.stringify(exported).includes('草稿仅供本人查看'));
  assert.equal(exported.revision, own.revision);
  const byId = new Map(exported.materials.map((item) => [item.id, item]));
  assert.deepEqual(
    previousSnapshots(byId.get(current.id), byId).snapshots.map((item) => item.id),
    [middle.id, prior.id]
  );
  const submitted = await api('commands', peer, {
    type: 'opinion.save',
    expectedRevision: own.revision,
    payload: { materialId: prior.id, text: '已送交的演练意见', submit: true },
  });
  assert.equal(submitted.state.opinions.length, 1);
  const next = await api('export', actor, undefined);
  assert.equal(next.opinions.length, 2);
  assert(next.opinions.some((item) => item.status === 'submitted' && item.materialId === prior.id));
  assert.deepEqual((await api('export', peer)).opinions, submitted.state.opinions);
  await api('session', actor, { userId: '' });
  await api('export', actor, undefined, 401);
  await api('materials/' + prior.id, actor, undefined, 401);
  assert.equal((await api('export', peer)).revision, submitted.state.revision);
  const coordinator = await api('session', null, { userId: 'local-pmo' });
  const other = await api('session', null, { userId: 'local-dept-04' });
  const department = (await api('bootstrap', peer)).currentUser.department;
  const assigned = await api('commands', coordinator, {
    type: 'intake.assign',
    expectedRevision: submitted.state.revision,
    payload: { department, titles: '隔离演练', due: '2026-12-31' },
  });
  const taskId = assigned.state.intakeTasks[0].id;
  const raw =
    '\ufeff' +
    JSON.stringify({
      schema_version: 'department-facts-draft-1',
      dictionary_version: 'department-options-draft-1',
      revision: 'demo',
      process: {
        id: 'P',
        name: '隔离演练',
        entry: 'S',
        purpose: null,
        scope: null,
        trigger: null,
        result: null,
        terms: [],
        sources: [],
      },
      steps: {
        S: {
          actor: null,
          action: '仅用于校验来稿原件',
          input: null,
          output: null,
          completion: null,
          clauses: [],
          sources: [],
        },
      },
      related_processes: {},
      sources: {},
      clauses: {},
      transitions: {},
      objects: {},
      fields: {},
      forms: {},
      uses: {},
      systems: {},
      issues: {},
      pending: {},
    });
  const submit = {
    type: 'intake.submit',
    expectedRevision: assigned.state.revision,
    payload: { taskId, versionId: '', file: { name: 'draft.json', content: raw } },
  };
  await api('commands', other, submit, 404);
  const received = await api('commands', peer, submit);
  const version = received.state.intakeTasks[0].versions[0];
  const download = 'intake/download';
  const individual = 'intake/files/' + version.id;
  const batch = { ids: [version.id] };
  assert.equal(version.sha256, createHash('sha256').update(raw).digest('hex'));
  assert.equal((await api('bootstrap', other)).intakeTasks.length, 0);
  const exportWithIntake = await api('export', coordinator);
  assert.equal(exportWithIntake.intakeTasks[0].id, taskId);
  assert(!JSON.stringify(exportWithIntake).includes('仅用于校验来稿原件'));
  await api('materials/' + version.id, coordinator, undefined, 404);
  for (const [who, status] of [
    [null, 401],
    [other, 404],
  ]) {
    await api(individual, who, undefined, status);
    await api(download, who, batch, status);
  }
  await api(download, { ...peer, token: '' }, batch, 403);
  await api(download, peer, batch, 415, 'media');
  await api(download, peer, { ids: [version.id, version.id] }, 400, 'body');
  assert.deepEqual(await api(individual, peer), Buffer.from(raw));
  const zip = await api(download, coordinator, batch);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert(zip.includes(Buffer.from(raw)) && zip.includes(Buffer.from('index.json')));
  assert(zip.includes(Buffer.from(version.sha256)));
  // Keep the same material store read-only. Supply a single explicit rehearsal
  // plan and replace only the archive adapter with an in-memory receipt.
  const source = await service.store.read();
  const batchId = 'fixture-batch';
  const plan = {
    ...source,
    reviewPriorityPlan: { batchIds: [batchId] },
    batches: [{ id: batchId, materialIds: [current.id] }],
  };
  let receipt;
  const archive = createApp({
    store: {
      read: () => structuredClone(plan),
      // Simulate a corrupt draft read without changing the stored original.
      material: (id) => (id === version.id ? { rawText: 'damaged' } : service.store.material(id)),
      close() {},
    },
    frontendRoot: null,
    reviewContext: null,
    reviewRound: {
      sourceRoot: 'fixture',
      files: [
        {
          sourcePath: current.sourcePath,
          relativePath: '财务部/2.json',
          department: '财务部',
          sha256: current.sha256,
        },
      ],
    },
    archive: {
      lookup: (id) => (receipt?.batchId === id ? receipt : null),
      save(batch) {
        assert.equal(batch.selected.length, 1);
        assert.deepEqual(batch.selected[0].original, Buffer.from(files[2].content));
        receipt = { batchId: batch.batchId, fingerprint: batch.fingerprint };
        return { ...receipt, status: 'recorded' };
      },
    },
  });
  server.off('request', service.handler);
  server.on('request', archive.handler);
  try {
    const writer = await api('session', null, { userId: 'local-pmo' });
    assert.equal((await api(individual, writer, undefined, 500)).code, 'INTEGRITY');
    assert.equal((await api(download, writer, batch, 500)).code, 'INTEGRITY');
    await api(lookup, writer, undefined, 404);
    await api('approved-archive', writer, { ...decision, unanimous: false }, 400);
    await api(
      'approved-archive',
      writer,
      { ...decision, materials: [{ id: current.id, sha256: prior.sha256 }] },
      409
    );
    assert.equal(receipt, undefined);
    const savedReceipt = await api('approved-archive', writer, decision);
    assert.equal(savedReceipt.status, 'recorded');
    assert.equal(savedReceipt.batchId, decision.batchName);
    const readBack = await api(lookup, writer);
    assert.equal(readBack.fingerprint, savedReceipt.fingerprint);
    const outsider = await api('session', null, { userId: 'local-dept-01' });
    await api(lookup, outsider, undefined, 403);
    await api('approved-archive', outsider, decision, 403);
  } finally {
    await archive.close();
  }
  checks?.report();
  console.log(
    'PASS review entry aliases, three versions, conflict, private drafts, submitted opinions, logout and raw export'
  );
} finally {
  server.closeAllConnections();
  server.close();
  await service.close();
}
