import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createApiClient} from './api.js';
import {readAuthenticatedSession} from './sessionGate.js';
import {PasswordChange} from './PasswordChange.jsx';
import {FormField, InputProtection, StatusPanel, useInputProtection, useUnsavedInput} from './components.jsx';
import {userMessage} from './businessPresentation.js';
import {pages, navigationGroups, canVisit} from './protocol.js';
import {EnterpriseRegistry} from './EnterpriseRegistry.jsx';
import {EnterpriseAccounts, EnterprisePermissions, DirectoryAccess} from './EnterpriseAccounts.jsx';
import {EnterpriseEditions, EnterpriseInventory} from './EnterpriseEditions.jsx';
import {Loading, display, useResource} from './EnterpriseShared.jsx';
import './foundation/tokens.css';
import './foundation/components.css';
import './enterprise.css';

function Login({ api, expired, notice, onLoggedIn }) {
  const [loginName, setLoginName] = useState('');
  const [password, setPassword] = useState('');
  const [dirty, setDirty] = useUnsavedInput();
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const next = { loginName: !loginName.trim() ? '请填写工号或登录名。' : '', password: !password ? '请填写密码。' : '' };
    setErrors(next);
    if (next.loginName || next.password) { document.getElementById(next.loginName ? 'login-name' : 'login-password').focus(); return; }
    setBusy(true); setError(null);
    const controller = new AbortController(); active.current = controller;
    let loginAccepted = false;
    try {
      api.resetSession();
      await api.request('/api/org/login', { method: 'POST', body: { loginName: loginName.trim(), password }, signal: controller.signal });
      loginAccepted = true;
      const authenticated = await readAuthenticatedSession(api, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setDirty(false); setPassword(''); onLoggedIn(authenticated);
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure.status === 401 && !loginAccepted ? '工号或密码不正确，请核对后重试。' : failure.message);
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <main className="login-layout">
    <section className="login-intro">
      <div className="brand"><img src="/logo.png" alt="" /><span>主数据管理平台</span></div>
      <h1>企业主数据<br/>管理与发放</h1>
      <p>盘点企业数据对象，维护标准和质量记录，按类别发布与领取主数据。</p>
    </section>
    <section className="login-card" aria-labelledby="login-title">
      <h2 id="login-title">{expired ? '请重新登录' : '登录主数据管理平台'}</h2>
      <p className="muted">{expired ? (notice || '登录状态已失效，请重新核对身份后继续。') : '沿用现有工号或登录名及密码。'}</p>
      <form onSubmit={submit} noValidate aria-busy={busy}>
        <FormField id="login-name" label="工号或登录名" autoComplete="username" value={loginName} disabled={busy} error={errors.loginName} onChange={e => { setLoginName(e.target.value); setDirty(Boolean(e.target.value || password)); }} />
        <FormField id="login-password" label="密码" type="password" autoComplete="current-password" value={password} disabled={busy} error={errors.password} onChange={e => { setPassword(e.target.value); setDirty(Boolean(loginName || e.target.value)); }} />
        {error && <StatusPanel kind="error" title="登录未完成">{userMessage(error)}</StatusPanel>}
        {dirty && <p className="input-notice">输入尚未提交，仅保留在当前页面。</p>}
        <button className="primary full" type="submit" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
      </form>

    </section>
  </main>;
}

const home = '/app/workbench';
const routeDescriptions = {
  catalog:'从企业盘点记录中识别主数据对象，登记归口、来源与使用情况。',
  standards:'按适用制度登记标准内容、批准凭据、生效日期与版本。',
  quality:'记录质量问题、整改措施及复核结果。主数据管理制度明确前，暂不设置治理工作流。',
  inventory:'3000 首次建档并生成正式编码，确认保存即发布。各用友账套分别登记对应编码。',
  editions:'按授权类别领取主数据。可下载当前完整员工名录，也可单独领取员工变更记录。',
  accounts:'办理人员账号，维护每个账号可领取的主数据类别。',
  'directory-access':'行政人事部为员工账号办理 3130 目录只读权、维护权及撤销。'
};
function getPath() {
  const path = window.location.pathname.replace(/\/$/, '');
  return path === '/app' || path === '/app/permissions' ? home : path;
}

function Workspace({api, user, onLogout, onPasswordChanged, logoutError, loggingOut}) {
  const who = useResource(api, '/api/master/accounts/me', {retainWhileLoading:true});
  const inventorySetup = useResource(api, '/api/master/editions/inventory/setup', {retainWhileLoading:true});
  const setup = inventorySetup.data;
  const [path,setPath] = useState(getPath);
  const guard = useInputProtection();
  const index = useRef(0);
  const undo = useRef(false);
  const heading = useRef(null);
  useEffect(() => {
    const update = () => {who.reload(); inventorySetup.reload();};
    window.addEventListener('focus',update);
    return () => window.removeEventListener('focus',update);
  },[who.reload,inventorySetup.reload]);
  useEffect(() => {
    window.history.replaceState({...window.history.state,mdmIndex:0},'');
    const back = event => {
      if (undo.current) {undo.current=false;return;}
      const next = event.state?.mdmIndex ?? 0;
      if (!guard.confirmLeave() && next !== index.current) {
        undo.current=true;window.history.go(index.current-next);return;
      }
      index.current=next; who.reload(); setPath(getPath());
    };
    window.addEventListener('popstate',back);
    return () => window.removeEventListener('popstate',back);
  },[guard,who.reload]);
  useEffect(() => {document.title = (pages[path] || '工作台') + ' · 企业主数据管理平台';heading.current?.focus();},[path]);
  function navigate(event, target) {
    if(event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if(path===target || !guard.confirmLeave()) return;
    window.history.pushState({mdmIndex:++index.current},'',target); who.reload(); setPath(target);
  }
  const page = path.slice('/app/'.length);
  const me = who.data;
  const groups = navigationGroups.map(group => ({...group,items:group.items.filter(item => me && canVisit(item.serverPath.slice(1),me,setup))})).filter(group => group.items.length);
  const shortcuts = groups.map(group => ({...group,items:group.items.filter(item => item.serverPath!=='/editions')})).filter(group => group.items.length);
  function link(target, title, className) {
    return <a key={target} href={target} onClick={e=>navigate(e,target)} aria-current={path===target?'page':undefined} className={className}>{title}</a>;
  }
  const allowed = me && pages[path] && canVisit(page,me,setup);
  function body() {
    if (!me) return <Loading resource={who}/>;
    if (page==='inventory' && !setup) return <Loading resource={inventorySetup}/>;
    if (!allowed) return <p className="notice" role="alert">当前账号无权访问该页面。</p>;
    if (page === 'password') return <PasswordChange api={api} user={user} onChanged={onPasswordChanged}/>;
    if (['catalog','standards','quality'].includes(page)) return <EnterpriseRegistry key={page} api={api} page={page}/>;
    if (page==='inventory') return <EnterpriseInventory api={api} me={me} setup={setup} onSetupChanged={inventorySetup.reload}/>;
    if (page==='editions') return <EnterpriseEditions api={api} me={me} onRefreshAccess={who.reload}/>;
    if (page==='accounts') return <EnterpriseAccounts api={api} me={me} onRightsChanged={who.reload}/>;
    if (page==='directory-access') return <DirectoryAccess api={api}/>;
    return <>
      {inventorySetup.error && <Loading resource={inventorySetup}/>}
      <EnterprisePermissions me={me} setup={setup} action={link('/app/editions','查看已发布版本','primary ui-button')}>
        {shortcuts.length>0 && <div className="home-grid">{shortcuts.map(group=><section key={group.code} className="panel ui-panel"><h2>{group.title}</h2>{group.items.map(item=><div className="home-link" key={item.href}>{link(item.href,item.title)}<p>{routeDescriptions[item.serverPath.slice(1)]}</p></div>)}</section>)}</div>}
      </EnterprisePermissions>
    </>;
  }
  return <div className="mdm-shell ui-shell"><a className="skip-link" href="#main">跳到主要内容</a>
    <header className="topbar"><div className="brand"><img alt="" src="/logo.png"/><span>企业主数据管理平台</span></div><div className="identity"><strong>{display(user.personName || user.name || user.employeeNo || '当前账号')}</strong>{user.departmentName && <span>{display(user.departmentName)}</span>}{link('/app/password','修改密码')}<button disabled={loggingOut} onClick={onLogout}>退出登录</button></div></header>
    <aside className="side"><nav aria-label="功能导航">{link(home,'工作台与权限','home-nav')}{groups.map(group=><section key={group.code}><h2>{group.title}</h2>{group.items.map(item=>link(item.href,item.title))}</section>)}</nav></aside>
    <main className="content" id="main" key={path}><header className="page-head"><h1 ref={heading} tabIndex={-1}>{pages[path] || '页面不可用'}</h1>{routeDescriptions[page] && <p>{routeDescriptions[page]}</p>}</header>
      {logoutError && <p className="notice danger" role="alert">{userMessage(logoutError)}</p>}{body()}</main></div>;
}

function App() {
  const [session,setSession] = useState({state:'loading'});
  const [refresh,setRefresh] = useState(0);
  const [logoutError,setLogoutError] = useState(null);
  const [loggingOut,setLoggingOut] = useState(false);
  const guard = useInputProtection();
  const [api] = useState(() => createApiClient({onUnauthorized:() => setSession({state:'expired'})}));
  const afterPassword = useCallback(() => {
    api.resetSession();setSession({state:'expired',notice:'密码已修改，请使用新密码重新登录。'});
  },[api]);
  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      try {
        const sessionInfo = await api.request('/api/org/session',{signal:controller.signal});
        const next = sessionInfo.authenticated ? await readAuthenticatedSession(api,{signal:controller.signal}) : {state:'anonymous'};
        if (!controller.signal.aborted) setSession(next);
      } catch (error) {
        if (!controller.signal.aborted) setSession(error.status===401 ? {state:'expired'} : {state:'error',error});
      }
    }
    restore();
    return () => controller.abort();
  },[api,refresh]);
  async function logout() {
    if (loggingOut || !guard.confirmLeave()) return;
    setLoggingOut(true);setLogoutError(null);
    try {
      await api.request('/api/org/logout',{method:'POST'});api.resetSession();setSession({state:'anonymous'});
    } catch(error) {setLogoutError(error);} finally {setLoggingOut(false);}
  }
  if (session.state==='ready') return <Workspace api={api} user={session.user} onLogout={logout} onPasswordChanged={afterPassword} logoutError={logoutError} loggingOut={loggingOut}/>;
  if (session.state==='password-required') return <main className="startup"><PasswordChange api={api} user={session.user} required onChanged={afterPassword} onLogout={logout}/>{logoutError && <p role="alert">{userMessage(logoutError)}</p>}</main>;
  if (session.state==='loading') return <main className="startup"><p role="status">正在核对登录状态…</p></main>;
  if (session.state==='error') return <main className="startup"><StatusPanel kind="error" title="登录状态读取失败" onRetry={()=>{setSession({state:'loading'});setRefresh(v=>v+1);}}>{userMessage(session.error)}</StatusPanel></main>;
  return <Login api={api} expired={session.state==='expired'} notice={session.notice} onLoggedIn={next=>{setLogoutError(null);setSession(next);}}/>;
}
createRoot(document.getElementById('root')).render(<InputProtection><App/></InputProtection>);
