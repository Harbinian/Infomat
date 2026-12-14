// Run after node scripts/check-app-contracts.mjs --generate. The isolated copy
// uses real handlers and validators with synthetic, version-specific inputs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createExchangeCheck } from './verify-exchange.mjs';

const project = resolve(import.meta.dirname, '../..');
const service = 'apps/structured-output-service';
const modules = join(project, service, 'node_modules');
const check = await createExchangeCheck('process-editor');
const standard = 'document-structured-output-v2';
const versions = [standard, ...Array.from({ length: 9 }, (_, i) => 'process-governance-v' + (i + 1))];
const current = versions.at(-1);
const history = {
  current_version: current,
  versions: versions.map((version) => ({ version, fixture: true })),
};
const directory = { source: { fixture: true }, roles_by_department: { Fixture: ['Tester'] } };
const schemas = new Map();
const host = '127.0.0.1';
const commit = 'isolated-editor-fixture';

async function prepare(root) {
  for (const file of [
    service + '/server.js',
    'scripts/process-governance/authoring-contracts.js',
    'scripts/process-governance/v7-validator.js',
  ]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await copyFile(join(project, file), join(root, file));
  }
  const contracts = join(root, 'docs/contracts');
  await mkdir(contracts, { recursive: true });
  for (const version of versions) {
    const schema = {
      $id: 'https://fixture.invalid/' + version,
      type: 'object',
      required: ['schema_version'],
      properties: {
        schema_version: { const: version },
        process: { type: 'object' },
        data_objects: { type: 'array', items: { type: 'object', required: ['fields'] } },
      },
    };
    const text = JSON.stringify(schema);
    const name = version === standard ? 'document-structured-output' : version;
    await writeFile(join(contracts, name + '.schema.json'), text);
    schemas.set(version, { schema, digest: createHash('sha256').update(text).digest('hex') });
  }
  await writeFile(join(contracts, 'process-governance-version-history.json'), JSON.stringify(history));
  await writeFile(
    join(root, 'docs/work-role-data.json'),
    JSON.stringify({
      schemaVersion: 'fixture-v1',
      workRoles: [{ work_role_code: 'test', work_role_name: 'Tester', status: 'active' }],
      workRolePositionMappings: [
        { department_name: 'Fixture', work_role_code: 'test', position_name: 'Tester', status: 'active' },
      ],
    })
  );
}

// This function runs as CommonJS in a child whose only file grants are the
// synthetic tree and the installed dependencies. No production entry point runs.
function start() {
  const assert = require('node:assert/strict');
  assert(!process.permission.has('fs.write'));
  assert(!process.permission.has('child'));
  const { app } = require('./apps/structured-output-service/server.js');
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.once('message', () => {
    process.disconnect();
    server.close();
    server.closeAllConnections();
  });
}

async function withServer(root, run) {
  const child = spawn(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=' + root,
      '--allow-fs-read=' + modules,
      '--input-type=commonjs',
      '-e',
      '(' + start.toString() + ')()',
    ],
    {
      cwd: root,
      env: {
        NODE_PATH: modules,
        STRUCTURED_OUTPUT_HOST: host,
        STRUCTURED_OUTPUT_PORT: '0',
        STRUCTURED_OUTPUT_APP_COMMIT: commit,
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
      timeout: 60000,
    }
  );
  const closed = once(child, 'exit');
  try {
    const [port] = await Promise.race([once(child, 'message'), closed.then(() => [])]);
    assert(Number.isInteger(port) && port > 0, 'Isolated editor failed to start');
    await run(async (path, { payload, malformed, status = 200, code, invalid, absent, method } = {}) => {
      const body = malformed ?? JSON.stringify(payload);
      const request = new Request('http://' + host + ':' + port + '/api/' + path, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        body,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      const response = await fetch(request.clone());
      assert.equal(response.status, status, request.method + ' ' + path);
      assert.equal(response.headers.get('set-cookie'), null);
      if (/^(?:health|schema|template|ui-config|version-history)\b/.test(path) && !absent)
        assert.equal(response.headers.get('cache-control'), 'no-store');
      await check.verify(request, response, { invalid, absent });
      const result = await response.json();
      if (code) {
        assert.equal(result.code, code);
        assert.equal(typeof result.error, 'string');
        assert(!Object.hasOwn(result, 'data'));
      }
      if ((status === 200 && path === 'schema') || (status === 200 && path.startsWith('schema?'))) {
        const version = new URL(request.url).searchParams.get('version') || current;
        const digest = versions.indexOf(version) >= 5 ? schemas.get(version).digest : null;
        assert.equal(response.headers.get('x-infomat-schema-digest'), digest);
      }
      return result;
    });
  } finally {
    if (child.connected) child.send('stop');
    const [code] = await closed;
    assert.equal(code, 0, 'Editor child failed');
  }
}

async function exercise(call) {
  async function validate(data, expected = true, profile) {
    const result = await call('validate', { payload: { data, validation_profile: profile } });
    assert.deepEqual(result.data, data);
    assert.equal(result.valid, expected);
    assert(Array.isArray(result.errors));
    assert.equal(result.errors.length === 0, expected);
    for (const error of result.errors) {
      assert(error.path.startsWith('/'));
      assert(error.keyword && error.message);
      assert.equal(typeof error.params, 'object');
    }
    return result.errors;
  }
  assert.deepEqual(await call('version-history'), history);
  assert.deepEqual(await call('ui-config'), {
    compact_task_ui_enabled: true,
    compact_task_ui_status: 'candidate',
    internal_workflow_step_count: 7,
    visible_task_count: 4,
  });
  const enums = await call('enums');
  assert.deepEqual(enums.organizationCatalogSource, directory.source);
  assert.deepEqual(enums.rosterRolesByDepartment, directory.roles_by_department);
  assert.deepEqual(enums.departments, [{ department_name: 'Fixture', domain: '' }]);
  assert.equal(enums.workRoleDataVersion, 'fixture-v1');
  assert.equal(enums.workRoles[0].work_role_code, 'test');
  assert.deepEqual(enums.workRolesByDepartment.Fixture[0].position_names, ['Tester']);

  for (const requested of ['', ...versions]) {
    const version = requested || current;
    const query = requested ? '?version=' + requested : '';
    const { schema, digest } = schemas.get(version);
    assert.deepEqual(await call('schema' + query), schema);
    if (versions.indexOf(version) < 5) {
      await validate({ schema_version: version });
      continue;
    }
    const health = await call('health' + query);
    assert.equal(health.schema_version, version);
    assert.equal(health.release_status, versions.indexOf(version) < 8 ? 'released' : 'candidate');
    assert.equal(health.schema_digest, digest);
    assert.equal(health.app_commit, commit);
    assert.equal(health.host, host);
    assert.equal(health.port, 0);
    const template = await call('template' + query);
    assert.equal(template.schema_version, version);
    assert.equal(template.schema_digest, digest);
    assert.equal(template.app_commit, commit);
    assert.equal(template.data.schema_version, version);
    await validate(template.data);
  }

  const draft = (await call('template')).data;
  const first = structuredClone(draft);
  first.process.process_name = 'separate-request';
  await Promise.all([validate(first), validate(draft)]);
  const fresh = (await call('template')).data;
  assert.equal(fresh.process.process_name, '');
  assert.notEqual(fresh.process.process_ref, first.process.process_ref);
  assert.notEqual(fresh.export_meta.package_ref, first.export_meta.package_ref);
  const invalid = structuredClone(draft);
  invalid.process.entry_behavior_refs = ['absent'];
  const errors = await validate(invalid, false);
  assert(
    errors.some(
      (error) => error.path === '/process/entry_behavior_refs/0' && error.keyword === 'localReference'
    )
  );
  const early = { schema_version: versions[7], data_objects: [{}] };
  assert((await validate(early, false)).some((error) => error.params.missingProperty === 'fields'));
  await validate(early, true, 'early-v7-data-fields');
  await validate(early, false);
  await validate({ schema_version: standard, process: false }, false);

  for (const path of [
    'schema?version=unknown',
    'template?version=' + versions[4],
    'health?version=' + standard,
  ])
    await call(path, { status: 400, invalid: 'query', code: 'UNSUPPORTED_SCHEMA_VERSION' });
  for (const [payload, code] of [
    [{}, 'VALIDATION_DATA_REQUIRED'],
    [{ data: [] }, 'VALIDATION_DATA_REQUIRED'],
    [{ data: {} }, 'SCHEMA_VERSION_REQUIRED'],
    [{ data: { schema_version: 'unknown' } }, 'UNSUPPORTED_SCHEMA_VERSION'],
    [{ data: draft, validation_profile: 'unknown' }, 'UNSUPPORTED_VALIDATION_PROFILE'],
  ])
    await call('validate', { payload, status: 400, invalid: 'body', code });
  await call('validate', {
    payload: { data: draft, validation_profile: 'early-v7-data-fields' },
    status: 400,
    code: 'VALIDATION_PROFILE_VERSION_MISMATCH',
  });
  await call('validate', { malformed: '{"data":', status: 400, invalid: 'json', code: 'INVALID_JSON' });
  for (const [value, code] of [
    ['\ud800', 'INVALID_UNICODE'],
    ['x'.repeat(1024 * 1024 + 1), 'JSON_TEXT_TOO_LONG'],
    [Array.from({ length: 66 }).reduce((item) => [item], null), 'JSON_DEPTH_EXCEEDED'],
    [Array(100001).fill(null), 'JSON_NODE_LIMIT_EXCEEDED'],
  ]) {
    const result = await call('validate', { payload: { data: { ...draft, value } }, status: 400, code });
    assert(result.path.startsWith('/value/'));
  }
  await call('validate', {
    payload: { data: { ...draft, text: 'x'.repeat(10 * 1024 * 1024) } },
    status: 413,
    code: 'REQUEST_TOO_LARGE',
  });
  await validate(draft);
  for (const path of ['session', 'data', 'export']) {
    for (const method of ['GET', 'POST', 'DELETE'])
      await call(path, { method, status: 404, absent: true, code: 'STATELESS_ENDPOINT_DISABLED' });
  }
  await call('validate', { status: 404, absent: true, code: 'API_NOT_FOUND' });
  await call('draft', { status: 404, absent: true, code: 'API_NOT_FOUND' });
}

const root = await mkdtemp(join(tmpdir(), 'infomat-editor-'));
assert.equal(dirname(root), tmpdir());
try {
  await prepare(root);
  await withServer(root, (call) => call('enums', { status: 500, code: 'INTERNAL_ERROR' }));
  await mkdir(join(root, service, 'config'));
  await writeFile(join(root, service, 'config/organization-catalog.json'), JSON.stringify(directory));
  await withServer(root, exercise);
  check.report();
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
