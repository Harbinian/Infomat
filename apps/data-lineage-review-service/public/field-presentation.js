const chinese = /[\u3400-\u9fff]/u;

// Only the physical catalog carries original table and column identifiers.
export function snapshotLink(field, origin = location.origin) {
  const url = new URL('/reference-data/', origin);
  if (url.protocol === 'https:' && /^(data-map|lineage-review)\./.test(url.hostname)) {
    url.hostname = url.hostname.replace(/^[^.]+\./, 'portal.');
  } else url.port = '8080';
  const name = field?.technicalName ?? field?.name;
  if (!field?.jsonKind && ['用友U8', '勤哲', 'KFU8QZ'].includes(field?.system) &&
      typeof field.table === 'string' && field.table.trim() && typeof name === 'string' && name.trim()) {
    url.searchParams.set('field', name);
    url.searchParams.set('object', field.table);
    if (typeof field.id === 'string' && /^FIELD-[a-f0-9]{64}$/u.test(field.id)) {
      url.searchParams.set('fieldId', field.id);
    }
  }
  return url.href;
}

const jsonLabels = {
  data_field: { container: '逻辑实体', item: '逻辑模型属性' },
  form_item: { container: '业务表单', item: '表单数据项' },
};

export function jsonReviewLabels(field) {
  return jsonLabels[field.jsonKind];
}

export function fieldLabel(field) {
  const label = field.displayName || field.businessLabel;
  if (field.system === '用友U8' || field.system === 'KFU8QZ') return label && chinese.test(label) ? label : '字段含义待核实';
  return label || field.name;
}

export function tableLabel(field) {
  const label = field.tableLabel || (field.system === '用友U8' ? '来源表待核对' : field.table);
  const names = jsonReviewLabels(field);
  if (!names) return label;
  const prefix = field.jsonKind === 'data_field'
    ? /^(.*? \/ .*? \/ )数据对象(?=\d+：)/u
    : /^(.*? \/ .*? \/ )表单(?=\d+：)/u;
  return label.replace(prefix, (_, owner) => owner + names.container);
}

export function fieldSourceLocation(field) {
  const location = field.sourceLocation;
  if (!location) return location;
  if (field.jsonKind === 'data_field') return location.replace(/^数据对象(\d+) · 字段(\d+)$/u, '逻辑实体$1 · 属性$2');
  if (field.jsonKind === 'form_item') return location.replace(/ · 表单项(?=\d+$)/u, ' · 表单数据项');
  return location;
}

export function reviewReferencePresentation(reference, field) {
  const names = jsonReviewLabels(field);
  if (!names || reference.id !== 'JSON-' + field.id.slice(5)) return reference;
  return { ...reference,
    title: field.jsonKind === 'data_field' ? '逻辑模型属性的产生与使用' : '表单数据项的填写与引用',
    source: [field.processName, names.item, fieldLabel(field)].filter(Boolean).join(' / '),
  };
}

export function fieldLocation(field) {
  return field.system + ' / ' + tableLabel(field) + ' · ' + fieldLabel(field);
}

export function describeLocation(system, table, name, fields) {
  const field = fields.find(item => item.system === system && item.table.toLowerCase() === table.toLowerCase() && item.name.toLowerCase() === name.toLowerCase());
  if (field) return fieldLocation(field);
  return system === '用友U8' ? '用友U8 / 来源字段待核对' : system + ' ' + table + '.' + name;
}

export function referenceLabel(text, fields) {
  if (!text) return text;
  const aliases = new Map(fields.filter(field => field.system === '用友U8')
    .map(field => [(field.table + '.' + field.name).toLowerCase(), tableLabel(field) + ' · ' + fieldLabel(field)]));
  return text.replace(/dbo\.[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*/g,
    location => aliases.get(location.toLowerCase()) || location);
}

export function groupLabel(name, fields) {
  if (!fields.some(field => field.displayName)) return name;
  const labels = [...new Set(fields.map(fieldLabel))];
  const primary = fieldLabel(fields.find(field => field.system === '用友U8') ?? fields[0]);
  return labels.length === 1 ? primary : primary + '等（' + labels.length + '种中文名）';
}
