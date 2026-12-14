import { verifyLock } from './contracts/version.mjs';

// Internal lineage only. A comparable physical column does not establish a business mapping.
export function describeSupply(evidence) {
  const { version, openapi, schema } = verifyLock();
  const fields = {
    code: { source: '存货编码', check: 'objectKey' },
    name: { source: '存货名称', check: 'title' },
    category: { source: '存货分类' },
    specification: { source: '规格型号', empty: null },
    unit: { source: '计量单位', check: 'unitPolicy' },
    status: { source: '档案状态', mapping: { 启用: 'enabled', 停用: 'disabled' } },
    version: { source: 'version', check: 'previousEditionId' },
    updatedAt: { source: 'commit.asOf' },
  };
  if (
    evidence?.origin !== 'mdm-3000/inventory' ||
    schema.$defs.Item.required.some((key) => !Object.hasOwn(fields, key))
  )
    throw new Error('来源版本或字段证据不完整。');
  return { version, evidence, fields, endpoints: Object.keys(openapi.paths), topic: openapi['x-topic'].name };
}

export function compareEvidence({ version, nodes }, observed) {
  const identity = (system, table, column) => JSON.stringify([system, table, column]);
  const index = new Map(
    nodes.filter((n) => n.layer === 'physical').map((n) => [identity(n.system, n.table, n.name), n])
  );
  return {
    version,
    purpose: 'reference-only',
    items: observed.map(({ system, table, column }) => {
      const node = index.get(identity(system, table, column));
      return {
        system,
        table,
        column,
        fieldId: node?.id ?? null,
        status: !node ? 'not_in_snapshot' : node.excluded ? 'excluded' : 'located',
      };
    }),
  };
}
