// Keep the module's own URLs usable in copied links, API queries and relative assets.
(() => {
  'use strict';
  const url = new URL(location.href);
  const prefix = '/_view';
  if (!url.pathname.startsWith(prefix + '/')) return;
  url.pathname = url.pathname.slice(prefix.length);
  const shell = window.parent === window ? null : window.parent.mapWorkspace;
  if (!shell) {
    location.replace(url);
    return;
  }
  history.replaceState(history.state, '', url);
  const replace = history.replaceState.bind(history);
  window.mapFrameAddress = {
    push(target) {
      replace(null, '', target);
      shell.address(window, location.href, 'pushState');
    },
    restore(target) {
      const url = new URL(target);
      if (url.pathname === '/mes-process' && !url.search) {
        url.pathname = '/atlas';
        url.search = '?mes=1&flow=1';
      }
      if (url.pathname !== '/atlas' || !window.restoreMesSelection?.(url)) return false;
      replace(null, '', url);
      return true;
    }
  };
  history.replaceState = (state, title, target) => {
    replace(state, title, target);
    shell.address(window, location.href);
  };
  document.addEventListener('focusin', event => {
    if (event.target !== document.body && event.target !== document.documentElement)
      shell.rememberFocus(window, event.target);
  });
  window.addEventListener('hashchange', () => shell.address(window, location.href));
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    if (link.getAttribute('href').startsWith('#')) return;
    if (shell.openLink(link.href)) {
      event.preventDefault();
    } else if (/^https?:$/.test(link.protocol)) {
      // Source documents belong in their own tab so the cached work area stays usable.
      link.target = '_blank';
      link.rel = 'noopener';
    }
  });
})();
