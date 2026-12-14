// Contract assertions for isolated application fixtures. Never contact a live service here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

function resolve(spec, method, pathname) {
  const parts = pathname.split('/');
  const endpoints = [];
  for (const [template, routes] of Object.entries(spec.paths)) {
    const segments = template.split('/');
    if (segments.length !== parts.length || !routes[method]) continue;
    const params = {};
    const matches = segments.every((s, i) => {
      const key = /^\{(\w+)\}$/.exec(s)?.[1];
      if (!key) return s === parts[i];
      if (!parts[i]) return false;
      params[key] = decodeURIComponent(parts[i]);
      return true;
    });
    if (matches) {
      const match = { operation: routes[method], params };
      if (template === pathname) return match;
      endpoints.push(match);
    }
  }
  assert.ok(endpoints.length <= 1, 'Ambiguous contract operation');
  return endpoints[0];
}

export async function createExchangeCheck(id) {
  assert.match(id, /^[a-z0-9-]+$/);
  const doc = JSON.parse(await readFile(new URL(id + '.openapi.json', import.meta.url), 'utf8'));
  const guards = await import('../../artifacts/app-contracts/' + id + '.mjs');
  const cases = new Set();
  const passed = new Set();
  const success = new Set();
  function check(key, value, rejected = false) {
    const guard = guards[key];
    assert.equal(typeof guard, 'function', 'Missing generated validator: ' + key);
    const accepted = guard(value);
    // Record the schema location, never payloads, credentials or headers.
    const error = guard.errors?.[0];
    if (accepted === rejected)
      throw Error(id + ' ' + key + ' ' + (error?.schemaPath ?? 'accepted malformed input'));
    passed.add(key);
  }
  async function body(message, envelope, key, invalid) {
    const type = message.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const types = Object.keys(envelope.content);
    assert(types.includes(type), 'Undeclared media type on ' + key);
    const suffix = types.length > 1 ? type.replace(/[^a-zA-Z]+/g, '_') : '';
    if (invalid === 'json') {
      assert.equal(type, 'application/json', 'Expected JSON request on ' + key);
      await assert.rejects(message.json(), SyntaxError, 'Expected malformed JSON on ' + key);
      return;
    }
    if (type === 'multipart/form-data') {
      const data = Object.create(null);
      const schema = envelope.content[type].schema;
      for (const [name, value] of await message.formData()) {
        assert(!Object.hasOwn(data, name), 'Repeated form field on ' + key);
        assert.equal(
          schema?.properties?.[name]?.format === 'binary',
          value instanceof File,
          'Wrong form field type on ' + key
        );
        data[name] =
          typeof value === 'string' ? value : Buffer.from(await value.arrayBuffer()).toString('latin1');
      }
      check(key + suffix, data, invalid);
      return;
    }
    const data = type === 'application/json' ? await message.json() : await message.text();
    check(key + suffix, data, invalid);
  }
  async function verify(request, response, { absent = false, invalid = '' } = {}) {
    assert(['', 'query', 'body', 'header', 'path', 'json', 'media', 'unknownQuery'].includes(invalid));
    const url = new URL(request.url);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(response.url, request.url);
    const match = resolve(doc, request.method.toLowerCase(), url.pathname);
    if (absent) {
      assert(
        !match && [404, 409].includes(response.status),
        'An out-of-scope operation was accepted or registered'
      );
      return;
    }
    assert(match, 'Missing operation for ' + request.method + ' ' + url.pathname);
    const { operation: op, params } = match;
    if (['body', 'media', 'json'].includes(invalid)) assert(request.body);
    else if (invalid === 'unknownQuery')
      assert(url.searchParams.size && !op.parameters?.some((field) => field.in === 'query'));
    else if (invalid) assert(op.parameters?.some((field) => field.in === invalid));
    const key = op.operationId;
    const query = Object.fromEntries(url.searchParams);
    assert.equal(Object.keys(query).length, url.searchParams.size, 'Unexpected repeated query on ' + key);
    const headers = {};
    for (const field of op.parameters ?? []) {
      if (field.in === 'header' && request.headers.has(field.name))
        headers[field.name] = request.headers.get(field.name);
    }
    for (const [part, values] of Object.entries({ path: params, query, header: headers })) {
      const fields = (op.parameters ?? []).filter((field) => field.in === part);
      assert(
        (part === 'query' && invalid === 'unknownQuery') ||
          Object.keys(values).every((name) => fields.some((field) => name === field.name)),
        'Undeclared parameter on ' + key
      );
      if (fields.length) check(key + '_' + part, values, invalid === part);
    }
    if (request.body) {
      assert(op.requestBody, 'Unexpected body on ' + key);
      if (invalid === 'media') {
        assert.equal(response.status, 415);
        assert(!Object.hasOwn(op.requestBody.content, request.headers.get('content-type').split(';')[0]));
      } else
        await body(
          request,
          op.requestBody,
          key + '_request',
          invalid === 'json' ? 'json' : invalid === 'body'
        );
    } else assert(!op.requestBody?.required, 'Missing body on ' + key);
    if (invalid) assert(response.status >= 400, 'Accepted invalid input on ' + key);
    const status = response.status;
    const entry = op.responses[status];
    assert(entry, 'Undocumented response ' + key + ' ' + status);
    const reply = entry.$ref ? doc.components.responses[entry.$ref.split('/').at(-1)] : entry;
    if (reply.content) await body(response.clone(), reply, key + '_response' + status);
    else assert.equal(response.body, null);
    cases.add(key + ':' + status);
    if (response.ok) success.add(key);
  }
  function report(required) {
    const operations = Object.values(doc.paths).flatMap((row) => Object.values(row));
    const declared = new Map(operations.map((op) => [op.operationId, Object.keys(op.responses)]));
    for (const name of required ?? declared.keys()) {
      assert(declared.has(name), 'Missing operation ' + id + ' ' + name);
      for (const code of declared.get(name))
        assert(cases.has(name + ':' + code), 'Missing regression ' + id + ' ' + name + ':' + code);
    }
    console.log(
      'PASS HTTP contracts',
      id,
      JSON.stringify({
        operations: new Set([...cases].map((key) => key.split(':')[0])).size,
        successful: success.size,
        responses: cases.size,
        validators: passed.size,
        covered: [...cases].sort(),
      })
    );
  }
  return { verify, report };
}
