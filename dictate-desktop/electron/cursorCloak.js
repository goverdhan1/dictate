const { BrowserWindow, screen } = require('electron');
const {
  applyWindowsExcludeFromCapture,
  startProcessCaptureExclusion
} = require('../native/windows-stealth');

const CURSOR_SIZE = 36;
const HOTSPOT_X = 2;
const HOTSPOT_Y = 2;

const CURSOR_CSS = 'html,html *,html *::before,html *::after{cursor:none !important}';

const CURSOR_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    overflow: hidden;
    cursor: none;
  }
  svg { display: block; }
</style>
</head>
<body>
<svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
  <path d="M2 2 L2 22 L7.4 16.8 L12.2 26.2 L15.4 24.6 L10.6 15.4 L18.2 15.4 Z" fill="#ffffff" stroke="#000000" stroke-width="1.6" stroke-linejoin="round"/>
</svg>
</body>
</html>`;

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
    node.querySelectorAll('iframe').forEach((frame) => {
      try { if (frame.contentDocument) apply(frame.contentDocument); } catch (e) {}
    });
  };
  try { apply(document); } catch (e) {}
  new MutationObserver((records) => {
    for (const rec of records) rec.addedNodes.forEach(visit);
  }).observe(document.documentElement, { childList: true, subtree: true });
})()`;

let cursorWin = null;
let timer = null;
let shown = false;
let cursorReady = false;
let topTick = 0;
let appStateRef = null;

function protectCursor(win) {
  if (!win || win.isDestroyed()) return;
  try { win.setContentProtection(true); } catch { /* ignore */ }
  try { win.setAlwaysOnTop(true, 'screen-saver', 2); } catch { /* ignore */ }
  applyWindowsExcludeFromCapture(win, true);
  startProcessCaptureExclusion();
}

function hideCursor() {
  if (!cursorWin || cursorWin.isDestroyed() || !shown) return;
  shown = false;
  try { cursorWin.hide(); } catch { /* ignore */ }
}

function showAt(x, y) {
  if (!cursorReady || !cursorWin || cursorWin.isDestroyed()) return;
  const left = Math.round(x - HOTSPOT_X);
  const top = Math.round(y - HOTSPOT_Y);
  try {
    topTick += 1;
    if (!shown) {
      protectCursor(cursorWin);
      cursorWin.setIgnoreMouseEvents(true);
      cursorWin.setPosition(left, top);
      cursorWin.showInactive();
      protectCursor(cursorWin);
      try { cursorWin.moveTop(); } catch { /* ignore */ }
      shown = true;
      return;
    }
    cursorWin.setPosition(left, top);
    if (topTick % 30 === 0) {
      try { cursorWin.moveTop(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function overlayHit(point) {
  const win = appStateRef?.overlayWindow;
  if (!win || win.isDestroyed() || !win.isVisible()) return false;
  try {
    if (typeof win.isMinimized === 'function' && win.isMinimized()) return false;
    if (typeof win.isEnabled === 'function' && win.isEnabled() === false) return false;
  } catch {
    return false;
  }
  const bounds = win.getBounds();
  return point.x >= bounds.x && point.y >= bounds.y
    && point.x < bounds.x + bounds.width
    && point.y < bounds.y + bounds.height;
}

function tick() {
  if (!cursorWin || cursorWin.isDestroyed()) return;
  let point;
  try {
    point = screen.getCursorScreenPoint();
  } catch {
    return;
  }
  if (overlayHit(point)) showAt(point.x, point.y);
  else hideCursor();
}

function createCursorWindow() {
  const win = new BrowserWindow({
    width: CURSOR_SIZE,
    height: CURSOR_SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    thickFrame: false,
    roundedCorners: false,
    alwaysOnTop: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.setIgnoreMouseEvents(true);
  try { win.setAlwaysOnTop(true, 'screen-saver', 2); } catch { /* ignore */ }
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(CURSOR_HTML));
  win.once('ready-to-show', () => {
    cursorReady = true;
    protectCursor(win);
  });
  win.on('show', () => protectCursor(win));
  return win;
}

function startCursorCloak(appState) {
  appStateRef = appState;
  if (!cursorWin || cursorWin.isDestroyed()) cursorWin = createCursorWindow();
  if (!timer) timer = setInterval(tick, 16);
}

function stopCursorCloak() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  shown = false;
  cursorReady = false;
  if (cursorWin && !cursorWin.isDestroyed()) cursorWin.destroy();
  cursorWin = null;
}

function installOverlayCursorHide(wc) {
  if (!wc || wc.isDestroyed()) return;
  wc.insertCSS(CURSOR_CSS).catch(() => {});
  wc.executeJavaScript(CURSOR_HIDE_SCRIPT, true).catch(() => {});
}

module.exports = {
  startCursorCloak,
  stopCursorCloak,
  installOverlayCursorHide
};
