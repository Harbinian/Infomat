// Synthetic only. Each exercise receives an independent, replaceable catalog and seed.
export function sampleCatalog() {
  return {
    version: 'v1',
    tables: [
      {
        id: 'demo_orders',
        name: '演练订单',
        domain: '订单管理',
        owners: ['OPS'],
        fields: [
          { id: 'quantity', name: '订单数量', data_type: 'integer', min: 1, max: 9999 },
          { id: 'amount', name: '订单金额', data_type: 'number', min: 0, max: 1000000, sensitive: true },
          { id: 'due_date', name: '交付日期', data_type: 'date', min: '2020-01-01', max: '2099-12-31' },
          { id: 'stage', name: '订单状态', data_type: 'enum', enum_ref: 'stages' },
          { id: 'partner', name: '往来单位', data_type: 'reference', enum_ref: 'partners', core: true },
        ],
      },
      {
        id: 'demo_items',
        name: '演练物料',
        domain: '物料管理',
        owners: ['OPS', 'QA'],
        fields: [{ id: 'grade', name: '物料等级', data_type: 'enum', enum_ref: 'grades', core: true }],
      },
    ],
    enums: {
      stages: [
        { value: 'OPEN', label: '已下达' },
        { value: 'CLOSED', label: '已关闭' },
      ],
      partners: [
        { value: 'A', label: '演练单位甲' },
        { value: 'B', label: '演练单位乙' },
      ],
      grades: [
        { value: 'I', label: '一等' },
        { value: 'II', label: '二等' },
      ],
    },
    reasons: [
      { value: 'ENTRY', label: '录入差错' },
      { value: 'SOURCE', label: '来源数据错误' },
      { value: 'OTHER', label: '其他' },
    ],
  };
}

export function sampleRecords() {
  const orders = Array.from({ length: 24 }, (_, i) => ({
    table: 'demo_orders',
    record_id: 'SO-' + String(i + 1).padStart(3, '0'),
    row_version: '1',
    values: { quantity: 10 + i, amount: 50 + i, due_date: '2026-12-20', stage: 'OPEN', partner: 'A' },
  }));
  return [...orders, { table: 'demo_items', record_id: 'IT-001', row_version: '1', values: { grade: 'I' } }];
}
