const { ipcRenderer } = require('electron');

const CURSOR_CSS = 'html,html *,html *::before,html *::after{cursor:none !important}';
const SVG_NS = 'http://www.w3.org/2000/svg';
const CURSOR_ID = '__dictate-fake-cursor';
const STYLE_ID = '__dictate-cursor-hide-style';

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function buildArrowSvg() {
  const svg = createSvgElement('svg', {
    width: 28,
    height: 28,
    viewBox: '0 0 28 28',
    'aria-hidden': 'true'
  });
  svg.style.cssText = 'display:block !important;width:28px !important;height:28px !important;overflow:visible !important;pointer-events:none !important;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,0.45)) !important;';
  const path = createSvgElement('path', {
    d: 'M2 2 L2 19.5 L6.6 15.2 L10.2 22.8 L12.9 21.5 L9.3 14.1 L15.6 14.1 Z',
    fill: '#ffffff',
    stroke: '#000000',
    'stroke-width': '1.5',
    'stroke-linejoin': 'round'
  });
  svg.appendChild(path);
  return svg;
}

function buildTextSvg() {
  const svg = createSvgElement('svg', {
    width: 28,
    height: 28,
    viewBox: '0 0 28 28',
    'aria-hidden': 'true'
  });
  svg.style.cssText = 'display:none !important;width:28px !important;height:28px !important;overflow:visible !important;pointer-events:none !important;';
  const d = 'M7 3 H13 M10 3 V17 M7 17 H13';
  const outline = createSvgElement('path', {
    d,
    fill: 'none',
    stroke: '#ffffff',
    'stroke-width': '3.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round'
  });
  const core = createSvgElement('path', {
    d,
    fill: 'none',
    stroke: '#000000',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round'
  });
  svg.appendChild(outline);
  svg.appendChild(core);
  return svg;
}

function buildResizeSvg() {
  const svg = createSvgElement('svg', {
    width: 28,
    height: 28,
    viewBox: '0 0 28 28',
    'aria-hidden': 'true'
  });
  svg.style.cssText = 'display:none !important;width:28px !important;height:28px !important;overflow:visible !important;pointer-events:none !important;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,0.45)) !important;';
  const path = createSvgElement('path', {
    d: 'M4 4 L11 4 L8.6 6.4 L13.6 11.4 L16 9 L16 16 L9 16 L11.4 13.6 L6.4 8.6 L4 11 Z',
    fill: '#ffffff',
    stroke: '#000000',
    'stroke-width': '1.3',
    'stroke-linejoin': 'round'
  });
  svg.appendChild(path);
  return svg;
}

const HOTSPOTS = {
  arrow: { x: 2, y: 2 },
  text: { x: 10, y: 10 },
  resize: { x: 10, y: 10 }
};

function detectShape(target) {
  if (!target || target.nodeType !== 1) return 'arrow';
  const el = target;
  if (el.id === 'resize-handle' || el.closest?.('#resize-handle')) return 'resize';
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return 'text';
  if (tag === 'INPUT') {
    const type = String(el.type || 'text').toLowerCase();
    if (!['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(type)) {
      return 'text';
    }
    return 'arrow';
  }
  if (el.isContentEditable) return 'text';
  try {
    if (el.closest?.('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
      return 'text';
    }
  } catch {
    /* ignore */
  }
  return 'arrow';
}

function initCursorCloakRenderer() {
  if (window.__dictateCursorCloakInit) return;
  window.__dictateCursorCloakInit = true;

  let cursor = null;
  let svgs = null;
  let supportsPopover = false;
  let currentShape = 'arrow';
  let visible = false;
  let lastX = -1;
  let lastY = -1;
  let lastDomEventAt = 0;
  let hideCssApplied = false;
  const styledRoots = new WeakSet();
  const pendingShadowScan = new Set();
  let shadowScanScheduled = false;

  function applyCursorCssToRoot(root) {
    if (!root || styledRoots.has(root)) return;
    styledRoots.add(root);
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CURSOR_CSS);
      root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
      return;
    } catch {
      /* fallback below */
    }
    try {
      if (root === document) {
        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement('style');
          style.id = STYLE_ID;
          style.textContent = CURSOR_CSS;
          (document.head || document.documentElement)?.appendChild(style);
        }
      } else if (root.appendChild) {
        const style = document.createElement('style');
        style.textContent = CURSOR_CSS;
        root.appendChild(style);
      }
    } catch {
      /* ignore */
    }
  }

  function scanShadowTree(rootNode, budget) {
    if (!rootNode || rootNode.nodeType !== 1 || budget.left <= 0) return;
    if (rootNode === cursor) return;
    budget.left -= 1;
    if (rootNode.shadowRoot) {
      applyCursorCssToRoot(rootNode.shadowRoot);
      for (const child of rootNode.shadowRoot.children) {
        if (budget.left <= 0) break;
        scanShadowTree(child, budget);
      }
    }
    const children = rootNode.children;
    if (!children || !children.length) return;
    for (let i = 0; i < children.length && budget.left > 0; i += 1) {
      scanShadowTree(children[i], budget);
    }
  }

  function flushShadowScan() {
    shadowScanScheduled = false;
    const budget = { left: 250 };
    for (const node of pendingShadowScan) {
      pendingShadowScan.delete(node);
      if (node && node.isConnected) scanShadowTree(node, budget);
      if (budget.left <= 0) break;
    }
    if (pendingShadowScan.size > 0 && !shadowScanScheduled) {
      shadowScanScheduled = true;
      requestAnimationFrame(flushShadowScan);
    }
  }

  function queueShadowScan(node) {
    if (!node || node.nodeType !== 1 || node === cursor) return;
    pendingShadowScan.add(node);
    if (!shadowScanScheduled) {
      shadowScanScheduled = true;
      requestAnimationFrame(flushShadowScan);
    }
  }

  function ensureMounted() {
    const host = document.documentElement;
    if (!cursor || !host) return false;
    if (!cursor.isConnected) {
      try {
        host.appendChild(cursor);
      } catch {
        return false;
      }
    }
    return cursor.isConnected;
  }

  function openTopLayer(repromote = false) {
    if (!supportsPopover || !cursor || !cursor.isConnected) return;
    try {
      const isOpen = cursor.matches(':popover-open');
      if (repromote && isOpen) {
        cursor.hidePopover();
        cursor.showPopover();
      } else if (!isOpen) {
        cursor.showPopover();
      }
    } catch {
      /* fallback z-index still active */
    }
  }

  function closeTopLayer() {
    if (!supportsPopover || !cursor || !cursor.isConnected) return;
    try {
      if (cursor.matches(':popover-open')) cursor.hidePopover();
    } catch {
      /* ignore */
    }
  }

  function setShape(shape) {
    const next = HOTSPOTS[shape] ? shape : 'arrow';
    if (next === currentShape || !svgs) return;
    svgs[currentShape].style.setProperty('display', 'none', 'important');
    svgs[next].style.setProperty('display', 'block', 'important');
    currentShape = next;
  }

  function showAt(x, y, shape = null) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!ensureMounted()) return;
    if (shape) setShape(shape);
    const spot = HOTSPOTS[currentShape] || HOTSPOTS.arrow;
    const tx = Math.round((x - spot.x) * 10) / 10;
    const ty = Math.round((y - spot.y) * 10) / 10;
    if (!visible) {
      visible = true;
      cursor.style.setProperty('display', 'block', 'important');
      openTopLayer(false);
    } else if (supportsPopover) {
      openTopLayer(false);
    }
    if (tx !== lastX || ty !== lastY) {
      lastX = tx;
      lastY = ty;
      cursor.style.setProperty('transform', `translate3d(${tx}px,${ty}px,0)`, 'important');
    }
  }

  function hide() {
    if (!cursor) return;
    if (!visible) return;
    visible = false;
    lastX = -1;
    lastY = -1;
    cursor.style.setProperty('display', 'none', 'important');
    closeTopLayer();
  }

  function buildCursor() {
    if (cursor) return true;
    if (!document.documentElement) return false;
    try {
      const existing = document.getElementById(CURSOR_ID);
      if (existing) existing.remove();

      const el = document.createElement('div');
      el.id = CURSOR_ID;
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('data-dictate-cursor', 'true');
      supportsPopover = typeof el.showPopover === 'function';
      if (supportsPopover) {
        el.setAttribute('popover', 'manual');
      }
      el.style.cssText = [
        'position:fixed !important',
        'inset:auto !important',
        'left:0 !important',
        'top:0 !important',
        'width:28px !important',
        'height:28px !important',
        'margin:0 !important',
        'padding:0 !important',
        'border:0 !important',
        'outline:0 !important',
        'background:transparent !important',
        'box-shadow:none !important',
        'overflow:visible !important',
        'pointer-events:none !important',
        'user-select:none !important',
        'z-index:2147483647 !important',
        'opacity:1 !important',
        'visibility:visible !important',
        'will-change:transform !important',
        'contain:layout style !important',
        'transform-origin:0 0 !important',
        'display:none !important'
      ].join(';');

      const builtSvgs = {
        arrow: buildArrowSvg(),
        text: buildTextSvg(),
        resize: buildResizeSvg()
      };
      el.appendChild(builtSvgs.arrow);
      el.appendChild(builtSvgs.text);
      el.appendChild(builtSvgs.resize);

      document.documentElement.appendChild(el);
      cursor = el;
      svgs = builtSvgs;
      return true;
    } catch {
      cursor = null;
      svgs = null;
      return false;
    }
  }

  function enableHideCss() {
    if (hideCssApplied) return;
    hideCssApplied = true;
    applyCursorCssToRoot(document);
    queueShadowScan(document.documentElement);
    try {
      ipcRenderer.send('dictate-cursor-ready');
    } catch {
      /* ignore */
    }
  }

  function onDomPointer(event) {
    if (!cursor && !buildCursor()) return;
    lastDomEventAt = performance.now();
    showAt(event.clientX, event.clientY, detectShape(event.target));
  }

  function onDomPointerDown(event) {
    onDomPointer(event);
    // If a click opens a modal/dialog/popover into the top layer, re-promote cursor above it.
    if (supportsPopover) {
      requestAnimationFrame(() => {
        if (visible) openTopLayer(true);
      });
    }
  }

  function start() {
    if (!buildCursor()) return;
    enableHideCss();

    const opts = { capture: true, passive: true };
    window.addEventListener('pointermove', onDomPointer, opts);
    window.addEventListener('mousemove', onDomPointer, opts);
    window.addEventListener('pointerdown', onDomPointerDown, opts);
    window.addEventListener('pointerup', onDomPointer, opts);
    window.addEventListener('wheel', onDomPointer, opts);
    window.addEventListener('click', () => {
      if (supportsPopover && visible) {
        requestAnimationFrame(() => {
          if (visible) openTopLayer(true);
        });
      }
    }, opts);

    if (document.documentElement) {
      const mo = new MutationObserver((records) => {
        if (cursor && !cursor.isConnected && document.documentElement) {
          ensureMounted();
          if (visible) openTopLayer(false);
        }
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (node.nodeType === 1 && node !== cursor) {
              queueShadowScan(node);
            }
          }
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  ipcRenderer.on('dictate-cursor-sync', (_event, payload) => {
    if (!payload) return;
    if (!payload.visible) {
      hide();
      return;
    }
    if (!cursor && !buildCursor()) return;
    if (!hideCssApplied) enableHideCss();
    // If live DOM pointer events are actively placing the cursor, avoid overriding sub-pixel position.
    const now = performance.now();
    if (!payload.force && visible && now - lastDomEventAt < 45) return;
    let shape = null;
    try {
      const hit = document.elementFromPoint(payload.x, payload.y);
      shape = hit ? detectShape(hit) : 'arrow';
    } catch {
      shape = 'arrow';
    }
    showAt(payload.x, payload.y, shape);
  });

  if (document.documentElement) {
    start();
  } else {
    window.addEventListener('DOMContentLoaded', start, { once: true });
  }
  window.addEventListener('DOMContentLoaded', () => {
    if (!cursor) start();
    else {
      ensureMounted();
      enableHideCss();
    }
  }, { once: true });
}

module.exports = {
  initCursorCloakRenderer,
  CURSOR_CSS
};
