const { error } = require('../mdm-platform/server/directoryContract');

const unavailable = () => error('MDM 登录服务暂不可用，请稍后重试', 'MDM_SESSION_UNAVAILABLE', 503);

function createMdmSessionClient(origin, mdmDatabase, formal) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      !url.port || (formal ? url.port !== '3000' : ['3000','3001'].includes(url.port))) {
    throw new Error('A dedicated loopback MDM origin is required');
  }

  async function request(path, options = {}) {
    try {
      return await fetch(origin + path, { ...options, redirect:'error', signal:AbortSignal.timeout(5000) });
    } catch { throw unavailable(); }
  }

  async function logout(cookie) {
    const token = await request('/api/csrf-token', { headers:{cookie} });
    if (!token.ok) return;
    const { csrfToken } = await token.json();
    const result = await request('/api/org/logout', { method:'POST', headers:{cookie, 'X-CSRF-Token':csrfToken} });
    if (!result.ok) throw unavailable();
    await result.body?.cancel();
  }

  return {
    async verifyPeer() {
      const response = await request(formal ? '/api/directory/formal-peer' : '/api/directory/isolated-peer');
      if (!response.ok) throw unavailable();
      const peer = await response.json();
      if (formal ? peer.deploymentId !== formal.deploymentId : peer.instance !== mdmDatabase) throw unavailable();
    },
    async login({loginName, password}) {
      const response = await request('/api/org/login', { method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({loginName,password}) });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) throw error('工号或密码错误', 'DIRECTORY_LOGIN_REJECTED', 401);
        if (response.status === 400) throw error('请核对工号和密码格式', 'DIRECTORY_LOGIN_INPUT_INVALID', 400);
        if (response.status === 429) throw error('登录尝试过多，请稍后重试', 'DIRECTORY_LOGIN_RATE_LIMITED', 429);
        throw unavailable();
      }
      const cookie = response.headers.getSetCookie().find(value => value.startsWith('infomat.mdm.sid='))?.split(';',1)[0];
      if (!cookie) throw unavailable();
      if ((await response.json()).mustChangePassword) {
        await logout(cookie).catch(() => {});
        throw error('请先在 MDM 平台完成首次密码修改', 'DIRECTORY_PASSWORD_CHANGE_REQUIRED', 403);
      }
      return cookie;
    },
    async current(cookie, {checkPassword=false} = {}) {
      const response = await request('/api/org/session', { headers:{cookie} });
      if ([401,403].includes(response.status)) { await response.body?.cancel(); return null; }
      if (!response.ok) throw unavailable();
      const data = await response.json();
      if (data.authenticated !== true) return null;
      // Session lookup is also available during mandatory password changes.
      // Delegated sessions did not pass through this client's login check.
      if (checkPassword) {
        if (data.user?.accountStatus !== 'active' || data.user.mustChangePassword) return null;
        const password = await request('/api/org/me/password-status', { headers:{cookie} });
        if ([401,403].includes(password.status)) { await password.body?.cancel(); return null; }
        if (!password.ok) throw unavailable();
        if ((await password.json()).is_default_password !== false) return null;
      }
      return data.user;
    },
    logout
  };
}

module.exports = { createMdmSessionClient };
