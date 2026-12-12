import {useRef, useState} from 'react';
import {businessText} from './businessPresentation.js';
import {useUnsavedInput} from './components.jsx';
import {Feedback, Table, useAction} from './EnterpriseShared.jsx';

export function EnterpriseImport({api, onSaved}) {
  const [file,setFile] = useState(null);
  const [check,setCheck] = useState(null);
  const [,setDirty] = useUnsavedInput();
  const input = useRef(null);
  const action = useAction();
  function submit(event) {
    event.preventDefault();
    const confirming = Boolean(check?.canImport);
    action.run(async signal => {
      const body = new FormData();
      body.set('file',file);
      if (confirming) body.set('digest',check.digest);
      const result = await api.request('/api/master/registry/import/' + (confirming ? 'confirm' : 'preview'),{method:'POST', body, signal});
      if (signal.aborted) return;
      if (!confirming) { setCheck(result); return; }
      setCheck(null);setFile(null);setDirty(false);input.current.value='';onSaved();
      return '已登记 ' + result.count + ' 个候选对象。';
    });
  }
  return <section className="panel"><div className="section-head"><h2>导入盘点表</h2><a href="/api/master/registry/import/template.xlsx" download="企业主数据盘点表.xlsx">下载盘点空表</a></div><p className="muted">上传企业盘点表，核对文件内容后登记候选对象。</p>
    <Feedback action={action}/><form onSubmit={submit}><fieldset disabled={action.busy}><div className="tools">
      <label>盘点文件　<input ref={input} type="file" accept=".xlsx" required onChange={e=>{setFile(e.target.files[0] || null);setDirty(Boolean(e.target.files[0]));setCheck(null);action.clear();}}/></label>
      <button disabled={!file || (check && !check.canImport)} className="primary">{check?.canImport ? '确认导入候选对象' : '核对文件'}</button></div></fieldset></form>
    {check && <><Table label="导入预览" rows={check.objects} rowKey={(_,i)=>i} columns={ [['对象名称','name'],['业务含义','meaning'],['数据来源','source'],['归口单位','owner']] }/>{check.issues?.length>0 && <ul className="notice danger">{check.issues.map((item,i)=><li key={i}>{businessText(typeof item === 'string' ? item : item.message, '此项内容需要核对。')}</li>)}</ul>}</>}</section>;
}
