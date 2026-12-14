// Leave native input, select, dialog and IME keystrokes alone.
export function bindPrimaryShortcut(control) {
  document.addEventListener('keydown', (event) => {
    if (
      event.key !== '/' ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.target.isContentEditable ||
      event.target.closest?.('input, textarea, select, dialog') ||
      control.disabled ||
      !control.getClientRects().length
    )
      return;
    event.preventDefault();
    control.focus();
  });
}

// Only retry the failed resource. Preserve keyboard focus if the user moved on while waiting.
export function loadWorkspace({ panel, primary, loading, failure, load }) {
  const message = document.createElement('span');
  message.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.className = 'ui-button';
  retry.type = 'button';
  retry.textContent = '重新加载';
  retry.hidden = true;
  panel.replaceChildren(message, retry);
  retry.addEventListener('click', run);
  async function run() {
    if (panel.dataset.state === 'loading') return;
    panel.dataset.state = 'loading';
    retry.setAttribute('aria-disabled', 'true');
    message.textContent = loading;
    try {
      await load();
      const restoreFocus = document.activeElement === retry;
      panel.hidden = true;
      panel.dataset.state = 'ready';
      if (restoreFocus) primary.focus();
    } catch {
      panel.dataset.state = 'error';
      message.textContent = failure;
      retry.hidden = false;
      retry.removeAttribute('aria-disabled');
    }
  }
  return run();
}
