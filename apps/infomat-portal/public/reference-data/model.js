export const PAGE_SIZE = 6;
export const STATE_VERSION = 2;

function wrapIdentifier(name) {
  return name.split(/(?=[A-Z])/).reduce((lines, part) => {
    if (lines.at(-1).length + part.length > 18) lines.push(part);
    else lines[lines.length - 1] += part;
    return lines;
  }, ['']).join('\n');
}

export function orderedFields(dataset, anchor) {
  return dataset.fields.map((field, index) => ({field, index, first: anchor?.firsts[index] || null}))
    .filter(({field}) => !field.excluded)
    .sort((a, b) => (b.first || '').localeCompare(a.first || '') || a.index - b.index);
}

export function calendarGroups(months) {
  if (months.length <= 48) return months.map(m => ({...m, label: m.key.replace('-', '年') + '月'}));
  const groups = [];
  for (let i = 0; i < months.length; i++) {
    const month = months[i];
    const key = i < months.length - 24 ? month.key.slice(0, 4) + '年' : month.key.replace('-', '年') + '月';
    const previous = groups.at(-1);
    if (previous?.label === key) {
      previous.records += month.records;
      month.values.forEach((v, j) => { previous.values[j] += v; previous.placeholders[j] += month.placeholders[j]; });
    } else groups.push({...month, label: key, values: [...month.values], placeholders: [...month.placeholders]});
  }
  return groups;
}

export function normalizeState(data, saved) {
  const candidate = saved?.version === STATE_VERSION ? saved : {};
  const dataset = data.datasets.find(d => d.id === candidate.dataset) || data.datasets.find(d => d.id === data.defaultDataset) || data.datasets[0];
  const anchorIndex = Math.max(0, dataset.anchors.findIndex(a => a.field === candidate.anchor));
  const pages = Math.max(1, Math.ceil(orderedFields(dataset, dataset.anchors[anchorIndex]).length / PAGE_SIZE));
  const page = Number.isInteger(candidate.page) ? Math.max(0, Math.min(candidate.page, pages - 1)) : 0;
  return {version: STATE_VERSION, dataset: dataset.id, anchor: dataset.anchors[anchorIndex]?.field || null, page};
}

export function makeView(dataset, anchorField = null, page = 0) {
  const anchor = dataset.anchors.find(a => a.field === anchorField) || dataset.anchors[0] || null;
  const fields = orderedFields(dataset, anchor);
  const pages = Math.max(1, Math.ceil(fields.length / PAGE_SIZE));
  const selectedPage = Math.max(0, Math.min(page, pages - 1));
  const selected = fields.slice(selectedPage * PAGE_SIZE, (selectedPage + 1) * PAGE_SIZE);
  const hasRecords = dataset.rows > 0;
  const populated = fields.filter(f => f.field.n > 0).length;
  const dated = fields.filter(f => f.first).length;
  const groups = anchor ? calendarGroups(anchor.months) : [];
  const timed = groups.length > 0;
  const labelFor = item => `${wrapIdentifier(item.field.name)} · ${item.first || (item.field.n > 0 ? '日期未知' : hasRecords ? '未见有值' : '无记录')}${item.field.conditional ? ' †' : ''}`;
  const rows = [];
  for (const item of selected) {
    const periods = timed ? groups : [{label:'当前快照', records:dataset.rows, values:dataset.fields.map(f => f.n), placeholders:dataset.fields.map(f => f.placeholder)}];
    for (const group of periods) {
      const value = group.values[item.index];
      rows.push([group.label, labelFor(item), group.records ? value / group.records : null,
        value, group.records, item.first || '未知', anchor ? anchor.undated[item.index] : item.field.n,
        group.placeholders[item.index], item.field.n, dataset.rows, item.field.name]);
    }
  }
  const funnel = {
    id:'population-scope-funnel', title:'字段范围漏斗', showHeader:false, height:120,
    columns:['范围', '字段数'],
    rows:[['本次采集字段', dataset.fields.length], ['纳入分析', fields.length],
      [hasRecords ? '当前有值' : '本批次无记录', hasRecords ? populated : null],
      [anchor ? '有值可关联所选日期' : '未提供日期字段', hasRecords && anchor ? dated : null]],
    spec:{type:'funnel', category:'范围', value:'字段数', valueFormat:{style:'decimal', maximumFractionDigits:0}}
  };
  const heatmap = {
    id:'population-date-distribution', title:anchor ? '最早关联日期与有值比例分布' : '快照字段有值情况',
    showHeader:false, height:Math.max(230, selected.length * 43 + 105),
    description:anchor ? `${anchor.label}（${anchor.field}）。图中列出最早关联日期，字段有值比例按采集记录统计。` : '本次采集未提供日期字段，最早关联日期未知。',
    columns:['时间组','字段及最早关联日期','有值比例','有值记录数','时间组记录数','最早有值关联日期','有值但无所选有效日期记录数','SQL占位记录数','当前快照有值记录数','当前快照采集记录数','采集字段'], rows,
    spec:{type:'heatmap', x:'时间组', y:'字段及最早关联日期', value:'有值比例',
      xOrder:timed ? groups.map(g => g.label) : ['当前快照'],
      yOrder:selected.map(labelFor).reverse(), colorDomain:[0,1], missingValues:'gap', showValues:false,
      xLabel:anchor ? anchor.label : '本次采集未提供日期字段',
      valueFormat:{style:'percent',maximumFractionDigits:3},
      tooltipFields:[
        {field:'采集字段',label:'原始采集字段'},
        {field:'有值记录数',label:'有值记录数'}, {field:'时间组记录数',label:'时间组记录数（分母）'},
        {field:'最早有值关联日期',label:'最早有值关联日期'},
        {field:'有值但无所选有效日期记录数',label:'全快照有值但无所选有效日期记录数'},
        {field:'SQL占位记录数',label:'时间组SQL占位记录数（含在分母中）'},
        {field:'当前快照有值记录数',label:'当前快照有值记录数'},
        {field:'当前快照采集记录数',label:'当前快照采集记录数'}]}
  };
  return {anchor, fields, selected, page:selectedPage, pages, populated, dated, groups, funnel, heatmap,
    timed, hasDistribution:hasRecords && selected.length > 0};
}
