// Only the physical identifiers come from the catalog. Keys and equalities are
// synthetic assumptions for these inputs, never assertions about business data.
function production(version, table) {
  const references = [
    ['生产编号', 'productionRef'],
    ['投产数量', 'quantity', 'integer'],
  ];
  return {
    name: 'production-reference',
    title: '三系统生产明细核对（合成演练）',
    contract: {
      id: 'production-reference',
      version,
      inputs: [
        table(
          'u8',
          '用友U8',
          'dbo.mom_orderdetail',
          ['detailId'],
          [
            ['MoDId', 'detailId', 'integer'],
            ['Define25', 'productionRef'],
            ['InvCode', 'itemCode'],
          ]
        ),
        table('kfu', 'KFU8QZ', 'dbo.momorderdetail', ['productionRef'], references),
        table('mes', '勤哲', 'dbo.生产订单中间表新_明细', ['productionRef'], references),
      ],
      joins: ['kfu', 'mes'].map((input) => ({
        input,
        on: [{ left: 'u8.productionRef', right: input + '.productionRef' }],
      })),
      columns: [
        { name: 'detailId', from: 'u8.detailId' },
        { name: 'productionReference', from: 'u8.productionRef' },
        { name: 'itemCode', from: 'u8.itemCode' },
        { name: 'kfuQuantity', from: 'kfu.quantity' },
        { name: 'mesQuantity', from: 'mes.quantity' },
      ],
    },
    inputs: {
      u8: [
        { detailId: 101, productionRef: 'DEMO-A', itemCode: 'ITEM-01' },
        { detailId: 102, productionRef: 'DEMO-B', itemCode: 'ITEM-02' },
        { detailId: 103, productionRef: 'DEMO-C', itemCode: 'ITEM-03' },
        { detailId: 104, productionRef: 'DEMO-D', itemCode: 'ITEM-04' },
      ],
      kfu: [
        { productionRef: 'DEMO-A', quantity: 8 },
        { productionRef: 'DEMO-B', quantity: 3 },
        { productionRef: 'DEMO-C', quantity: 2 },
        { productionRef: 'DEMO-C', quantity: 1 },
        { productionRef: 'DEMO-D', quantity: 1 },
      ],
      mes: [
        { productionRef: 'DEMO-A', quantity: 8 },
        { productionRef: 'DEMO-B', quantity: 2 },
        { productionRef: 'DEMO-E', quantity: 1 },
      ],
    },
  };
}

function inventory(version, table) {
  return {
    name: 'inventory-class',
    title: '存货分类名称清单（合成演练）',
    contract: {
      id: 'inventory-class',
      version,
      inputs: [
        table(
          'items',
          '用友U8',
          'dbo.Inventory',
          ['code'],
          [
            ['cInvCode', 'code'],
            ['cInvName', 'name'],
            ['cInvCCode', 'classCode'],
          ]
        ),
        table(
          'classes',
          '用友U8',
          'dbo.InventoryClass',
          ['code'],
          [
            ['cInvCCode', 'code'],
            ['cInvCName', 'name'],
          ]
        ),
      ],
      joins: [{ input: 'classes', on: [{ left: 'items.classCode', right: 'classes.code' }] }],
      columns: [
        { name: 'itemCode', from: 'items.code' },
        { name: 'itemName', from: 'items.name' },
        { name: 'className', from: 'classes.name' },
      ],
    },
    inputs: {
      items: [
        { code: 'ITEM-01', name: '合成物料甲', classCode: 'CLASS-1' },
        { code: 'ITEM-02', name: '合成物料乙', classCode: 'CLASS-1' },
        { code: 'ITEM-03', name: '合成物料丙', classCode: 'CLASS-2' },
        { code: 'ITEM-04', name: '', classCode: 'CLASS-1' },
      ],
      classes: [{ code: 'CLASS-1', name: '演练分类一' }],
    },
  };
}

const builders = new Map([
  ['production-reference', production],
  ['inventory-class', inventory],
]);

export const exampleNames = Object.freeze([...builders.keys()]);

export function buildExample(name, version, resolve) {
  function table(id, system, table, key, columns) {
    const fields = columns.map(([name, as, type = 'string']) => ({
      id: resolve(system, table, name),
      as,
      type,
      required: true,
    }));
    return { id, key, fields };
  }
  return builders.get(name)(version, table);
}
