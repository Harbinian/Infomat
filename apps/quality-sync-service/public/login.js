'use strict';
const field = id => document.getElementById(id);
let submitting = false;
function showFeedback(message, failed = false) {
  const note=field('login-feedback');
  note.textContent=message;
  note.className=failed ? 'feedback error' : 'feedback';
  note.hidden=!message;
}
function setAlternate() {
  const active=field('alternate').checked;
  field('qinzhe-identity').hidden=!active;
  field('qinzhe-identity').disabled=!active || submitting;
  if (!active) { field('qinzhe-username').value=''; field('qinzhe-password').value=''; }
}
field('alternate').addEventListener('change',setAlternate);
field('login-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (submitting) return;
  const input = {username:field('username').value,password:field('password').value};
  if (field('alternate').checked) {
    input.qinzheUsername=field('qinzhe-username').value;
    input.qinzhePassword=field('qinzhe-password').value;
  }
  submitting=true;
  for (const control of field('login-form').elements) control.disabled=true;
  showFeedback('正在验证数据库身份…');
  try {
    const r=await fetch('/api/login',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},body:JSON.stringify(input)});
    const data=await r.json().catch(()=>null);
    if (!r.ok || data?.authenticated !== true) {
      showFeedback(r.status===429 ? '登录尝试过于频繁，请稍后重试。' : r.status===503 ? '数据库登录服务暂时不可用，请稍后重试。' :
        '数据库身份验证失败，请核对账号、密码和数据库访问权限。',true);
      return;
    }
    showFeedback('身份已验证，正在打开工作台…');
    if (['/login','/login.html'].includes(window.location.pathname)) window.location.replace('/');
    else window.location.reload();
  } catch { showFeedback('暂时无法连接登录服务，请重试。',true); }
  finally {
    submitting=false;
    field('password').value=''; field('qinzhe-password').value='';
    for (const control of field('login-form').elements) control.disabled=false;
    setAlternate();
  }
});
setAlternate();
