(() => {
  'use strict';
  const subject = document.getElementById('subject');
  if (!subject) return;
  const related = document.createElement('section');
  related.className = 'mes-related';
  related.setAttribute('aria-label', '相关 MES 行为');
  related.hidden = true;
  subject.after(related);
  let current;
  let request;

  async function sync() {
    const field = new URLSearchParams(location.search).get('field');
    if (field === current) return;
    current = field;
    request?.abort();
    related.hidden = true;
    related.replaceChildren();
    if (!field) return;
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch('/api/mes-process?' + new URLSearchParams({field}), {signal:controller.signal});
      if (!response.ok) return;
      const {version, behaviors} = await response.json();
      if (controller.signal.aborted || field !== current || !behaviors.length) return;
      const heading = document.createElement('h2');
      heading.textContent = '相关 MES 行为';
      const list = document.createElement('ul');
      for (const row of behaviors) {
        const item = document.createElement('li');
        if (row.state === 'linked') {
          const a = document.createElement('a');
          a.href = '/atlas?' + new URLSearchParams({mes:'1',version,mesBehavior:row.behavior,mesObject:row.object});
          a.textContent = row.title;
          item.append(a);
        } else {
          item.textContent = row.title + ' · 字段引用待复核';
          item.setAttribute('role','status');
        }
        list.append(item);
      }
      related.append(heading,list);
      const params = new URLSearchParams(location.search);
      const returnPath = params.get('mesReturn');
      if (returnPath) {
        const target = new URL(returnPath,location.origin);
        const behavior = target.searchParams.get('mesBehavior') ?? target.searchParams.get('behavior');
        const object = target.searchParams.get('mesObject') ?? target.searchParams.get('object');
        if (target.origin === location.origin && ['/mes-process','/atlas'].includes(target.pathname) &&
            target.searchParams.get('version') === version &&
            behaviors.some(row => row.state === 'linked' && (behavior ? row.behavior === behavior : row.object === object))) {
          const back = document.createElement('a');
          back.href = target.href;
          back.textContent = '返回原业务视角';
          related.append(back);
        }
      }
      related.hidden = false;
    } catch (error) {
      if (error.name !== 'AbortError' && field === current) {
        related.setAttribute('role','status');
        related.textContent = '相关 MES 行为暂不可读取。';
        related.hidden = false;
        current = undefined;
      }
    }
  }
  new MutationObserver(sync).observe(subject, {childList:true});
  window.addEventListener('map-workspace:show', sync);
  window.addEventListener('popstate', sync);
  sync();
})();
