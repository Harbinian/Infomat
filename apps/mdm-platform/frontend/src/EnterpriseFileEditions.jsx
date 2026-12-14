import {useRef, useState} from 'react';
import {Feedback, Loading, Table, display, useAction} from './EnterpriseShared.jsx';
import {useUnsavedInput} from './components.jsx';

const url = '/api/master/editions/files';
const operations = {added:'新增',changed:'更正',removed:'移除'};

export function EnterpriseFileEditions({api,configured,onPublished}) {
  const [key,setKey] = useState('');
  const [file,setFile] = useState(null);
  const [sheet,setSheet] = useState('');
  const [sheets,setSheets] = useState([]);
  const [preview,setPreview] = useState(null);
  const [page,setPage] = useState(0);
  const [requestId,setRequestId] = useState('');
  const [,setDirty] = useUnsavedInput();
  const fileInput = useRef(null);
  const action = useAction();
  const categories = configured.data?.categories || [];
  if (!categories.length && !file) return configured.error ? <Loading resource={configured}/> : null;
  const category = categories.find(item=>item.key===key);
  const suspended = Boolean(file && (!categories.length || (key && !category)));
  function resetPreview() {setPreview(null);setPage(0);setRequestId('');action.clear();}
  function changeFile(value) {
    resetPreview();setFile(value);setSheet('');setSheets([]);setDirty(Boolean(value));
  }
  function submit(event) {
    event.preventDefault();
    if (!category || !file) return;
    const confirm = Boolean(preview);
    action.run(async signal => {
      const data = new FormData();
      data.set('file',file);
      if (sheet) data.set('sheetName',sheet);
      if (confirm) {data.set('check',preview.check);data.set('requestId',requestId);data.set('confirmed','true');}
      const response = await api.request(url+'/'+encodeURIComponent(key)+'/'+(confirm?'confirm':'preview'),{method:'POST',body:data,signal});
      if (signal.aborted) return;
      if (confirm) {
        changeFile(null);fileInput.current.value='';onPublished();
        return '该文件来源的主数据已发布第 ' + response.version + ' 版。';
      }
      setSheets(response.sheets || []);
      if(response.selectSheet) return '请选择要发布的工作表，再核对标识和差异。';
      setSheet(response.sheetName);setPreview(response);setRequestId(crypto.randomUUID());
    });
  }
  const changes = preview?.changes || [];
  const pageSize=20;
  return <section className="panel"><h2>从文件发布主数据</h2><Feedback action={action}/>
    {configured.error && <Loading resource={configured}/>}
    {suspended && <div className="notice" role="alert">当前类别暂时无法发布。已保留本页所选文件，请核对发布权限后刷新。
      <button type="button" disabled={action.busy} onClick={()=>{changeFile(null);setKey('');fileInput.current.value='';}}>放弃所选文件</button></div>}
    <form onSubmit={submit}><fieldset disabled={action.busy || suspended}><div className="fields">
      <label className="field"><span>发布类别</span><select required value={key} onChange={e=>{setKey(e.target.value);resetPreview();setSheet('');setSheets([]);}}><option value="">请选择</option>{categories.map(item=><option key={item.key} value={item.key}>{display(item.label)}</option>)}</select></label>
      <label className="field"><span>主数据文件（表格或逗号分隔文件，最大 5 MB）</span><input required type="file" ref={fileInput} accept=".xlsx,.csv" onChange={e=>changeFile(e.target.files[0] || null)}/></label>
      {sheets.length > 1 && <label className="field"><span>工作表</span><select required value={sheet} onChange={e=>{setSheet(e.target.value);resetPreview();}}><option value="">请选择</option>{sheets.map(name=><option key={name} value={name}>{display(name)}</option>)}</select></label>}</div>
      {category && <p className="muted">标识列　{display(category.keyHeader)}　　发布依据　{display(category.basis)}</p>}
      {preview && !suspended && <><h3>标识与版本差异</h3><p>本次共 {preview.rowCount} 条记录。{preview.previousVersion ? '已与第 ' + preview.previousVersion + ' 版核对。' : '本次为首次发布。'}</p>
        {preview.headerChanges && <p>新增字段　{preview.headerChanges.added.map(v=>display(v)).join('、') || '无'}　　移除字段　{preview.headerChanges.removed.map(v=>display(v)).join('、') || '无'}　　字段顺序　{preview.headerChanges.orderChanged ? '有变化' : '未变'}</p>}
        <Table label="文件版本差异" rows={changes.slice(page*pageSize,(page+1)*pageSize)} rowKey={r=>r.key} columns={ [['变动',r=>operations[r.kind]],['标识值','key'],['字段变化',r=>r.fields?.map(f=><div key={f.field}>{display(f.field)}　{display(f.before)} → {display(f.after)}</div>)]] } empty="与已发布版本一致。"/>
        {changes.length>pageSize && <div className="actions"><button type="button" disabled={!page} onClick={()=>setPage(page-1)}>上一页</button><span>第 {page+1} 页，共 {Math.ceil(changes.length/pageSize)} 页</span><button type="button" disabled={(page+1)*pageSize>=changes.length} onClick={()=>setPage(page+1)}>下一页</button></div>}</>}
      <div className="actions"><button className="primary" disabled={!file || !category || preview?.unchanged}>{preview ? '确认差异并发布' : '核对标识与差异'}</button></div></fieldset></form></section>;
}
