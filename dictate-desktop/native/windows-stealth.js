/**
 * Force WDA_EXCLUDEFROMCAPTURE on the overlay HWND.
 * Electron setContentProtection can be cleared by opacity/show cycles; Teams
 * screen share then captures the window. Re-applying affinity via user32 fixes it.
 */
const { spawn } = require('child_process');
const path = require('path');

const WDA_NONE = 0;
const WDA_EXCLUDEFROMCAPTURE = 0x11;
const SCRIPT = path.join(__dirname, 'windows-stealth.ps1');
const DIALOG_SCRIPT = path.join(__dirname, 'windows-dialog-stealth.ps1');

let dialogWatcher = null;
let dialogWatcherStopping = false;
let dialogWatcherFailures = 0;
let dialogWatcherFailedAt = 0;

function hwndString(win) {
  const buf = win.getNativeWindowHandle();
  if (!buf || !buf.length) return '';
  if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
  return String(buf.readUInt32LE(0));
}

function applyWindowsExcludeFromCapture(win, enable) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return false;
  let hwnd;
  try {
    hwnd = hwndString(win);
  } catch (e) {
    console.warn('[Dictate] HWND read failed:', e?.message || e);
    return false;
  }
  if (!hwnd || hwnd === '0') return false;

  const affinity = enable ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE;
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', SCRIPT,
        '-Hwnd', hwnd,
        '-Affinity', String(affinity)
      ],
      {
        windowsHide: true,
        stdio: 'ignore'
      }
    );
    child.unref?.();
    return true;
  } catch (e) {
    console.warn('[Dictate] SetWindowDisplayAffinity spawn failed:', e?.message || e);
    return false;
  }
}

function dialogWatcherAlive() {
  return !!(dialogWatcher && dialogWatcher.exitCode == null && !dialogWatcher.killed);
}

function startProcessCaptureExclusion() {
  if (process.platform !== 'win32') return false;
  if (dialogWatcherAlive()) return true;
  if (dialogWatcherFailures >= 3 && Date.now() - dialogWatcherFailedAt < 30000) return false;

  dialogWatcherStopping = false;
  let stderr = '';
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', DIALOG_SCRIPT,
        '-ProcessId', String(process.pid)
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe']
      }
    );
    dialogWatcher = child;
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-800);
    });
    child.on('exit', (code) => {
      if (dialogWatcher === child) dialogWatcher = null;
      if (dialogWatcherStopping || !code) return;
      dialogWatcherFailures += 1;
      dialogWatcherFailedAt = Date.now();
      console.warn('[Dictate] file-dialog capture exclusion stopped:', code, stderr.trim());
    });
    child.unref?.();
    return true;
  } catch (e) {
    dialogWatcher = null;
    dialogWatcherFailures += 1;
    dialogWatcherFailedAt = Date.now();
    console.warn('[Dictate] file-dialog capture exclusion failed:', e?.message || e);
    return false;
  }
}

function stopProcessCaptureExclusion() {
  dialogWatcherStopping = true;
  const child = dialogWatcher;
  dialogWatcher = null;
  if (!child || child.killed) return;
  try { child.kill(); } catch { /* ignore */ }
}

module.exports = {
  applyWindowsExcludeFromCapture,
  startProcessCaptureExclusion,
  stopProcessCaptureExclusion,
  WDA_EXCLUDEFROMCAPTURE,
  WDA_NONE
};
