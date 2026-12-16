const { ipcMain, screen } = require('electron');

const CURSOR_CSS = 'html,html *,html *::before,html *::after{cursor:none !important}';

// Used only for subframes inside a webContents whose main frame already confirmed
// its top-layer fake cursor is active. Uses zero innerHTML (Trusted Types safe).
const SUBFRAME_HIDE_SCRIPT = `(() => {
  if (window.__dictateSubframeCursorHide) return;
  window.__dictateSubframeCursorHide = true;
  const css = ${JSON.stringify(CURSOR_CSS)};
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...(document.adoptedStyleSheets || []), sheet];
    return;
  } catch (e) {}
  try {
    const style = document.createElement('style');
    style.textContent = css;
    (document.head || document.documentElement)?.appendChild(style);
  } catch (e) {}
})()`;

const trackedWebContents = new WeakSet();
const readyWebContents = new WeakSet();
const cssInjectedUrls = new WeakMap();

let ipcBound = false;
let appStateRef = null;
let syncTimer = null;
let activeSurface = 'none';
let lastSentX = null;
let lastSentY = null;

function isAlive(wc) {
  return !!(wc && !wc.isDestroyed());
}

function sendSync(wc, payload) {
  if (!isAlive(wc)) return;
  try {
    wc.send('dictate-cursor-sync', payload);
  } catch {
    /* ignore */
  }
}

function hideSubframeCursor(frame) {
  if (!frame || frame.isDestroyed?.()) return;
  try {
    if (typeof frame.executeJavaScript === 'function') {
      frame.executeJavaScript(SUBFRAME_HIDE_SCRIPT, true).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

function applySubframesCursorHide(wc) {
  if (!isAlive(wc) || !readyWebContents.has(wc)) return;
  const main = wc.mainFrame;
  const frames = main?.framesInSubtree;
  if (!Array.isArray(frames)) return;
  for (const frame of frames) {
    if (frame && frame !== main) hideSubframeCursor(frame);
  }
}

function applyMainFrameCss(wc) {
  if (!isAlive(wc)) return;
  let currentUrl = '';
  try {
    currentUrl = wc.getURL() || '';
  } catch {
    currentUrl = '';
  }
  if (cssInjectedUrls.get(wc) === currentUrl && currentUrl) return;
  cssInjectedUrls.set(wc, currentUrl || '__loaded__');
  wc.insertCSS(CURSOR_CSS, { cssOrigin: 'user' }).catch(() => {});
}

function ensureIpcBound() {
  if (ipcBound) return;
  ipcBound = true;
  ipcMain.on('dictate-cursor-ready', (event) => {
    const wc = event?.sender;
    if (!isAlive(wc)) return;
    const isOverlayWc = wc === appStateRef?.overlayWindow?.webContents;
    const isAgentWc = wc === appStateRef?.agentView?.webContents;
    if (!trackedWebContents.has(wc) && !isOverlayWc && !isAgentWc) return;
    readyWebContents.add(wc);
    applyMainFrameCss(wc);
    applySubframesCursorHide(wc);
    // Reset last coordinates so the next tick immediately syncs if the mouse is already inside.
    lastSentX = null;
    lastSentY = null;
  });
}

function installOverlayCursorHide(wc) {
  if (!isAlive(wc)) return;
  ensureIpcBound();
  if (trackedWebContents.has(wc)) {
    if (readyWebContents.has(wc)) {
      applyMainFrameCss(wc);
      applySubframesCursorHide(wc);
    }
    return;
  }
  trackedWebContents.add(wc);

  wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    readyWebContents.delete(wc);
    cssInjectedUrls.delete(wc);
  });

  wc.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
    if (isMainFrame) {
      if (readyWebContents.has(wc)) {
        applyMainFrameCss(wc);
        applySubframesCursorHide(wc);
      }
      return;
    }
    if (!readyWebContents.has(wc)) return;
    const frames = wc.mainFrame?.framesInSubtree;
    if (!Array.isArray(frames)) return;
    const match = frames.find((f) => f.processId === frameProcessId && f.routingId === frameRoutingId);
    if (match) hideSubframeCursor(match);
  });

  wc.once('destroyed', () => {
    readyWebContents.delete(wc);
    cssInjectedUrls.delete(wc);
  });
}

function pointInRect(pt, rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  return pt.x >= rect.x && pt.y >= rect.y
    && pt.x < rect.x + rect.width
    && pt.y < rect.y + rect.height;
}

function isOccludedBySettings(pt, appState, overlayWin) {
  const settingsWin = appState?.settingsWindow;
  if (!settingsWin || settingsWin.isDestroyed() || !settingsWin.isVisible()) return false;
  try {
    if (typeof settingsWin.isMinimized === 'function' && settingsWin.isMinimized()) return false;
    if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isFocused()) return false;
    return pointInRect(pt, settingsWin.getBounds());
  } catch {
    return false;
  }
}

function hideAllSurfaces() {
  const overlayWc = appStateRef?.overlayWindow && !appStateRef.overlayWindow.isDestroyed()
    ? appStateRef.overlayWindow.webContents
    : null;
  const agentWc = appStateRef?.agentView?.webContents || null;
  if (overlayWc) sendSync(overlayWc, { visible: false });
  if (agentWc) sendSync(agentWc, { visible: false });
  activeSurface = 'none';
  lastSentX = null;
  lastSentY = null;
}

function syncCursor() {
  const win = appStateRef?.overlayWindow;
  if (!win || win.isDestroyed() || !win.isVisible()) {
    if (activeSurface !== 'none') hideAllSurfaces();
    return;
  }
  try {
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
      if (activeSurface !== 'none') hideAllSurfaces();
      return;
    }
  } catch {
    return;
  }

  let pt;
  let content;
  try {
    pt = screen.getCursorScreenPoint();
    content = win.getContentBounds();
  } catch {
    return;
  }

  const overlayWc = win.webContents;
  const view = appStateRef?.agentView || null;
  const agentWc = view?.webContents || null;

  let surface = 'none';
  let viewBounds = null;
  if (pointInRect(pt, content) && !isOccludedBySettings(pt, appStateRef, win)) {
    const viewAttached = !!(
      view
      && isAlive(agentWc)
      && !appStateRef?.overlayCompact
      && !appStateRef?.agentLoading
    );
    if (viewAttached) {
      try {
        viewBounds = view.getBounds();
      } catch {
        viewBounds = null;
      }
      if (viewBounds && viewBounds.width > 0 && viewBounds.height > 0) {
        const agentRect = {
          x: content.x + viewBounds.x,
          y: content.y + viewBounds.y,
          width: viewBounds.width,
          height: viewBounds.height
        };
        if (pointInRect(pt, agentRect)) {
          surface = 'agent';
        } else {
          surface = 'overlay';
        }
      } else {
        surface = 'overlay';
      }
    } else {
      surface = 'overlay';
    }
  }

  const prevSurface = activeSurface;
  if (surface !== prevSurface) {
    if (prevSurface === 'overlay' && isAlive(overlayWc)) {
      sendSync(overlayWc, { visible: false });
    } else if (prevSurface === 'agent' && isAlive(agentWc)) {
      sendSync(agentWc, { visible: false });
    }
    activeSurface = surface;
    lastSentX = null;
    lastSentY = null;
  }

  if (surface === 'none') return;

  const targetWc = surface === 'agent' ? agentWc : overlayWc;
  if (!isAlive(targetWc)) return;

  let zoom = 1;
  try {
    const z = targetWc.getZoomFactor?.();
    if (Number.isFinite(z) && z > 0) zoom = z;
  } catch {
    zoom = 1;
  }

  const originX = surface === 'agent' ? content.x + viewBounds.x : content.x;
  const originY = surface === 'agent' ? content.y + viewBounds.y : content.y;
  const x = Math.round(((pt.x - originX) / zoom) * 10) / 10;
  const y = Math.round(((pt.y - originY) / zoom) * 10) / 10;
  const surfaceChanged = prevSurface !== surface;

  if (surfaceChanged || x !== lastSentX || y !== lastSentY) {
    lastSentX = x;
    lastSentY = y;
    sendSync(targetWc, { visible: true, x, y, force: surfaceChanged });
  }
}

function startCursorCloak(appState) {
  ensureIpcBound();
  appStateRef = appState;
  const win = appState?.overlayWindow;
  if (win && !win.isDestroyed()) {
    installOverlayCursorHide(win.webContents);
  }
  const agentWc = appState?.agentView?.webContents;
  if (isAlive(agentWc)) {
    installOverlayCursorHide(agentWc);
  }
  if (!syncTimer) {
    syncTimer = setInterval(syncCursor, 16);
  }
}

function stopCursorCloak() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  hideAllSurfaces();
}

module.exports = {
  startCursorCloak,
  stopCursorCloak,
  installOverlayCursorHide
};
