// Browser validators and request/response declarations from OpenAPI. No server access.
import { readFileSync, writeFileSync } from 'node:fs';
import openapiTS, { astToString } from 'openapi-typescript';
import Ajv from 'ajv/dist/2020.js';
import standalone from 'ajv/dist/standalone/index.js';
const root = 'apps/infomat-portal/';
const spec = JSON.parse(readFileSync(root + 'portal.openapi.json', 'utf8'));
function output(path, source, origin = 'portal.openapi.json') {
  const text = '// Generated from ' + origin + '. Do not edit.\n' + source.trim() + '\n';
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== text) throw Error('Out of date: ' + path);
  } else writeFileSync(path, text);
}
const declaration = astToString(await openapiTS(spec));
const orders = 'apps/order-reconciliation-service/';
const ops = JSON.parse(readFileSync(orders + 'ops.openapi.json', 'utf8'));
output(
  orders + 'public/ops-contract.d.ts',
  astToString(await openapiTS(ops)) +
    "\nexport declare function validCommand(input: unknown): input is components['schemas']['Inventory'] | components['schemas']['Maintenance'];",
  'ops.openapi.json'
);
const declarations = ['Catalog', 'Health', 'Status', 'Services'].map(
  (k) =>
    'export declare function validate' +
    k +
    "(payload: unknown): payload is components['schemas']['" +
    k +
    "'];"
);
output(
  root + 'public/contracts.d.ts',
  declaration +
    '\n' +
    declarations.join('\n') +
    '\nexport declare const validators: { [K in keyof paths]: (payload:unknown)=>payload is paths[K]["get"]["responses"][200]["content"]["application/json"] };'
);
const ajv = new Ajv({ strict: true, code: { source: true, esm: true, lines: true } });
const definitions = spec.components.schemas;
const exports = {};
const operations = {};
const link = (schema) => JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', '#/$defs/'));
for (const [route, { get }] of Object.entries(spec.paths)) {
  const schema = get.responses[200].content['application/json'].schema;
  const id = get.operationId;
  const key = 'validate' + id.slice(3);
  ajv.addSchema({ $defs: link(definitions), ...link(schema) }, id);
  exports[key] = id;
  operations[route] = key;
}
const body = standalone(ajv, exports);
if (body.includes('require(')) throw Error('Browser validation must be standalone');
output(
  root + 'public/contracts.js',
  body +
    '\nexport const validators={' +
    Object.entries(operations)
      .map(([path, key]) => JSON.stringify(path) + ':' + key)
      .join(',') +
    '};'
);
