// Shared request and page contracts for Express and the current Vite frontend.
(function(root,factory){ const value=factory(); root.MdmProtocol=value; if(typeof module==='object'&&module.exports)module.exports=value; })(typeof globalThis!=='undefined'?globalThis:this,function(){
  const navigationGroups = Object.freeze([
    {code: 'registry', title: '企业主数据管理'},
    {code: 'distribution', title: '数据生成与发放'},
    {code: 'administration', title: '账号与权限'}
  ].map(Object.freeze));
  const pages = Object.freeze([
    ['/', '工作台', null],
    ['/workbench', '工作台', null],
    ['/catalog', '主数据目录', 'registry'],
    ['/standards', '标准版本', 'registry'],
    ['/quality', '质量台账', 'registry'],
    ['/inventory', '存货维护', 'distribution'],
    ['/editions', '版本领取', 'distribution'],
    ['/accounts', '账号与领取授权', 'administration'],
    ['/directory-access', '组织与员工目录授权', 'administration'],
    ['/permissions', '职责与权限', 'administration'],
    ['/password', '修改本人密码', null]
  ].map(([serverPath, title, group], index) => Object.freeze({
    href: '/app' + serverPath, serverPath, title, group, navigation: group ? index : null
  })));
  function aborted() { return new DOMException('Request replaced', 'AbortError'); }
  function waitFor(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(aborted());
    return new Promise((resolve, reject) => {
      const cancel = () => { signal.removeEventListener('abort', cancel); reject(aborted()); };
      signal.addEventListener('abort', cancel, { once: true });
      promise.then(value => { signal.removeEventListener('abort', cancel); resolve(value); }, error => { signal.removeEventListener('abort', cancel); reject(error); });
    });
  }
  // A session belongs to one client. A cancelled waiter never cancels another
  // caller's shared CSRF read; only invalidation or reset owns that cancellation.
  function createRequestSession() {
    let generation = 0, tokenEpoch = 0, token = null, pending = null;
    const loads = new Set();
    function invalidate() {
      tokenEpoch++; token = null; pending = null;
      for (const controller of loads) controller.abort();
      loads.clear();
    }
    return Object.freeze({
      get generation() { return generation; },
      reset() { generation++; invalidate(); },
      invalidateToken: invalidate,
      csrf(load, { share = true, signal } = {}) {
        if (signal?.aborted) return Promise.reject(aborted());
        if (token) return Promise.resolve(token);
        const started = generation, startedEpoch = tokenEpoch;
        if (!pending || !share) {
          const controller = new AbortController(); loads.add(controller);
          const attempt = Promise.resolve().then(() => load({ signal: controller.signal })).then(value => {
            if (started !== generation || startedEpoch !== tokenEpoch) throw aborted();
            token = value; return value;
          });
          attempt.finally(() => { loads.delete(controller); if (pending === attempt) pending = null; }).catch(() => {});
          if (!share) return waitFor(attempt, signal);
          pending = attempt;
        }
        return waitFor(pending, signal);
      }
    });
  }
  class RequestError extends Error {
    constructor(status, body, code) {
      const receipt = errorReceipt(status, body);
      super(receipt.message);
      Object.assign(this, receipt, { body, code: code || receipt.code });
      this.name = 'RequestError';
    }
  }
  function apiPath(input, origin) {
    const value = typeof input === 'string' ? input : input?.url;
    if (typeof value !== 'string' || /[\\\s]/.test(value) || value.includes('..')) throw new Error('Only same-origin API paths are allowed.');
    let path = value;
    if (!value.startsWith('/api/')) {
      if (!origin) throw new Error('Only same-origin API paths are allowed.');
      const url = new URL(value, origin);
      if (url.origin !== origin) throw new Error('Only same-origin API paths are allowed.');
      path = url.pathname + url.search;
    }
    if (!path.startsWith('/api/') || path.includes('#')) throw new Error('Only same-origin API paths are allowed.');
    // Reject encoded traversal and backslashes before sending credentials.
    let decoded;
    try { decoded = decodeURIComponent(path.split('?')[0]); } catch { throw new Error('Only same-origin API paths are allowed.'); }
    if (decoded.includes('..') || decoded.includes('\\')) throw new Error('Only same-origin API paths are allowed.');
    return path;
  }
  // Transport, cancellation, CSRF, response ownership and authentication are
  // implemented once. UI adapters only choose encoding and error presentation.
  // Construction does no IO; fetch and timers can be injected for isolated tests.
  function createRequestClient({ fetchImpl = globalThis.fetch, onUnauthorized = () => {}, timeoutMs = 15000, origin = globalThis.location?.origin, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    const session = createRequestSession();
    const activeContexts = new Set();
    const loginPath = '/api/org/login';
    function resetSession(delivering = null) {
      session.reset();
      // Rejecting a late body alone does not stop its rolling session cookie.
      // End the old transports before a different login can own this client.
      for (const state of activeContexts) {
        // The response reporting expiry keeps its own 401 body. Writes waiting
        // on that CSRF read have sent no business request and receive its error.
        if (state !== delivering && !(delivering && state.waitingForCsrf)) state.controller.abort();
      }
    }
    function context(input, options) {
      const controller = new AbortController();
      const externalSignal = options.signal || (typeof input === 'object' ? input.signal : undefined);
      const signal = externalSignal ? AbortSignal.any([externalSignal, controller.signal]) : controller.signal;
      const timer = timeoutMs > 0 ? setTimer(() => controller.abort(), timeoutMs) : null;
      const state = { path: apiPath(input, origin), generation: session.generation, controller, externalSignal, signal, timer, silentUnauthorized: !!options.silentUnauthorized };
      activeContexts.add(state); return state;
    }
    function guard(state) {
      if (state.signal.aborted || state.generation !== session.generation) throw aborted();
    }
    function settleStatus(response, state) {
      if (response.status === 401 && state.path !== loginPath) {
        resetSession(state);
        // This response may still deliver its own error body. Other responses
        // from the expired session are rejected by their earlier generation.
        state.generation = session.generation;
        onUnauthorized({ url: state.path, silentUnauthorized: state.silentUnauthorized });
      }
      if (response.status === 403) session.invalidateToken();
    }
    function failure(error, state) {
      if (error instanceof RequestError) return error;
      if (state.externalSignal?.aborted || state.generation !== session.generation) return aborted();
      if (error.name === 'AbortError' && !state.controller.signal.aborted) return error;
      return new RequestError(0, null, state.controller.signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR');
    }
    async function readCsrf({ signal }) {
      const state = context('/api/csrf-token', { signal });
      try {
        guard(state);
        const response = await fetchImpl('/api/csrf-token', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: state.signal });
        guard(state);
        const data = await response.json().catch(() => null);
        guard(state); settleStatus(response, state);
        if (!response.ok) throw new RequestError(response.status, data);
        if (!data || typeof data.csrfToken !== 'string' || !data.csrfToken) throw new RequestError(502, data, 'INVALID_RESPONSE');
        return data.csrfToken;
      } catch (error) { throw failure(error, state); }
      finally { activeContexts.delete(state); if (state.timer !== null) clearTimer(state.timer); }
    }
    async function exchange(input, options, state) {
      guard(state);
      const method = String(options.method || (typeof input === 'object' ? input.method : '') || 'GET').toUpperCase();
      const headers = new Headers(options.headers || (typeof input === 'object' ? input.headers : undefined));
      const requestOptions = { ...options, method, headers, credentials: 'same-origin', cache: 'no-store', signal: state.signal };
      for (const key of ['responseType', 'bodyEncoding', 'silentUnauthorized']) delete requestOptions[key];
      if (options.body !== undefined && options.bodyEncoding === 'json') {
        const multipart = typeof FormData !== 'undefined' && options.body instanceof FormData;
        if (!multipart) { headers.set('Content-Type', 'application/json'); requestOptions.body = JSON.stringify(options.body); }
      }
      if (isApiWrite(state.path, method)) {
        state.waitingForCsrf = true;
        try { headers.set('X-CSRF-Token', await session.csrf(readCsrf, { signal: state.signal })); }
        finally { state.waitingForCsrf = false; }
        guard(state);
      }
      const names = { accept: 'Accept', 'content-type': 'Content-Type', 'x-csrf-token': 'X-CSRF-Token' };
      requestOptions.headers = Object.fromEntries(Array.from(headers, ([name, value]) => [names[name] || name, value]));
      const response = await fetchImpl(input, requestOptions);
      guard(state); return response;
    }
    async function request(input, options = {}) {
      // Validate before allocating a timer, so rejected paths own no resources.
      apiPath(input, origin);
      const state = context(input, options);
      try {
        const response = await exchange(input, options, state);
        const responseType = options.responseType || 'json';
        let data;
        if (responseType === 'text-json') {
          const text = await response.text();
          data = {};
          if (text) { try { data = JSON.parse(text); } catch { data = text; } }
        } else {
          data = response.status === 204 ? null : response.ok && responseType === 'blob' ? await response.blob() : await response.json().catch(() => null);
        }
        guard(state); settleStatus(response, state);
        if (!response.ok) throw new RequestError(response.status, data);
        if (data === null && response.status !== 204 && responseType !== 'text-json') throw new RequestError(502, data, 'INVALID_RESPONSE');
        return data;
      } catch (error) { throw failure(error, state); }
      finally { activeContexts.delete(state); if (state.timer !== null) clearTimer(state.timer); }
    }
    function guardedResponse(response, state) {
      const readers = new Set(['text', 'json', 'blob', 'arrayBuffer', 'formData', 'bytes']);
      return new Proxy(response, { get(target, property) {
        if (readers.has(property) && typeof target[property] === 'function') return async (...args) => {
          guard(state); const value = await target[property](...args); guard(state); return value;
        };
        if (property === 'clone') return () => { guard(state); return guardedResponse(target.clone(), state); };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    }
    async function fetch(input, options = {}) {
      apiPath(input, origin);
      const state = context(input, options);
      try {
        const response = await exchange(input, options, state);
        settleStatus(response, state);
        return guardedResponse(response, state);
      } catch (error) { throw failure(error, state); }
      finally { activeContexts.delete(state); if (state.timer !== null) clearTimer(state.timer); }
    }
    async function ensureCsrfToken({ signal } = {}) {
      const state = context('/api/csrf-token', { signal });
      try {
        guard(state);
        const token = await session.csrf(readCsrf, { signal: state.signal });
        guard(state); return token;
      } catch (error) { throw failure(error, state); }
      finally { activeContexts.delete(state); if (state.timer !== null) clearTimer(state.timer); }
    }
    return Object.freeze({ request, fetch, ensureCsrfToken, resetSession: () => resetSession(), invalidateToken: () => session.invalidateToken(), get generation() { return session.generation; } });
  }
  function errorReceipt(status,body){const data=body&&typeof body==='object'?body:{};return {status,code:data.code,fieldErrors:data.field_errors||{},importStatus:data.import_status,details:data.details,message:data.error||'HTTP '+status};}
  function isApiWrite(url,method){return typeof url==='string'&&url.startsWith('/api/')&&url!=='/api/org/login'&&!['GET','HEAD','OPTIONS'].includes(String(method||'GET').toUpperCase());}
function targetHref(target) {
  if (typeof target !== 'string' || /[\\\s]/.test(target)) return null;
  if (!target.startsWith('/app/')) return null;
  try {
    const url = new URL(target, 'http://mdm.invalid');
    if (url.origin !== 'http://mdm.invalid' || !pages.some(page => page.href === url.pathname)) return null;
    return url.pathname + url.search + url.hash;
  } catch { return null; }
}
  return Object.freeze({pages,navigationGroups,createRequestSession,createRequestClient,RequestError,errorReceipt,isApiWrite,targetHref});
});
