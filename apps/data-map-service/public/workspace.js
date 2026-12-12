(() => {
  'use strict';
  const body = document.body;
  if (document.getElementById('map-header-tools')) return;
  const view = body.dataset.mapView || (document.querySelector('.site-header') ? 'architecture'
    : document.getElementById('field-search') ? 'trace' : 'topic');
  const params = new URLSearchParams(location.search);
  body.dataset.mapView = view;
  body.classList.add('map-workspace', 'map-view');

  function el(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }
  const bar = el('div');
  bar.id = 'map-topbar';
  const tools = el('div');
  tools.id = 'map-header-tools';
  bar.append(tools);
  body.prepend(bar);
  const provided = document.querySelector('[data-map-top-tools]');
  if (provided) tools.append(provided);
  if (view === 'catalog') {
    const download = el('a','','导出治理历史');
    download.href = '/api/governance/export';
    download.download = 'data-map-governance.json';
    tools.append(download);
  }

  if (view === 'architecture') {
    const head = document.querySelector('.site-header');
    const mode = head?.querySelector('.session');
    const scope = document.getElementById('scope-control');
    if (scope) tools.append(scope);
    if (mode) tools.append(mode);
    if (head) head.hidden = true;
    const heading = document.querySelector('.page-title h1');
    if (heading) heading.textContent = params.has('field') ? '字段关系模型' : params.get('model') === 'material' ? '物料模型范例' : '销售订单模型范例';
    const matrix = document.querySelector('[data-matrix]');
    if (matrix) {
      const governance = el('a','','本字段治理记录 ↗');
      governance.target = '_blank';
      governance.rel = 'noopener';
      const sync = () => {
        const field = matrix.hasAttribute('href') ? new URL(matrix.href).searchParams.get('field') : null;
        governance.hidden = matrix.hidden || !field;
        if (field) governance.href = '/governance?' + new URLSearchParams({field});
      };
      matrix.after(governance);
      sync();
      new MutationObserver(sync).observe(matrix,{attributes:true,attributeFilter:['hidden','href']});
    }
  }
  if (view === 'trace') {
    const head = document.querySelector('.topbar');
    const exportLink = head?.querySelector('a[href="/api/lineage/export"]');
    if (exportLink) tools.append(exportLink);
    if (head) head.hidden = true;
    document.getElementById('subject')?.querySelector('p')?.replaceChildren('搜索字段、表单或流程名称，查看来源、去向及对应关系。');
  }
  if (view === 'topic') {
    const nav = document.querySelector('body > nav');
    const tabs = Array.from(nav?.querySelectorAll('button[data-tab]') || []);
    if (tabs.length) {
      const label = el('label', 'map-topic-select', '专题');
      const chooser = el('select');
      for (const tab of tabs) chooser.add(new Option(tab.textContent.trim(), tab.dataset.tab));
      const sync = () => {
        const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
        if (selected) chooser.value = selected.dataset.tab;
      };
      chooser.addEventListener('change', () => tabs.find(tab => tab.dataset.tab === chooser.value)?.click());
      const observer = new MutationObserver(sync);
      observer.observe(nav, { attributes: true, subtree: true, attributeFilter: ['aria-selected'] });
      sync();
      nav.hidden = true;
      label.append(chooser);
      tools.append(label);
    }
    const scope = document.querySelector('body > header');
    const details = el('details', 'map-scope');
    details.append(el('summary', '', '版本与范围'));
    const notes = el('div', 'map-scope-notes');
    if (scope) notes.append(scope);
    notes.append(...document.querySelectorAll('body > .context'));
    details.append(notes);
    tools.append(details);
    document.addEventListener('pointerdown', event => {
      if (details.open && !details.contains(event.target)) details.open = false;
    });
  }
})();
