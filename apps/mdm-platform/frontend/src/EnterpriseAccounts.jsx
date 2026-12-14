import {useState} from 'react';
import {Feedback, Loading, Table, categoryNames, display, useAction, useResource} from './EnterpriseShared.jsx';

const base = '/api/master/accounts';
const statuses = {none: '尚未开户',pending_activation: '待激活',active: '已启用',locked: '已锁定',disabled: '已停用'};
const commands = {open: '开户',activate: '激活账号',enable: '启用账号',disable: '停用账号','reset-password': '重置密码'};
const byState = {none: ['open'],pending_activation: ['activate','disable','reset-password'],active: ['disable','reset-password'],locked: ['enable','disable','reset-password'],disabled: ['enable','reset-password']};

export function EnterpriseAccounts({api, me, onRightsChanged}) {
  const resource = useResource(api, base, {retainWhileLoading:true});
  const action = useAction();
  const [search,setSearch] = useState('');
  const [state,setState] = useState('');
  const [selected,setSelected] = useState(null);
  const [receipt,setReceipt] = useState(null);
  const [showSecret,setShowSecret] = useState(false);
  if (!resource.data) return <Loading resource={resource}/>;
  const {accounts, categories} = resource.data;
  const account = accounts.find(r => r.personId === selected);
  const rows = accounts.filter(r => (!state || state === r.status) && [r.employeeNo,r.name,r.departmentName].some(v => String(v ?? '').includes(search.trim())));
  function select(personId) { setSelected(personId); setReceipt(null); setShowSecret(false); action.clear(); }
  function manage(operation) {
    const text = commands[operation];
    if (!window.confirm('确认对' + display(account.name) + '办理' + text + '？')) return;
    action.run(async signal => {
      const result = await api.request(base + '/' + encodeURIComponent(account.personId) + '/' + operation, {method:'POST',body:{expectedStatus:account.status,expectedAccountId:account.accountId,expectedAuthVersion:account.authVersion},signal});
      if (signal.aborted) return;
      setReceipt(result.initialPassword || null); setShowSecret(false); resource.reload();
      return text + '已办理。';
    });
  }
  function grant(category) {
    const current = account.categoryGrants.includes(category.key);
    const text = (current ? '撤销' : '授予') + display(account.name) + '的' + display(category.label) + '领取权';
    if (!window.confirm('确认' + text + '？本次确认后立即生效。')) return;
    action.run(async signal => {
      await api.request(base + '/' + encodeURIComponent(account.personId) + '/grants/' + encodeURIComponent(category.key), {method:'PUT',body:{granted:!current,expectedGranted:current,expectedGrantRevision:account.grantRevisions?.[category.key] || "0",expectedAccountId:account.accountId},signal});
      if (signal.aborted) return;
      setReceipt(null); resource.reload(); if(account.personId===me.personId) onRightsChanged();
      return '已' + text + '。';
    });
  }
  return <><Feedback action={action}/>{account && <section className="panel editor"><div className="section-head"><h2>{display(account.name)} · 账号办理</h2><button disabled={action.busy} onClick={() => select(null)}>关闭详情</button></div>
    <p>{display(account.employeeNo)}　{display(account.departmentName)}　<span className="tag">{statuses[account.status]}</span></p>
    {me.canManageAccounts && <div className="actions">{(byState[account.status] || []).filter(key => key !== 'disable' || account.personId !== me.personId).map(key => <button key={key} disabled={action.busy} onClick={() => manage(key)}>{commands[key]}</button>)}</div>}
    {receipt && <div className="notice" role="status"><strong>本次临时密码</strong>　{showSecret ? <output>{receipt}</output> : '已生成'}　<button onClick={() => setShowSecret(!showSecret)}>{showSecret ? '隐藏临时密码' : '查看临时密码'}</button>　<button onClick={() => setReceipt(null)}>收起并清除</button></div>}
    {me.canGrantCategories && account.accountId && <><h3>类别领取授权</h3><div className="grant-list">{categories.map(category => {
      const granted = account.categoryGrants.includes(category.key);
      return <div key={category.key}><strong>{display(category.label)}</strong><span>{granted ? '已授权' : '未授权'}</span><button disabled={action.busy || (!granted && category.grantable === false)} onClick={() => grant(category)}>{granted ? '撤销领取权' : '授予领取权'}</button></div>;
    })}</div></>}</section>}
    <section className="panel"><div className="section-head"><h2>人员账号</h2><button disabled={action.busy} onClick={resource.reload}>刷新</button></div>
    <div className="tools"><input type="search" aria-label="查找账号" placeholder="按姓名、工号或部门查找" value={search} onChange={e=>setSearch(e.target.value)}/>
    <select aria-label="账号状态" value={state} onChange={e=>setState(e.target.value)}><option value="">全部状态</option>{Object.entries(statuses).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></div>
    <Table label="人员账号" rows={rows} rowKey={r => r.personId} columns={ [['工号','employeeNo'],['姓名','name'],['部门','departmentName'],['账号状态', r => <span className="tag">{statuses[r.status]}</span>],['已授权类别',r => r.categoryGrants.map(k => categories.find(c=>c.key===k)?.label || categoryNames[k]).filter(Boolean).join('、') || '无'],['操作',r => <button disabled={action.busy} onClick={() => select(r.personId)}>查看并办理</button>]] } empty="没有符合条件的人员账号。"/></section></>;
}

const directoryLevels = {none:'无目录权限',read:'目录只读',maintain:'目录维护'};
export function DirectoryAccess({api}) {
  const url = base + '/directory-access';
  const resource = useResource(api,url,{retainWhileLoading:true});
  const action = useAction();
  const [search,setSearch] = useState('');
  if (!resource.data) return <Loading resource={resource}/>;
  const rows = resource.data.accounts.filter(row => [row.employeeNo,row.name,row.departmentName].some(v=>String(v ?? '').includes(search.trim())));
  function decide(row,level) {
    const verb = level === 'none' ? '撤销目录访问权限' : '授予' + directoryLevels[level] + '权限';
    if (!window.confirm('确认为'+row.name+'（'+row.employeeNo+'）'+verb+'？')) return;
    action.run(async signal => {
      try {
        await api.request(url+'/'+row.accountId,{method:'PUT',body:{level,expectedRevision:row.revision},signal});
        return '已为'+row.name+verb+'。';
      } finally {if (!signal.aborted) resource.reload();}
    });
  }
  return <><Feedback action={action}/><section className="panel"><h2>员工账号的目录权限</h2>
    <p>只读账号可查询组织和员工基础信息。维护账号还可更改目录、读取联系方式和查阅变更记录。首次办理前，3130 沿用该账号原有的授权。</p>
    <div className="tools"><input type="search" aria-label="查找目录账号" placeholder="按工号、姓名或部门查找" value={search} onChange={e=>setSearch(e.target.value)}/><button onClick={resource.reload}>刷新</button></div>
    <Table label="员工目录权限" rows={rows} rowKey={r=>r.accountId} columns={[
      ['工号','employeeNo'],['姓名','name'],['部门','departmentName'],['账号状态',r=>statuses[r.status]],
      ['目录权限',r=>directoryLevels[r.level] ?? '沿用既有授权'],['办理',r=><div className="actions">{Object.entries({read:'授予只读',maintain:'授予维护',none:'撤销权限'}).map(([level,title])=>
        <button key={level} disabled={action.busy || r.level===level} onClick={()=>decide(r,level)}>{title}</button>)}</div>]
    ]}/></section></>;
}

const responsibilities = [
  ['数字工程室主管','决定候选对象是否进入企业主数据目录，按类别授予或撤销领取权。','主管确认一次即生效。'],
  ['MDM 管理员','开户、激活、启用、停用和重置密码。','首次激活或密码重置后，由员工本人完成改密。'],
  ['行政人事部目录授权经办人','办理 3130 目录只读、维护权限的授予和撤销。','授权限于组织与员工目录。'],
  ['治理台账经办人','登记盘点对象、标准版本、质量整改记录及主数据使用情况。','标准批准权按适用制度确定。问题复核及关闭依据相应制度登记。'],
  ['数字工程室网络与信息化技术员','新建或更正存货档案，核对生成规则和重复候选。','建档成功或确认保存更正时发布。'],
  ['行政人事','在 3130 维护员工信息。','工号、姓名、所属部门、在职状态的生效变更自动发放。'],
  ['获存货编码规则维护权的人员','按已有依据登记分类、识别属性、历史衔接及编码规则版本。','按规则版本的生效时段使用。'],
  ['获文件类别发布权的人员','上传该类文件，核对标识、字段和记录差异后确认发布。','仅适用于已认定并明确以文件为来源的类别。'],
  ['账套登记人员','按账套登记存货与用友编码的一一对应关系。','3000 建档后登记，发布后可补登账套映射。'],
  ['已获类别领取权的账号','查看和领取授权类别的已发布版本。','账号启用且类别授权有效时可领取。']
];
export function EnterprisePermissions({me, setup, action, children}) {
  const names = me.categoryGrants.map(k => me.categories?.find(c=>c.key===k)?.label || categoryNames[k]).filter(Boolean);
  const scopes = [me.canManageAccounts && '账号办理',me.canGrantCategories && '主数据类别领取授权',me.canGrantDirectoryAccess && '组织与员工目录授权', me.canRecognizeObjects && '目录认定', me.canRecordRegistry && '治理台账登记', me.canConfirmInventory && '存货建档与更正', setup?.canRegisterMapping && '账套映射登记', setup?.canMaintainRules && '存货编码规则登记'].filter(Boolean);
  return <><section className="panel ui-panel">
    <div className="section-head ui-toolbar"><h2>本人当前权限</h2>{action}</div>
    <dl className="facts"><dt>可办理事项</dt><dd>{scopes.join('、') || '暂无专项办理权限'}</dd><dt>可领取类别</dt><dd>{names.join('、') || '尚未获得类别领取权'}</dd></dl></section>
    {children}
    <section className="panel matrix ui-panel"><h2>平台职责矩阵</h2><Table label="平台职责矩阵" rows={responsibilities} rowKey={r=>r[0]} columns={ [['岗位或身份',r=>r[0]],['可办理事项',r=>r[1]],['生效与适用范围',r=>r[2]]] }/></section></>;
}
