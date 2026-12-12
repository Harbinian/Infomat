import { readFile, writeFile } from 'node:fs/promises';
import { catalogVersion, catalogVersionParts, digest, fieldSources, prepareSnapshot } from './mes-process.mjs';

const [jsonPath, workbookPath, output, origin = 'http://127.0.0.1:19997'] = process.argv.slice(2);
if (!jsonPath || !workbookPath || !output || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
  throw new Error('用法：node prepare-mes-process.mjs <模型JSON> <Excel底稿> <输出快照> [本机字段目录地址]');
}
const [model, workbook] = await Promise.all([readFile(jsonPath, 'utf8').then(JSON.parse), readFile(workbookPath)]);
async function get(route) {
  const response = await fetch(origin + route, {signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('无法读取本机字段目录 ' + response.status);
  return response.json();
}
const [health, ...results] = await Promise.all([
  get('/api/health'),
  ...fieldSources.map(({system, table, column}) => get('/api/lineage/search?' +
    new URLSearchParams({system, q:table.slice(table.indexOf('.') + 1) + ' ' + column})))
]);
const catalog = results.flatMap(result => result.fields.map(row => ({...row, column:row.technicalName})));
const snapshot = prepareSnapshot(model, digest(workbook), catalog, catalogVersion(catalogVersionParts.map(([key]) => health[key] ?? null)));
await writeFile(output, JSON.stringify(snapshot, null, 2) + '\n', {encoding:'utf8', flag:'wx'});
console.log(JSON.stringify({version:snapshot.version, behaviors:snapshot.behaviors.length,
  fields:snapshot.fields.map(({column, state}) => ({column, state})), snapshotSha256:snapshot.snapshotSha256}));
