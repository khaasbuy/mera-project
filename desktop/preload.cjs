'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('usPrintingsDesktop', {
  isDesktop: true,
  getInfo: () => ipcRenderer.invoke('erp:get-desktop-info'),
  openDataFolder: () => ipcRenderer.invoke('erp:open-data-folder'),
  openBackupsFolder: () => ipcRenderer.invoke('erp:open-backups-folder'),
  createDesktopShortcut: () => ipcRenderer.invoke('erp:create-desktop-shortcut'),
  notifyAppReady: () => ipcRenderer.send('erp:app-ready'),
});

contextBridge.exposeInMainWorld('usPrintingsSplash', {
  onStatus: (handler) => {
    if (typeof handler !== 'function') return;
    ipcRenderer.on('splash:status', (_event, payload) => handler(payload));
  },
  onFadeOut: (handler) => {
    if (typeof handler !== 'function') return;
    ipcRenderer.on('splash:fade-out', () => handler());
  },
  retry: () => ipcRenderer.send('splash:retry'),
  openLog: () => ipcRenderer.send('splash:open-log'),
  quit: () => ipcRenderer.send('splash:quit'),
});
