import { bindPrimaryShortcut, loadWorkspace } from '/workspace-ui.js';

const prefix = location.pathname.startsWith('/workspace/') ? '/workspace' : '';
const $ = (selector) => document.querySelector(selector);
const icons = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  star: '<path d="m12 3 2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9Z"/>',
  flow: '<rect x="8" y="2" width="8" height="5" rx="1"/><rect x="2" y="17" width="7" height="5" rx="1"/><rect x="15" y="17" width="7" height="5" rx="1"/><path d="M12 7v5M5.5 17v-5h13v5"/>',
  review: '<path d="M20 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7M7 7h9M7 11h6m2 7 3 3 5-7"/>',
  gantt: '<path d="M4 3v18h17M9 5h10M9 10h6m-4 5h10"/>',
  network:
    '<rect x="8.5" y="8.5" width="7" height="7" rx="1.5"/><circle cx="4" cy="4" r="2"/><circle cx="20" cy="4" r="2"/><circle cx="4" cy="20" r="2"/><circle cx="20" cy="20" r="2"/><path d="m6 6 3 3m6 0 3-3M6 18l3-3m6 0 3 3"/>',
  matrix: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18m6-12v12M3 15h18"/>',
  orders:
    '<path d="M9 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M8 9h5m-5 5h3m-3 4h6m2-15h6m-3-3v6"/>',
  box: '<path d="m12 3 9 5v9l-9 5-9-5V8Zm0 10 9-5M12 13 3 8m9 5v9M7.5 5.5l9 5"/>',
  building: '<path d="M3 21h18M5 21V5l7-3 7 3v16M9 7v1m6-1v1m-6 4v1m6-1v1m-6 8v-4h6v4"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5m11 0a8 8 0 0 0-14-5M4 12a8 8 0 0 0 14 5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.grid}</svg>`;
import { element, dialog, feedback, navigate } from '/foundation/ui.js';
import { searchIndex, destination } from '/directory.js';
import { validators } from '/contracts.js';

const storageKey = 'infomat-portal.favorites.v1';
const search = $('#search'),
  results = $('#results');
let doc,
  find,
  revision,
  view,
  cursor = -1,
  checking = false;
let states = new Map(),
  favorites = new Set();
function notify(text) {
  $('#notice').hidden = !text;
  $('#notice').textContent = text;
}
try {
  const ids = JSON.parse(localStorage.getItem(storageKey) || '[]');
  if (Array.isArray(ids)) favorites = new Set(ids.filter((x) => typeof x === 'string'));
} catch {
  notify('浏览器无法读取收藏，可以继续使用目录。');
}

function button(label, action) {
  const node = element('button', 'ui-button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function icon(name) {
  const span = element('span', 'symbol');
  span.innerHTML = svg(name);
  return span;
}
function link(entry, text, route) {
  const a = element('a', 'app-link', text);
  a.href = destination(entry, route);
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (entry.access === 'loopback' && !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
    a.removeAttribute('href');
    a.setAttribute('aria-disabled', 'true');
    a.textContent += '（限本机）';
  }
  return a;
}
function scope(entry) {
  const content = element('div', 'scope');
  for (const [name, items] of [
    ['可在这里办理或查阅', entry.boundary.owns],
    ['不在本入口办理', entry.boundary.not_owns],
  ]) {
    content.append(element('h3', '', name));
    const list = element('ul', '');
    items.forEach((item) => list.append(element('li', '', item)));
    content.append(list);
  }
  const actions = element('div', 'action-links');
  entry.actions.forEach((a) => actions.append(link(entry, a.label, a.route)));
  content.append(element('h3', '', '直接打开'), actions);
  if (entry.theme_group) {
    const related = element('div', 'action-links');
    doc.entries
      .filter((e) => e.theme_group === entry.theme_group && e.id !== entry.id)
      .forEach((e) => related.append(link(e, e.name)));
    content.append(element('h3', '', doc.themes.find((t) => t.id === entry.theme_group).label), related);
  }
  dialog(entry.name, content);
}
function showState(node) {
  const item = states.get(node.dataset.service);
  const bad = item && item.state !== 'reachable';
  node.querySelector('.state').textContent = bad
    ? item.state === 'unexpected'
      ? '网页待核对'
      : '未取得响应'
    : '';
  node.querySelector('.state').title = item?.state === 'reachable' ? '网页可访问' : '';
}
function card(entry) {
  const id = entry.legacy_id;
  const article = element('article', 'ui-panel app-card');
  article.dataset.service = id;
  const top = element('div', 'ui-toolbar');
  const heading = element('h3', '');
  heading.append(link(entry, entry.name));
  const star = button('', () => {
    if (favorites.has(id)) favorites.delete(id);
    else favorites.add(id);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...favorites]));
    } catch {
      notify('收藏仅在本页生效，刷新后可能丢失。');
    }
    render();
    (document.querySelector('[data-service="' + id + '"] .favorite-button') || $('#favorites')).focus({
      preventScroll: true,
    });
  });
  star.classList.add('favorite-button');
  star.append(icon('star'));
  star.setAttribute('aria-pressed', String(favorites.has(id)));
  star.setAttribute('aria-label', (favorites.has(id) ? '取消收藏' : '收藏') + entry.name);
  const badge = icon(entry.icon);
  badge.classList.add('badge', entry.color);
  top.append(badge, heading, star);
  const tools = element('div', 'ui-toolbar card-tools');
  const info = button('功能与范围', () => scope(entry));
  info.title = entry.boundary.owns.join('、') + '。不含' + entry.boundary.not_owns.join('、');
  const open = link(entry, entry.access === 'portal' ? '查看分析' : '进入应用');
  open.classList.add('ui-button');
  open.append(icon('arrow'));
  tools.append(info, element('span', 'state'), open);
  article.append(
    top,
    element('p', 'description', entry.summary),
    element('p', 'note', entry.note || ''),
    tools
  );
  showState(article);
  return article;
}
const aliases = { data: 'data_governance', engineering: 'engineering_ops' };
function selection() {
  const hash = location.hash.slice(1);
  const id = aliases[hash] || hash;
  if (
    id === 'favorites' ||
    doc.tiers.some((t) => t.id === id) ||
    doc.themes.some((t) => t.id === id) ||
    doc.entries.some((e) => e.category === id)
  )
    return id;
  return 'all';
}
function change(id) {
  search.value = '';
  hideResults();
  history.replaceState(null, '', location.pathname + location.search + (id === 'all' ? '' : '#' + id));
  render();
  window.scrollTo(0, 0);
  const node = [...document.querySelectorAll('.sidebar nav a')].find((a) => a.hash === '#' + id);
  if (node) node.focus({ preventScroll: true });
}
function render() {
  view = selection();
  const navItem = (id, label) => ({ id, label, visible_roles: ['all'] });
  const tiers = doc.tiers.map((t) => navItem(t.id, t.label));
  $('#navigation').replaceChildren(navigate([navItem('all', '工作首页'), ...tiers], view, [], change));
  $('#themes').replaceChildren(
    element('h2', '', '关联查询'),
    navigate(
      doc.themes.map((t) => navItem(t.id, t.label)),
      view,
      [],
      change
    )
  );
  $('#favorites').setAttribute('aria-pressed', String(view === 'favorites'));
  $('#favorites').textContent = '我的收藏 · ' + doc.entries.filter((e) => favorites.has(e.legacy_id)).length;
  const host = $('#applications');
  host.replaceChildren();
  function section(label, entries, collapsed = false) {
    if (!entries.length) return;
    const block = element('details', 'tier');
    block.open = !collapsed;
    const summary = element('summary', '', label);
    summary.append(element('span', 'amount', String(entries.length)));
    const grid = element('div', 'ui-list cards');
    grid.append(...entries.map(card));
    block.append(summary, grid);
    host.append(block);
  }
  const theme = doc.themes.find((t) => t.id === view);
  if (theme) {
    host.append(element('p', 'theme-note', theme.description));
    section(
      theme.label,
      doc.entries.filter((e) => e.theme_group === view)
    );
  } else if (view === 'favorites') {
    section(
      '我的收藏',
      doc.entries.filter((e) => favorites.has(e.legacy_id))
    );
    if (!host.childElementCount)
      host.append(
        feedback('点击应用右侧的星标，即可在当前浏览器收藏入口。'),
        button('返回工作首页', () => change('all'))
      );
  } else {
    for (const t of doc.tiers) {
      const entries = doc.entries.filter(
        (e) => e.tier === t.id && (view === 'all' || view === t.id || e.category === view)
      );
      section(t.label, entries, view === 'all' && t.collapse_by_default);
    }
  }
}
function hideResults() {
  results.hidden = true;
  cursor = -1;
  search.setAttribute('aria-expanded', 'false');
  search.removeAttribute('aria-activedescendant');
}
function selectResult(next) {
  const rows = Array.from(results.querySelectorAll('a'));
  if (!rows.length) return;
  cursor = (next + rows.length) % rows.length;
  rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === cursor)));
  search.setAttribute('aria-activedescendant', rows[cursor].id);
  rows[cursor].scrollIntoView({ block: 'nearest' });
}
function lookup() {
  hideResults();
  results.replaceChildren();
  if (!search.value.trim() || !find) return;
  const hits = find(search.value);
  for (const [i, { entry, action }] of hits.entries()) {
    const a = link(
      entry,
      (action ? action.label + ' → ' : '') + entry.name + ' (' + entry.port + ')',
      action?.route
    );
    a.setAttribute('role', 'option');
    a.id = 'hit-' + i;
    a.tabIndex = -1;
    a.addEventListener('click', hideResults);
    results.append(a);
  }
  if (!hits.length) results.append(feedback('没有匹配的业务动作或应用。可尝试业务关键词或端口。'));
  results.hidden = false;
  search.setAttribute('aria-expanded', 'true');
  selectResult(0);
}
search.addEventListener('input', lookup);
search.addEventListener('focus', lookup);
search.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    hideResults();
    search.value = '';
    event.preventDefault();
  }
  if (results.hidden) return;
  if (event.key === 'Enter' && cursor >= 0) {
    event.preventDefault();
    results.children[cursor].click();
  }
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    selectResult(cursor + (event.key === 'ArrowDown' ? 1 : -1));
  }
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.lookup')) hideResults();
});
document.addEventListener('focusin', (e) => {
  if (!e.target.closest('.lookup')) hideResults();
});
window.addEventListener('hashchange', () => {
  if (doc) render();
});
async function read(path) {
  const response = await fetch(prefix + path, { cache: 'no-store' });
  if (response.status === 401 && $('#logout') && (await response.clone().json()).error === 'LOGIN_REQUIRED') {
    document.body.replaceChildren();
    location.replace(prefix + '/');
  }
  if (!response.ok) throw Error('unavailable');
  const data = await response.json();
  if (!validators[path](data)) throw Error('invalid contract');
  return {
    data,
    revision: [response.headers.get('X-Portal-Catalog'), response.headers.get('X-Portal-View')].join('/'),
  };
}
async function directory() {
  const result = await read('/api/catalog');
  document.querySelector('dialog[open]')?.close();
  doc = result.data;
  revision = result.revision;
  find = searchIndex(doc.entries);
  render();
  if (!results.hidden) lookup();
}
async function refresh() {
  if (checking) return;
  checking = true;
  $('#refresh-status').disabled = true;
  try {
    const result = await read('/api/status');
    if (result.revision !== revision) await directory();
    states = new Map(result.data.services.map((e) => [e.id, e]));
    const count = result.data.services.filter((e) => e.state !== 'reachable').length;
    $('#alerts').hidden = !count;
    $('#alerts').textContent = count + ' 个入口待核对';
    $('#check-time').textContent = result.data.checkedAt
      ? new Date(result.data.checkedAt).toLocaleTimeString('zh-CN') + ' 检查。'
      : '';
  } catch {
    states.clear();
    if (doc?.tiers.some((tier) => !tier.default_visible)) {
      document.querySelector('dialog[open]')?.close();
      doc.tiers = doc.tiers.filter((tier) => tier.default_visible);
      doc.entries = doc.entries.filter((e) => doc.tiers.some((tier) => tier.id === e.tier));
      revision = undefined;
      find = searchIndex(doc.entries);
      hideResults();
      render();
    }
    $('#check-time').textContent = '暂未取得网页状态。';
    $('#alerts').hidden = false;
    $('#alerts').textContent = '检查失败';
  } finally {
    document.querySelectorAll('.app-card').forEach(showState);
    $('#refresh-status').disabled = false;
    checking = false;
  }
}
$('#search-icon').append(icon('search'));
$('#refresh-icon').append(icon('refresh'));
$('#refresh-status').title = '刷新网页状态';
$('#refresh-status').addEventListener('click', refresh);
$('#favorites').addEventListener('click', () => change(view === 'favorites' ? 'all' : 'favorites'));
$('#help').addEventListener('click', () =>
  dialog(
    '门户使用说明',
    element(
      'p',
      'help-text',
      '按 / 定位搜索框，输入业务动作、应用名或端口。用上下键选择，回车打开。收藏只在本浏览器保存。各应用独立核验权限。网页状态最多缓存 30 秒。流程联合评审使用隔离演练身份，字段有值分析和代码地图基于快照，部门职能分类仍需业务确认。'
    )
  )
);
const logout = $('#logout');
logout?.addEventListener('click', async () => {
  logout.disabled = true;
  try {
    const result = await fetch(prefix + '/api/session/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!result.ok) throw Error('logout');
    document.body.replaceChildren();
    location.replace(prefix + '/');
  } catch {
    notify('退出未确认，请检查网络后重试。');
    logout.disabled = false;
  }
});
bindPrimaryShortcut(search);
await loadWorkspace({
  panel: $('#load-error'),
  primary: search,
  loading: '正在加载应用目录…',
  failure: '未能取得应用目录，请重新加载。',
  load: async () => {
    await directory();
    search.disabled = false;
    $('#favorites').disabled = false;
    await refresh();
  },
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && doc) refresh();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && doc) refresh();
});
