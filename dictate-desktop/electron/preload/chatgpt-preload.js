const { contextBridge, ipcRenderer } = require('electron');
const { initCursorCloakRenderer } = require('../cursorCloakRenderer');

initCursorCloakRenderer();

contextBridge.exposeInMainWorld('__dictateApi', {
  invoke(channel, payload) {
    return ipcRenderer.invoke('dictate', { channel, payload });
  },
  onPush(callback) {
    ipcRenderer.on('dictate-push', (_event, data) => {
      try {
        callback(data);
      } catch (e) {
        console.warn('[Dictate] push handler error:', e);
      }
    });
  }
});
