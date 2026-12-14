import {EnterpriseFileEditions} from './EnterpriseFileEditions.jsx';
import {EnterpriseStockRules} from './EnterpriseStockRules.jsx';
import {useLayoutEffect, useRef, useState} from 'react';
import {Feedback, Field, Loading, Table, categoryNames, dateTime, display, useAction, useDraft, useResource} from './EnterpriseShared.jsx';
import {businessFileName} from './businessPresentation.js';

const base = '/api/master/editions';
const inventory = base + '/inventory';
const stockStates = {active:'有效',stopped:'停用'};

const isEmployeeChange = row => row.category === 'employees' && row.objectKey?.startsWith('change:');
const editionTitle = row => row.category === 'employees' && row.objectKey === 'directory' ? '员工名录（历史整版）' : display(row.title);

function EditionDetail({api, id, onPrevious}) {
  const resource = useResource(api, base + '/' + encodeURIComponent(id));
  const [page, setPage] = useState(0);
  if (!resource.data) return <Loading resource={resource}/>;
  const {headers, rows, previousEditionId} = resource.data;
  const size = 25;
  return <>{previousEditionId && <p><button onClick={()=>onPrevious(previousEditionId)}>查看上一版本</button></p>}<Table label="版本内容" rows={rows.slice(page * size, (page + 1) * size)} rowKey={(_,i)=>i} columns={headers.map((header,index) => [display(header), row => display(row[index])])}/>
    {rows.length > size && <div className="actions"><button onClick={() => setPage(page-1)} disabled={!page}>上一页</button><span>第 {page+1} 页，共 {Math.ceil(rows.length/size)} 页</span><button onClick={() => setPage(page+1)} disabled={(page+1)*size >= rows.length}>下一页</button></div>}</>;
}

export function EnterpriseEditions({api, me, onRefreshAccess}) {
  const [category, setCategory] = useState('');
  const [detail, setDetail] = useState(null);
  const selectedCategory = me.categoryGrants.includes(category) ? category : '';
  const resource = useResource(api, base + (selectedCategory ? '?category=' + encodeURIComponent(selectedCategory) : ''), {retainWhileLoading:true});
  const fileSetup = useResource(api,base + '/files/setup',{retainWhileLoading:true});
  const action = useAction();
  const access = useRef(me);
  const pendingDownload = useRef(null);
  useLayoutEffect(() => {
    if (access.current === me) return;
    const sameAccount = access.current.accountId === me.accountId;
    access.current = me;
    const allowed = key => sameAccount && me.categoryGrants.includes(key);
    setCategory(key => allowed(key) ? key : '');
    setDetail(row => row && allowed(row.category) ? row : null);
    const pending = pendingDownload.current;
    if (pending && !allowed(pending.category)) pending.controller.abort();
    // A grant may change while the unfiltered list URL stays the same.
    resource.reload();
    fileSetup.reload();
  }, [me, resource.reload, fileSetup.reload]);
  async function download(row, format) {
    const path = row ? encodeURIComponent(row.id) : 'employees/current';
    const title = !row ? '当前完整员工名录' : isEmployeeChange(row) ? editionTitle(row) + '-' + dateTime(row.publishedAt) : editionTitle(row) + '-第' + row.version + '版';
    await action.run(async signal => {
      const controller = new AbortController();
      pendingDownload.current = {category:row?.category || 'employees', controller};
      const requestSignal = AbortSignal.any([signal,controller.signal]);
      let blob;
      try {
        blob = await api.request(base + '/' + path + '/download?format=' + format,{signal:requestSignal,responseType:'blob', headers:{Accept:format === 'json' ? 'application/json' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}});
      } catch (error) {
        if (!requestSignal.aborted) throw error;
        return;
      } finally {
        pendingDownload.current = null;
      }
      if (requestSignal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href=url; link.download=businessFileName(title,'主数据',format);
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      return '已发起下载。';
    });
  }
  const rows = (resource.data?.rows || []).filter(row => me.categoryGrants.includes(row.category));
  const labels = Object.fromEntries((me.categories || []).map(({key,label})=>[key,label]));
  const name = key => display(labels[key] || categoryNames[key] || '主数据类别');
  return <><Feedback action={action}/>{me.categoryGrants.includes('employees') && (!selectedCategory || selectedCategory === 'employees') &&
    <section className="panel"><div className="section-head"><h2>当前完整员工名录</h2><div className="inline-actions"><button disabled={action.busy} onClick={()=>download(null,'xlsx')}>下载完整名录表格</button><button disabled={action.busy} onClick={()=>download(null,'json')}>下载完整名录数据文件</button></div></div></section>}
    <section className="panel"><div className="section-head"><h2>已发布记录</h2><button onClick={() => {setCategory('');setDetail(null);onRefreshAccess();}}>刷新</button></div>
    <div className="tools"><label>主数据类别　<select value={selectedCategory} onChange={e=>{setCategory(e.target.value);setDetail(null);action.clear();}}><option value="">全部授权类别</option>{me.categoryGrants.map(key=><option value={key} key={key}>{name(key)}</option>)}</select></label></div>
    {resource.data ? <Table label="已发布记录" rows={rows} columns={ [['类别',r=>name(r.category)],['发布内容',r=><>{editionTitle(r)}{r.category === 'inventory' && <div className="muted">{display(r.objectKey)}</div>}</>],['发布类型／版本',r=>isEmployeeChange(r) ? '员工变更' : '第 ' + r.version + ' 版'],['发布时间',r=>dateTime(r.publishedAt)],['记录数','rowCount'],['领取',r=><div className="inline-actions"><button onClick={()=>setDetail(r)}>查看</button><button disabled={action.busy} onClick={()=>download(r,'xlsx')}>下载表格</button><button disabled={action.busy} onClick={()=>download(r,'json')}>下载数据文件</button></div>]] } empty={me.categoryGrants.length ? '当前授权类别暂无已发布版本。' : '当前账号尚未获得类别领取权。'}/> : <Loading resource={resource}/>}</section>
    {detail && me.categoryGrants.includes(detail.category) && <section className="panel"><div className="section-head"><h2>{editionTitle(detail)}{isEmployeeChange(detail) ? ' · '+dateTime(detail.publishedAt) : ' · 第 '+detail.version+' 版'}</h2><button onClick={()=>setDetail(null)}>关闭内容</button></div><EditionDetail key={detail.id} api={api} id={detail.id} onPrevious={id=>{const prior=rows.find(r=>r.id===id);if(prior)setDetail(prior);}}/></section>}<EnterpriseFileEditions api={api} configured={fileSetup} onPublished={resource.reload}/></>;
}

function StockMappings({api, stock, canRegister}) {
  const url = inventory + '/' + encodeURIComponent(stock.code) + '/mappings';
  const resource = useResource(api, url);
  const action = useAction();
  const draft = useDraft();
  function save(event) {
    event.preventDefault();
    action.run(async signal => {
      await api.request(url, {method:'POST',body:draft.values,signal});
      if (signal.aborted) return;
      draft.reset(); resource.reload();
      return '账套编码对应关系已登记。';
    });
  }
  return <><h3>用友账套编码对应关系</h3><Feedback action={action}/>
    {resource.data ? <Table label="账套映射" rows={resource.data.rows} rowKey={r=>r.accountSet} columns={ [['账套','accountSet'],['用友存货编码','erpCode'],['登记依据','basis']] }/> : <Loading resource={resource}/>}
    {canRegister && <form onSubmit={save}><fieldset disabled={action.busy}><div className="fields">
      {[['accountSet','账套'],['erpCode','用友存货编码'],['basis','登记依据']].map(([key,label])=><Field key={key} label={label} value={draft.values[key]} onChange={v=>draft.change(key,v)} required/>)}</div>
      <button className="primary">登记账套映射</button></fieldset></form>}</>;
}

function StockForm({api, setup, stock, onSaved, onCancel}) {
  const hasCurrentRule = setup.rules.some(r => r.categoryName === stock?.categoryName);
  const rules = !stock || hasCurrentRule ? setup.rules : [...setup.rules,{
    categoryName:stock.categoryName, identityFields:Object.keys(stock.identityValues || {}),
    basis:'沿用原档分类及已登记的识别属性。'
  }];
  const draft = useDraft(stock ? {code:stock.code, name:stock.name,categoryName:stock.categoryName,specification:stock.specification,aliases:stock.aliases || [],replacesCode:stock.replacesCode || "",unit:stock.unit,status:stock.status,identityValues:stock.identityValues || {}, expectedVersion:stock.version} : {identityValues:{},status:'active'});
  const [preview,setPreview] = useState(null);
  const [distinctReason,setReason] = useState('');
  const [requestId,setRequestId] = useState(null);
  const action = useAction();
  const rule = rules.find(r=>r.categoryName===draft.values.categoryName);
  function change(key,value) {
    setPreview(null);setRequestId(null);setReason('');action.clear();
    draft.change(key,value);
  }
  function validate(event) {
    event.preventDefault();
    action.run(async signal => {
      const result = await api.request(inventory + '/preview', {method:'POST',body:draft.values,signal});
      if (signal.aborted) return;
      setPreview(result);setRequestId(crypto.randomUUID());
    });
  }
  function confirm(event) {
    event.preventDefault();
    action.run(async signal => {
      const result = await api.request(inventory + '/confirm',{method:'POST',body:{...draft.values,check:preview.check,requestId,confirmed:true,distinctReason},signal});
      if (signal.aborted) return;
      draft.reset(); onSaved('存货 ' + display(result.code) + ' 已发布第 ' + result.version + ' 版。');
    });
  }
  return <section className="panel editor"><div className="section-head"><h2>{stock ? '更正存货 · ' + display(stock.code) : '新建存货档案'}</h2><button disabled={action.busy} onClick={()=>{if(draft.canDiscard()) onCancel();}}>取消编辑</button></div>
    <Feedback action={action}/>
    {!rules.length ? <p className="notice">尚无已登记的存货分类编码规则，暂时无法生成正式编码。</p>
      : <form onSubmit={validate}><fieldset disabled={action.busy}><div className="fields">
        <Field label="存货名称" required value={draft.values.name} onChange={v=>change('name',v)}/>
        <Field label="存货分类" required options={rules.map(r=>[r.categoryName,display(r.categoryName)])} value={draft.values.categoryName} onChange={v=>{change('categoryName',v);draft.change('identityValues',{});}}/>
        <Field label="别名（每行一个）" area value={(draft.values.aliases || []).join('\n')} onChange={v=>change('aliases',v ? v.split('\n') : [])}/>
        {!stock && <Field label="替代的原存货编码" value={draft.values.replacesCode} onChange={v=>change('replacesCode',v)}/>}
        <Field label="规格型号" value={draft.values.specification} onChange={v=>change('specification',v)}/>
        <Field label="存货状态" required options={Object.entries(stockStates)} value={draft.values.status} onChange={v=>change('status',v)}/>
        <Field label="计量单位" required value={draft.values.unit} onChange={v=>change('unit',v)}/>
        {rule?.identityFields.map(field=><Field key={field} label={display(field)} required value={draft.values.identityValues[field]} onChange={v=>change('identityValues',{...draft.values.identityValues,[field]:v})}/>)}
        <Field label={stock ? '更正原因' : '建档依据'} required value={draft.values.reason} onChange={v=>change('reason',v)} area/>
      </div>{rule && <p className="muted">编码依据　{display(rule.basis)}</p>}<button disabled={!rule} className="primary">核对档案及重复存货</button></fieldset></form>}
    {preview && <form onSubmit={confirm} className="review"><fieldset disabled={action.busy}><h3>建档核对结果</h3>
      {preview.changes.length > 0 && <Table label="本次变更" rows={preview.changes} rowKey={(_,i)=>i} columns={ [['变更字段','field'],['原值','before'],['新值','after']] }/>}
      {preview.candidates.length ? <><h3>相近存货</h3><Table label="相近存货" rows={preview.candidates} rowKey={r=>r.code} columns={ [['存货编码','code'],['存货名称','name'],['分类','categoryName'],['规格','specification'],['计量单位','unit'],['状态',r=>stockStates[r.status]],['匹配情况',r=>r.match==='exact'?'完全匹配':'相近']] }/>
        <Field label="与相近存货的区别及依据" area required value={distinctReason} onChange={v=>setReason(v)}/></> : <p>未发现相近存货。</p>}
      <button className="primary">{stock ? '确认保存并发布新版' : '确认建档并发布'}</button></fieldset></form>}</section>;
}

export function EnterpriseInventory({api, me, setup, onSetupChanged}) {
  const [query,setQuery] = useState('');
  const [search,setSearch] = useState('');
  const [editing,setEditing] = useState(null);
  const [stock,setStock] = useState(null);
  const [message,setMessage] = useState('');
  const canSearch = me.canConfirmInventory || setup.canRegisterMapping;
  const list = useResource(api, canSearch && inventory + '/search?q=' + encodeURIComponent(search));
  return <>{message && <p className="notice success" role="status">{message}</p>}
    {editing && <StockForm key={editing.code || 'new'} api={api} stock={editing.code ? editing : null} setup={setup} onCancel={()=>setEditing(null)} onSaved={msg=>{setEditing(null);setMessage(msg);list.reload();}}/>}
    {stock && <section className="panel editor"><div className="section-head"><h2>{display(stock.name)} · {display(stock.code)}</h2><button onClick={()=>{if(window.confirm('关闭该存货的账套登记区域？'))setStock(null);}}>关闭账套登记</button></div><StockMappings api={api} key={stock.code} stock={stock} canRegister={setup.canRegisterMapping}/></section>}
    {canSearch && <section className="panel"><div className="section-head"><h2>存货档案</h2>{me.canConfirmInventory && <button className="primary" disabled={Boolean(editing || stock)} onClick={()=>{setEditing({});setMessage('');}}>新建存货</button>}</div>
    <form className="tools" onSubmit={e=>{e.preventDefault(); setSearch(query.trim()); list.reload();}}><input type="search" aria-label="查找存货" placeholder="输入存货名称、编码或规格" value={query} onChange={e=>setQuery(e.target.value)}/><button>查找</button></form>
    {list.data ? <Table label="存货档案" rows={list.data.rows} rowKey={r=>r.code} columns={ [['存货编码','code'],['存货名称','name'],['分类','categoryName'],['规格型号','specification'],['计量单位','unit'],['状态',r=>stockStates[r.status]],['版本','version'],['操作',r=><div className="inline-actions">{me.canConfirmInventory && <button disabled={Boolean(stock||editing)} onClick={()=>{setEditing(r);setMessage('');}}>更正</button>}<button disabled={Boolean(stock||editing)} onClick={()=>{setStock(r);setMessage('');}}>账套映射</button></div>]] } empty="未查到存货档案。"/> : <Loading resource={list}/>}</section>}
    {setup.canMaintainRules && <EnterpriseStockRules api={api} onSaved={onSetupChanged}/>}</>;
}
