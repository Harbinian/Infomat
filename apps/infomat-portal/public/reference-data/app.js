import { bindPrimaryShortcut, loadWorkspace } from '/workspace-ui.js';
import { makeView, normalizeState, PAGE_SIZE } from './model.js';
import { destination, fieldAction } from '/directory.js';
import { validateCatalog } from '/contracts.js';
import { renderDistribution, renderExactCounts, renderFunnel, fieldCaption } from './charts.js';

const root=document.getElementById('reference-data');
const $=selector=>root.querySelector(selector);
const number=new Intl.NumberFormat('zh-CN');
const kinds={form:'业务表单数据',reference:'业务定义与引用数据',history:'混合历史记录',copy:'历史副本',technical:'技术与控制数据'};
const sources={mes:'勤哲',u8:'用友 U8',kfu:'接口库'};
const objectControl=$('#object-control');
const anchorControl=$('#anchor-control');
const pageControl=$('#page-control');
let sourceFieldId = new URLSearchParams(location.search).get('fieldId');
// Forget the original selection even if the optional directory is still loading.
for (const control of [objectControl,anchorControl,pageControl]) {
  control.addEventListener('change', () => {
    sourceFieldId = null;
    $('#field-context').hidden = true;
    for (const link of document.querySelectorAll('#related a[title]')) {
      const url = new URL(link.href);
      url.searchParams.delete('field');
      link.href = url.href;
      link.removeAttribute('title');
    }
  }, { once:true });
}
let data;
let state;
let cleanDistribution;
let cleanFunnel;
function option(target,value,text){const node=document.createElement('option');node.value=value;node.textContent=text;target.append(node);}
function render(){
  const dataset=data.datasets.find(d=>d.id===state.dataset);
  const view=makeView(dataset,state.anchor,state.page);
  state={...state,anchor:view.anchor?.field||null,page:view.page};
  objectControl.value=dataset.id;
  anchorControl.replaceChildren();
  for(const anchor of dataset.anchors)option(anchorControl,anchor.field,`${anchor.label} · ${anchor.field}`);
  if(!dataset.anchors.length)option(anchorControl,'','本次采集未提供日期字段');
  anchorControl.value=state.anchor||'';anchorControl.disabled=dataset.anchors.length<2;
  pageControl.replaceChildren();
  for(let p=0;p<view.pages;p++)option(pageControl,String(p),`${p*PAGE_SIZE+(view.fields.length?1:0)}–${Math.min((p+1)*PAGE_SIZE,view.fields.length)} / ${view.fields.length} 字段`);
  pageControl.value=String(view.page);pageControl.disabled=view.pages<2;
  $('#object-context').textContent=`${dataset.label} · ${kinds[dataset.kind]} · ${number.format(dataset.rows)} 条采集记录 · 排除 ${dataset.fields.filter(f=>f.technical).length} 个技术字段、${dataset.fields.filter(f=>f.fixed&&!f.technical).length} 个固定空占位字段`;
  $('#distribution-title').textContent=view.timed?'最早关联日期与有值比例分布':'快照字段有值情况';
  $('#distribution-caption').textContent=view.timed?`字段有值比例 0–100% · ${view.anchor.months.length>48?'近24个月按月，更早按年':'按月统计'}`:'无可用关联日期 · 快照字段有值比例';
  const distribution=$('#distribution-chart');distribution.hidden=!view.hasDistribution;
  cleanDistribution?.();cleanDistribution=null;
  if(view.hasDistribution)cleanDistribution=renderDistribution(distribution,view,dataset);
  else distribution.replaceChildren();
  $('#empty-state').hidden=view.hasDistribution;
  $('#empty-state').textContent=dataset.rows===0?'本批次无采集记录，无法判断字段有值情况及其日期。':'该采集对象仅包含技术字段和固定空占位字段，未纳入字段有值分析。';
  $('#conditional-note').hidden=!view.selected.some(f=>f.field.conditional);
  $('#selection-detail').textContent=view.hasDistribution?'选择时间格可查看精确计数；聚焦时间行后，可用左右方向键切换月份。':'';
  renderExactCounts($('#exact-counts'),view,dataset);
  cleanFunnel?.();cleanFunnel=renderFunnel($('#scope-stages'),$('#scope-funnel'),view.funnel.rows);
  $('#source-note').textContent=`${sources[dataset.source]||dataset.source}：${dataset.object}；数据快照 ${data.snapshotDate}；批次 ${data.batchId}。`;
  $('#exclusion-note').textContent=`排除技术字段和固定空占位字段后，逐层统计至少一条记录有值的字段以及有值且能关联所选日期的字段。缺少日期字段或采集记录时，无法计算的阶段显示为未知。${dataset.fields.some(f=>f.excluded)?'排除字段：'+dataset.fields.filter(f=>f.excluded).map(f=>`${fieldCaption(f)}（${f.technical?'技术':'固定空占位'}）`).join('、')+'。':''}`;
  const names={valid:'纳入日期统计',null:'NULL',empty:'空串',whitespace:'纯空白',missing:'缺字段',invalidFormat:'未识别格式',sentinel1899_1900:'1899／1900',pre1901:'1901年前',postSnapshotDate:'快照之后'};
  $('#date-counts').textContent=view.anchor?`${view.anchor.label}（${view.anchor.field}）：`+Object.entries(view.anchor.counts).map(([key,n])=>`${names[key]||key} ${number.format(n)} 条`).join('；')+'。':'本次采集未提供日期字段。字段有值记录可以计数，最早关联日期未知。';
  const effective=['effective','effective_end'].includes(view.anchor?.basis);
  const technical=['schema_object_creation','schema_object_modification','read_observation','technical_event','technical_metadata','mixed_history'].includes(view.anchor?.basis);
  $('#date-warning').hidden=!effective&&!technical;
  $('#date-warning').textContent=effective?'所选日期是适用区间或有效期，不是字段建档时间；2000-01-01等取值保留原口径。':'所选日期属于技术、数据库对象元数据、读取时点或混合历史，不能解释为业务填写或实物配送时间。';
  $('#map-notes').hidden=!dataset.notes.length;$('#map-notes').textContent=dataset.notes.join('；');
}
objectControl.addEventListener('change',()=>{state=normalizeState(data,{version:2,dataset:objectControl.value});render();});
anchorControl.addEventListener('change',()=>{state={...state,anchor:anchorControl.value,page:0};render();});
pageControl.addEventListener('change',()=>{state={...state,page:Number(pageControl.value)};render();});
$('#distribution-chart').addEventListener('pointerover',event=>{
  const label=event.target.closest('.field-name[data-tooltip]');
  if(label)$('#selection-detail').textContent=label.getAttribute('data-tooltip');
});
bindPrimaryShortcut(objectControl);
async function loadSnapshot() {
  const response = await fetch('./snapshot.json');
  if (!response.ok) throw new Error('snapshot');
  data = await response.json();
  if (!Array.isArray(data.datasets) || !data.datasets.length) throw new Error('datasets');
  objectControl.replaceChildren();
  for (const [kind, label] of Object.entries(kinds)) {
    const group = document.createElement('optgroup');
    group.label = label;
    for (const dataset of data.datasets.filter(d => d.kind === kind)) {
      option(group, dataset.id, `${dataset.label}（${number.format(dataset.rows)} 条）`);
    }
    if (group.children.length) objectControl.append(group);
  }
  const params=new URLSearchParams(location.search);
  const target=params.get('field');
  const source=params.get('object');
  const matches=target?data.datasets.filter(d=>(!source||[d.id,d.object].includes(source))&&d.fields.some(f=>f.name===target)):[];
  state=normalizeState(data, matches.length===1?{version:2,dataset:matches[0].id}:null);
  const queryNote=$('#field-context');
  if(target){
    const i=matches.length===1?makeView(matches[0],state.anchor,0).fields.findIndex(x=>x.field.name===target):-1;
    if(i>=0)state.page=Math.floor(i/PAGE_SIZE);
    queryNote.hidden=false;
    queryNote.textContent=i>=0?'已定位到字段所在页 · '+target:'快照中未找到唯一、可展示的同名字段，请核对采集对象和原字段名。';
  }
  const content = $('#reference-content');
  // The chart needs visible geometry. Hide partial content again if the snapshot is invalid.
  content.hidden = false;
  try {
    render();
    $('#snapshot-date').textContent = data.snapshotDate;
    $('#scope-count').textContent = `${data.datasets.length} 个采集对象 · ${data.datasets.reduce((n,d) => n + d.fields.length, 0)} 个字段`;
  } catch (error) {
    cleanDistribution?.();
    cleanFunnel?.();
    content.hidden = true;
    throw error;
  }
}
await loadWorkspace({
  panel: $('#load-error'), primary: objectControl, load: loadSnapshot,
  loading: '正在加载字段统计快照…',
  failure: '未能读取字段统计快照。若重试后仍无法加载，请联系门户维护人员核对本机快照。'
});
// Related applications are optional. A catalog failure must not block the offline snapshot.
try {
  const catalog=await fetch(location.pathname.startsWith('/workspace/') ? '/workspace/api/catalog' : '/api/catalog').then(r=>r.json());
  if(validateCatalog(catalog))for(const e of catalog.entries.filter(e=>e.theme_group==='data_governance'&&e.access!=='portal')){
    const action=fieldAction(e);
    if (!action) continue;
    const link=document.createElement('a');
    const url=new URL(destination(e,action.route));
    if (/^FIELD-[a-f0-9]{64}$/.test(sourceFieldId || '')) {
      url.searchParams.set('field', sourceFieldId);
      link.title='返回来源字段';
    }
    link.href=url.href;link.textContent=action.label+' ↗';
    link.target='_blank';link.rel='noopener noreferrer';document.getElementById('related').append(link);
  }
} catch { document.getElementById('related').hidden=true; }
