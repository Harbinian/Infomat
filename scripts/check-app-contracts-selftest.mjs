// Run with node scripts/check-app-contracts.mjs --self-test
// Synthetic in-memory API sources and OpenAPI mutations. No files, git writes, app imports or network.
import assert from 'node:assert/strict';

export async function testContracts({
  dispatchEvidence,
  checkSources,
  operationSchemas,
  clients,
  verifyRuntime,
  compatible,
}) {
  const file = 'apps/fixture-api/server.mjs';
  const routes = (code, paths, id = 'fixture') =>
    dispatchEvidence(id, { 'x-sources': [file], paths }, () => code);
  const methods = { '/api/items/{id}': { get: {} }, '/api/update': { post: {} } };
  const matcher = String.raw`/^\/api\/items\/[\w-]+$/.test(url.pathname)`;
  const update = "request.method === 'POST' && url.pathname === '/api/update'";
  const query = "request.method === 'GET' && " + matcher;
  routes('if ((' + query + ') || (' + update + ')) next()', methods);
  assert.throws(() => routes('if (' + update + ') next()', methods), /Missing API matcher/);
  assert.throws(() => routes('if (' + query.replace('GET', 'POST') + ') next()', methods), /Undeclared post/);
  assert.throws(
    () => routes('if (' + query.replace('items', 'hidden') + ') next()', methods),
    /Undeclared API matcher/
  );
  assert.throws(() => routes('if (url.pathname === `/api/unlisted`) next()', {}), /Undeclared API branch/);
  assert.throws(() => routes("app.route('/api/unlisted').post(save)", {}), /Unsupported API registration/);
  assert.throws(() => routes('app.get(ROUTE,read)', {}), /Unresolved route identifier/);
  assert.throws(
    () => routes("if (url.pathname.startsWith('/api/unlisted/')) next()", methods),
    /Undeclared API prefix/
  );
  assert.throws(
    () =>
      dispatchEvidence(
        'pmo-board',
        { 'x-sources': ['pmo/demo/plugins/extraPlugin.js'], paths: {} },
        () => "const API_ROOT='/api/demo'; if(req.method==='POST' && rest==='/hidden') save()"
      ),
    /Undeclared relative/
  );
  assert.throws(() => routes("app.use('/api/unknown',router)", {}), /Unrecognized API mount/);
  assert.throws(() => routes("app.all('/api/export', reply)", {}, 'process-editor'), /Unexpected legacy API/);
  assert.throws(
    () => routes("const allow = ['/api/material-readiness/check']", {}, 'kitting-check'),
    /readiness POST/
  );

  const candidate = (code) => checkSources(['apps/fixture-api/new.mjs'], new Set([file]), () => code);
  candidate("const label = labels.get('/api/hidden')");
  assert.throws(() => candidate("api['post']('/api/hidden', save)"), /Unregistered API router/);
  assert.throws(() => candidate("endpoint.head('/api/hidden', save)"), /Unregistered API router/);
  assert.throws(() => candidate("endpoint.options('/api/hidden', save)"), /Unregistered API router/);

  const media = { 'application/json': { schema: { type: 'string', minLength: 1, maxLength: 2 } } };
  const op = { operationId: 'getExample', responses: { 200: { description: 'OK', content: media } } };
  const spec = {
    openapi: '3.1.0',
    info: { title: 'fixture', version: '1.0.0' },
    'x-sources': [file],
    paths: { '/api/example': { get: op } },
  };
  const changed = (patch) => {
    const next = structuredClone(spec);
    next.info.version = '1.1.0';
    patch(next.paths['/api/example'].get);
    return next;
  };
  assert.throws(() => operationSchemas(changed((item) => delete item.operationId)), /operationId/);
  const byRef = changed((item) => {
    item.responses[200] = { $ref: '#/components/responses/Example' };
  });
  assert.throws(() => operationSchemas(byRef), /Invalid response reference/);
  byRef.components = { responses: { Example: op.responses[200] } };
  assert.deepEqual(operationSchemas(byRef).schemas, operationSchemas(spec).schemas);
  compatible(spec, byRef);
  const diverged = structuredClone(byRef);
  diverged.components.responses.Example.content['application/json'].schema.maxLength = 1;
  assert.throws(() => compatible(byRef, diverged), /Increment/);
  diverged.info.version = '1.2.0';
  assert.throws(() => compatible(byRef, diverged), /Changed response/);
  assert.throws(
    () =>
      operationSchemas(
        changed((item) => {
          item.parameters = [{ in: 'cookie', name: 'x', schema: { type: 'string' } }];
        })
      ),
    /Unsupported/
  );
  assert.throws(
    () =>
      operationSchemas(
        changed((item) => {
          item.responses[200].content['application/json'].schema = { $ref: 'file:other.json' };
        })
      ),
    /External references/
  );
  assert.throws(
    () =>
      operationSchemas(
        changed((item) => {
          const content = item.responses[200].content;
          content['application+json'] = content['application/json'];
        })
      ),
    /Duplicate generated validator/
  );
  assert.throws(
    () =>
      compatible(
        spec,
        changed((item) => (item.responses[200].content['application/json'].schema.type = 'integer'))
      ),
    /Changed response/
  );
  const { schemas } = operationSchemas(spec);
  const { validators, ajv } = await clients(spec, schemas);
  await verifyRuntime(validators, schemas, ajv);
  await assert.rejects(verifyRuntime('export {}', schemas, ajv), /validator exports/);
  await assert.rejects(
    verifyRuntime('export const getExample_response200=()=>true', schemas, ajv),
    /accepted invalid/
  );
  const { getExample_response200: validate } = await import(
    'data:text/javascript;base64,' + Buffer.from(validators).toString('base64')
  );
  for (const value of ['', 'a', '𠮷', '𠮷💡', '𠮷a💡', 'e\u0301', '\ud800', '\udc00', '\ud800\ud800\udc00']) {
    assert.equal(validate(value), ajv.getSchema('getExample_response200')(value));
    assert.equal(validate(value), [1, 2].includes(Array.from(value).length));
  }
}
