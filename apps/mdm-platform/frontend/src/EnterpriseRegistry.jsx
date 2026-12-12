import {EnterpriseImport} from './EnterpriseImport.jsx';
import {useState} from 'react';
import {Feedback, Field, Loading, Table, display, dateTime, useAction, useDraft, useResource} from './EnterpriseShared.jsx';

const base = '/api/master/registry';
const decisionNames = {candidate: '待认定', recognized: '已纳入目录', declined: '未纳入目录'};
const applicabilityNames = {effective:'生效',future:'尚未生效',superseded:'已替代',conflict:'适用版本待核对'};
const titles = {object: '登记候选对象', decision: '目录认定', standard: '登记标准版本', issue: '登记质量问题', update: '更新质量记录', usage: '登记使用情况'};
const definitions = {
  object: [['name', '对象名称', true], ['meaning', '业务含义', true], ['source', '数据来源'], ['owner', '归口单位'], ['fields', '主要字段'], ['usage', '业务用途'], ['consumer','使用方']],
  decision: [['recognized', '认定决定', true], ['basis', '认定依据', true, true]],
  standard: [['objectId', '数据对象', true], ['title', '标准名称', true], ['version', '版本', true], ['policy', '适用制度', true], ['approvedBy', '制度规定的批准岗位或组织', true], ['approvalEvidence', '批准凭据', true], ['effectiveOn', '生效日期', true], ['scope', '适用范围'], ['replacesId','本版替代的旧版本'], ['definition', '标准内容', true, true]],
  issue: [['objectId', '数据对象', true], ['kind', '问题类别', true], ['description', '问题描述', true, true], ['evidence', '问题依据', true], ['remediation', '整改记录'], ['outcome', '复核结果及依据']],
  usage: [['objectId', '数据对象', true], ['consumer', '使用部门或系统', true], ['purpose', '使用目的', true], ['method', '使用方式'], ['systemCode', '使用系统代码'], ['externalCode', '外部对象代码']]
};
const keyFor = (kind,row) => kind + (row?.id || '');

export function EnterpriseRegistry({api, page}) {
  const resource = useResource(api, base, {retainWhileLoading:true});
  const action = useAction();
  const draft = useDraft();
  const [editor, setEditor] = useState(null);
  const [filter, setFilter] = useState('');
  const [catalogStatus,setCatalogStatus] = useState('recognized');
  const [historyId,setHistoryId] = useState(null);
  const history = useResource(api, historyId ? base + '/history/' + encodeURIComponent(historyId) : null);
  if (!resource.data) return <Loading resource={resource}/>;
  const {objects, standards, issues, usages, capabilities} = resource.data;
  const {canRecordRegistry, canRecognizeObjects} = capabilities;
  const objectName = id => display(objects.find(o => o.id === id)?.name);
  function edit(kind, row) {
    if (action.busy || !draft.canDiscard()) return;
    setEditor({kind, row, requestId:crypto.randomUUID()});
    draft.reset(kind === 'update' ? {...row} : {});
    action.clear();
  }
  function closeEditor() {
    if (!draft.canDiscard()) return;
    draft.reset();
    setEditor(null);
  }
  const matches = (row, fields) => fields.some(key => String(row[key] ?? '').includes(filter.trim()));
  const selected = editor?.row;
  function save(event) {
    event.preventDefault();
    const kind = editor.kind;
    const spec = definitions[kind === 'update' ? 'issue' : kind];
    const values = Object.fromEntries(spec.map(([key]) => [key, String(draft.values[key] ?? '').trim()]));
    const endpoints = {object: '/objects', decision: '/objects/' + encodeURIComponent(selected?.id) + '/decision', standard: '/standards', usage: '/usages', issue: '/issues', update: '/issues/' + encodeURIComponent(selected?.id)};
    if (['object','issue','usage'].includes(kind)) values.requestId = editor.requestId;
    if (kind === 'decision') values.recognized = values.recognized === 'yes';
    if (kind === 'decision' || kind === 'update') values.expectedRevision = selected.revision;
    action.run(async signal => {
      await api.request(base + endpoints[kind], {method: kind === 'update' ? 'PATCH' : 'POST', body: values, signal});
      if (signal.aborted) return;
      draft.reset(); setEditor(null); resource.reload(); if (kind === 'update' && historyId === selected.id) history.reload();
      if (kind === 'object') setCatalogStatus('candidate'); if (kind === 'decision') setCatalogStatus(values.recognized ? 'recognized' : 'declined');
      return kind === 'decision' ? '目录认定已记录。' : '台账已保存。';
    });
  }
  function fieldOptions(key) {
    if (key === 'objectId') return objects.filter(o => editor.kind !== 'standard' || o.status === 'recognized').map(o => [o.id, display(o.name)]);
    if (key === 'recognized') return [['yes','纳入目录'],['no','不纳入目录']];
    if (key !== 'replacesId') return null;
    return standards.filter(s => s.objectId === draft.values.objectId && s.title === draft.values.title?.trim() && (s.scope || '') === (draft.values.scope || '').trim())
      .map(s=>[s.id,display(s.version)]);
  }
  function changeField(key,value) {
    draft.change(key,value);
    if (editor.kind === 'standard' && ['objectId','scope','title'].includes(key)) draft.change('replacesId','');
  }
  const editorForm = editor && <section className="panel editor" key={keyFor(editor.kind, selected)}>
    <h2>{titles[editor.kind]}{editor.kind === 'decision' && ' · ' + display(selected.name)}</h2>
    <form onSubmit={save}><fieldset disabled={action.busy}><div className="fields">
      {definitions[editor.kind === 'update' ? 'issue' : editor.kind].map(([key, label, required, area]) => <Field key={key} label={label} required={required} area={area}
        disabled={key === 'objectId' && editor.kind === 'update'} value={draft.values[key]} onChange={v => changeField(key,v)} type={key === 'effectiveOn' ? 'date' : undefined} options={fieldOptions(key)}/>)}
    </div><div className="actions"><button className="primary">{editor.kind === 'decision' ? '确认目录认定' : '保存记录'}</button><button type="button" onClick={closeEditor}>取消</button></div></fieldset></form></section>;
  const labels = {catalog: ['企业主数据目录','按对象名称或来源筛选'], standards: ['标准版本','按标准名称、制度或版本筛选'], quality: ['质量问题台账','按类别、描述或整改记录筛选']};
  const rows = page === 'catalog' ? objects.filter(r => r.status === catalogStatus && matches(r,['name','source','owner'])) : page === 'standards' ? standards.filter(r => matches(r,['title','policy','version'])) : issues.filter(r => matches(r,['kind','description','remediation']));
  let columns;
  if (page === 'catalog') columns = [['对象名称','name'], ['业务含义','meaning'], ['数据来源','source'], ['归口单位','owner'], ['主要字段','fields'], ['业务用途','usage'],['使用方','consumer'], ['目录认定',r => <><span className="tag">{decisionNames[r.status]}</span>{r.decisionBasis && <div>{display(r.decisionBasis)}</div>}</>]];
  if (page === 'catalog' && canRecognizeObjects) columns.push(['操作', r => r.status === 'candidate' ? <button onClick={() => edit('decision',r)}>认定</button> : '—']);
  if (page === 'standards') columns = [['数据对象',r => objectName(r.objectId)],['标准名称','title'],['版本','version'],['适用状态',r=>applicabilityNames[r.applicability] || '待核对'],['适用制度','policy'],['适用范围','scope'],['标准内容','definition'],['批准岗位或组织','approvedBy'],['批准凭据','approvalEvidence'],['生效日期',r => display(r.effectiveOn?.slice(0,10))]];
  if (page === 'quality') {
    columns = [['数据对象',r => objectName(r.objectId)],['问题类别','kind'],['问题描述','description'],['问题依据','evidence'],['整改记录','remediation'],['复核结果及依据','outcome']];
    columns.push(['操作',r => <div className="inline-actions">{canRecordRegistry && <button onClick={() => edit('update',r)}>更新记录</button>}<button onClick={() => setHistoryId(r.id)}>查看历史</button></div>]);
  }
  return <><Feedback action={action}/>{editorForm}<section className="panel"><div className="section-head"><h2>{labels[page][0]}</h2>
    {canRecordRegistry && <button className="primary" disabled={action.busy} onClick={() => edit({catalog:'object',standards:'standard',quality:'issue'}[page])}>{titles[{catalog:'object',standards:'standard',quality:'issue'}[page]]}</button>}</div>
    <div className="tools">{page === 'catalog' && <label>对象范围　<select value={catalogStatus} onChange={e=>setCatalogStatus(e.target.value)}><option value="recognized">正式目录</option><option value="candidate">待认定候选</option><option value="declined">未纳入对象</option></select></label>}<input type="search" aria-label={labels[page][1]} placeholder={labels[page][1]} value={filter} onChange={e=>setFilter(e.target.value)}/><button onClick={resource.reload} disabled={action.busy}>刷新</button></div>
    <Table label={labels[page][0]} rows={rows} columns={columns} empty={filter ? '没有符合筛选条件的记录。' : '暂无登记记录。'}/></section>
    {page === 'quality' && historyId && <section className="panel"><div className="section-head"><h2>质量记录历史</h2><button onClick={()=>setHistoryId(null)}>关闭历史</button></div>
      {history.data ? <Table label="质量记录历史" rows={history.data.history} rowKey={r=>r.revision}
       columns={ [['记录时间',r=>dateTime(r.changed_at)],...['kind','description','evidence','remediation','outcome'].map((key,index)=>[['问题类别','问题描述','问题依据','整改记录','复核结果及依据'][index],r=>display((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload)[key])])] }/> : <Loading resource={history}/>}</section>}
    {page === 'catalog' && canRecordRegistry && <EnterpriseImport api={api} onSaved={()=>{setCatalogStatus('candidate');resource.reload();}}/>}
    {page === 'catalog' && <section className="panel"><div className="section-head"><h2>主数据使用情况</h2>{canRecordRegistry && <button onClick={() => edit('usage')}>登记使用情况</button>}</div>
      <Table label="主数据使用情况" rows={usages} columns={ [['数据对象',r=>objectName(r.objectId)],['使用部门或系统','consumer'],['使用目的','purpose'],['使用方式','method'],['使用系统代码','systemCode'],['外部对象代码','externalCode']] }/></section>}</>;
}
