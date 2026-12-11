const CURSOR_CSS = 'html,html *,html *::before,html *::after{cursor:none !important}';

const CURSOR_SVG = '<svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg"><path d="M2 2 L2 22 L7.4 16.8 L12.2 26.2 L15.4 24.6 L10.6 15.4 L18.2 15.4 Z" fill="#ffffff" stroke="#000000" stroke-width="1.6" stroke-linejoin="round"/></svg>';

const CURSOR_HIDE_SCRIPT = `(() => {
  if (window.__dictateCursorHide) return;
  window.__dictateCursorHide = true;
  const css = ${JSON.stringify(CURSOR_CSS)};
  const seen = new WeakSet();
  const apply = (root) => {
    if (!root || seen.has(root)) return;
    seen.add(root);
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
    } catch (e) {}
    if (!root.querySelectorAll) return;
    root.querySelectorAll('*').forEach((el) => {
      if (el.shadowRoot) apply(el.shadowRoot);
    });
    root.querySelectorAll('iframe').forEach((frame) => {
      try { if (frame.contentDocument) apply(frame.contentDocument); } catch (e) {}
    });
  };
  const visit = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.shadowRoot) apply(node.shadowRoot);
    if (!node.querySelectorAll) return;
    node.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) apply(el.shadowRoot); });
  };
  try { apply(document); } catch (e) {}
  if (document.documentElement) {
    new MutationObserver((records) => {
      for (const rec of records) rec.addedNodes.forEach(visit);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  const cursor = document.createElement('div');
  cursor.setAttribute('aria-hidden', 'true');
  cursor.style.cssText = 'position:fixed;left:0;top:0;width:36px;height:36px;z-index:2147483647;pointer-events:none;display:none;';
  cursor.innerHTML = ${JSON.stringify(CURSOR_SVG)};
  const place = (event) => {
    if (!cursor.isConnected && document.documentElement) document.documentElement.appendChild(cursor);
    cursor.style.display = 'block';
    cursor.style.transform = 'translate(' + (event.clientX - 2) + 'px,' + (event.clientY - 2) + 'px)';
  };
  const hide = () => { cursor.style.display = 'none'; };
  document.addEventListener('pointermove', place, true);
  document.addEventListener('pointerdown', place, true);
  document.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget) hide();
  }, true);
  window.addEventListener('blur', hide);
})()`;

function installOverlayCursorHide(wc) {
  if (!wc || wc.isDestroyed()) return;
  wc.insertCSS(CURSOR_CSS).catch(() => {});
  wc.executeJavaScript(CURSOR_HIDE_SCRIPT, true).catch(() => {});
}

function startCursorCloak(appState) {
  const win = appState?.overlayWindow;
  if (!win || win.isDestroyed()) return;
  const install = () => installOverlayCursorHide(win.webContents);
  if (win.webContents.isLoading()) win.webContents.once('dom-ready', install);
  else install();
}

function stopCursorCloak() {}

module.exports = {
  startCursorCloak,
  stopCursorCloak,
  installOverlayCursorHide
};
