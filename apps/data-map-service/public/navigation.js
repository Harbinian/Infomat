(() => {
  'use strict';
  const {topics, aliases, mesProcess} = JSON.parse(document.getElementById('map-routes').textContent);
  const sidebar = document.getElementById('map-sidebar');
  const region = document.getElementById('map-views');
  const loading = document.getElementById('map-loading');
  const links = [...sidebar.querySelectorAll('a[href]')];
  const population = document.getElementById('population-analysis');
  const snapshot = new URL('/reference-data/', location.origin);
  if (snapshot.protocol === 'https:' && snapshot.hostname.startsWith('data-map.')) {
    snapshot.hostname = snapshot.hostname.replace(/^data-map\./, 'portal.');
  } else snapshot.port = '8080';
  const entries = new Map();
  const recent = new Map();
  let active = null;
  let sequence = 0;

  function route(href) {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return null;
    const alias = aliases[url.pathname.replace(/\/$/, '')];
    if (alias) {
      const resolved = new URL(alias, url);
      url.pathname = resolved.pathname;
      if (!url.hash) url.hash = resolved.hash;
    }
    const path = url.pathname;
    let group = path;
    if (['/', '/atlas', '/atlas/examples/material'].includes(path)) {
      const subject = url.searchParams.get('subject');
      const example = subject ? /^(case|case-edge):/.test(subject) : path.endsWith('/material') || url.searchParams.get('view') === 'life';
      group = example ? '/atlas/examples/material' : '/atlas';
      if (example || path.endsWith('/material')) url.pathname = group;
    } else if (path === '/architecture') {
      group = url.searchParams.has('field') ? 'field-model' : url.searchParams.get('model') === 'material' ? 'material-model' : 'order-model';
    } else if (!(path === '/mes-process' && mesProcess) && !['/trace', '/governance', ...topics].includes(path)) return null;
    return {url, group};
  }
  const menu = links.map(link => ({link, href:link.getAttribute('href'), group:route(link.href)?.group}));

  function updateBar() {
    const field = active.url.searchParams.get('field');
    population.href = field && field === active.snapshotField ? active.snapshotHref : snapshot.href;
    let currentGroup = active.group === 'field-model' ? '/trace' : active.group;
    if (mesProcess && ['/atlas','/mes-process','/'].includes(active.url.pathname)) {
      currentGroup=active.url.pathname==='/mes-process'||active.url.searchParams.get('mes')==='1'?'/mes-process':'/atlas';
    }
    let title = '三系统专题';
    for (const {link, href, group} of menu) {
      if (!link.classList.contains('map-nav-link')) continue;
      const selected = group === currentGroup || href === '/legacy-map' && topics.includes(currentGroup) && currentGroup !== aliases['/overview'];
      if (selected) {
        title = link.textContent;
        link.setAttribute('aria-current', 'page');
        const examples = link.closest('details');
        if (examples) examples.open = true;
      } else link.removeAttribute('aria-current');
      if (['/trace','/governance','/matrix'].includes(href)) {
        const saved = recent.get(group);
        link.href = field && saved?.url.searchParams.get('field') !== field
          ? href + '?' + new URLSearchParams({field}) : saved?.url.href || href;
      }
    }
    if (active.group === 'field-model') title = '字段关系模型';
    document.getElementById('map-title').textContent = title;
    document.title = title + ' · Infomat';
    active.frame.title = title;
  }
  function record(method) {
    history[method]({mapEntry:active.id}, '', active.url);
  }
  function showLoadState() {
    loading.hidden = active.loaded && !active.failed;
    loading.querySelector('span').textContent = loading.hidden ? '' : active.failed ? '当前标签加载失败。' : '正在加载' + active.frame.title + '…';
    loading.querySelector('button').hidden = !active.failed;
  }
  function dispatch(entry, name, detail, cancelable = false) {
    const win = entry.frame.contentWindow;
    return win?.dispatchEvent(new win.CustomEvent('map-workspace:' + name, {detail, cancelable}));
  }
  function trim() {
    // Keep each tab's last working view. Older drilldowns may be reconstructed from their public link.
    if (entries.size <= 10) return;
    const retained = new Set(recent.values());
    for (const entry of entries.values()) {
      if (entries.size <= 10) break;
      if (retained.has(entry) || !entry.loaded || !dispatch(entry, 'dirty', null, true) ||
          entry.frame.contentDocument?.querySelector('dialog[open]')) continue;
      entry.frame.remove();
      entries.delete(entry.id);
    }
  }
  function open(target, {restore = false, method = 'pushState', previousId} = {}) {
    const {url, group} = target;
    let next = entries.get(previousId);
    if (next && next.url.href !== url.href) {
      if (next.frame.contentWindow.mapFrameAddress?.restore(url.href)) next.url=url;
      else next=null;
    }
    const last = recent.get(group);
    // A navigation tab resumes its view. An explicit field or subject link carries its own selection.
    if (!next && restore && last) next = last;
    if (!next) next = [...entries.values()].find(entry => entry.url.href === url.href);
    if (next && next === active) {
      if (method === 'replaceState') record(method);
      return;
    }
    if (active) {
      dispatch(active, 'hide');
      active.frame.hidden = true;
    }
    const fresh = !next;
    if (fresh) {
      const frame = document.createElement('iframe');
      next = {frame, url, group, loaded:false, id:++sequence};
      entries.set(next.id, next);
    }
    active = next;
    recent.set(group, active);
    active.frame.hidden = false;
    record(method);
    updateBar();
    showLoadState();
    if (fresh) {
      const entry = active;
      entry.frame.addEventListener('load', () => {
        entry.loaded = true;
        entry.failed = !entry.frame.contentDocument?.getElementById('map-header-tools');
        if (active === entry) showLoadState();
        if (active === entry) dispatch(entry, 'show', {restored:false});
        else dispatch(entry, 'hide');
      }, {once:true});
      entry.frame.src = '/_view' + url.pathname + url.search + url.hash;
      region.append(entry.frame);
    } else {
      dispatch(active, 'show', {restored:true});
      if (active.focus?.isConnected && active.focus.getClientRects().length && !active.focus.disabled)
        active.focus.focus({preventScroll:true});
    }
    trim();
  }
  window.mapWorkspace = Object.freeze({
    setSnapshot(source, field, href) {
      const entry = [...entries.values()].find(row => row.frame.contentWindow === source);
      const target = new URL(href);
      if (!entry || entry.url.searchParams.get('field') !== field ||
          target.origin !== snapshot.origin || target.pathname !== snapshot.pathname) return;
      entry.snapshotField = field;
      entry.snapshotHref = target.href;
      if (active === entry) population.href = target.href;
    },
    rememberFocus(source, element) {
      if (active?.frame.contentWindow === source) active.focus = element;
    },
    openLink(href) {
      const target = route(href);
      if (!target) return false;
      open(target);
      return true;
    },
    address(source, href, method = 'replaceState') {
      const entry = [...entries.values()].find(row => row.frame.contentWindow === source);
      const target = route(href);
      if (!entry || !target || target.url.href === entry.url.href) return;
      entry.url = target.url;
      if (active === entry) {
        record(method);
        updateBar();
      }
    }
  });
  loading.querySelector('button').addEventListener('click', () => {
    if (!active?.failed) return;
    const target = route(active.url);
    entries.delete(active.id);
    recent.delete(active.group);
    active.frame.remove();
    active = null;
    open(target, {method:'replaceState'});
  });
  sidebar.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link || link.target || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
        event.metaKey || event.shiftKey || event.altKey) return;
    const target = route(link.href);
    if (!target) return;
    event.preventDefault();
    const saved=recent.get(target.group)?.url;
    const savedMes=saved && (saved.pathname==='/mes-process'||saved.searchParams.get('mes')==='1');
    const switchedMap=saved && ['/atlas','/mes-process'].includes(target.group) && (target.group==='/mes-process')!==savedMes;
    const requestedField=target.url.searchParams.get('field');
    const switchedField=requestedField && requestedField!==saved?.searchParams.get('field');
    open(target, {restore:!switchedMap&&!switchedField});
  });
  window.addEventListener('popstate', event => {
    const target = route(location.href);
    if (target) open(target, {previousId:event.state?.mapEntry, method:'replaceState'});
  });
  window.addEventListener('beforeunload', event => {
    if ([...entries.values()].some(entry => !dispatch(entry, 'dirty', null, true))) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  open(route(location.href), {method:'replaceState'});
})();
