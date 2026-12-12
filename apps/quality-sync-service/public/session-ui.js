'use strict';
const deskSession = (() => {
  let active=false;
  const signal=typeof BroadcastChannel==='function' ? new BroadcastChannel('quality-platform-session') : null;
  function reload() { window.location.reload(); }
  signal?.addEventListener('message',event=>{ if (active && event.data==='logout') reload(); });
  window.addEventListener('pageshow',event=>{ if (event.persisted) reload(); });
  return {
    configure(status) {
      if (!status?.authRequired) return;
      if (!status.authenticated) { reload(); return; }
      if (active) return;
      active=true;
      const panel=document.getElementById('session-panel');
      const user=document.getElementById('session-user');
      const logout=document.getElementById('logout');
      const note=document.getElementById('session-message');
      user.textContent=typeof status.currentUser === 'string' ? status.currentUser : '';
      panel.hidden=false;
      logout.addEventListener('click',async()=>{
        logout.disabled=true;
        try {
          const response=await fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'quality-sync'},body:'{}',cache:'no-store'});
          if (!response.ok && response.status!==401) throw new Error();
          signal?.postMessage('logout');
          reload();
        } catch { note.textContent='退出失败，请重试。'; logout.disabled=false; }
      });
    },
    check(response) {
      if (active && response.status === 401) { reload(); throw new Error('登录已失效，请重新登录。'); }
    }
  };
})();
