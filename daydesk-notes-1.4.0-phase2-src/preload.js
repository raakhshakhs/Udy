const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('daydesk', {
  load: () => ipcRenderer.invoke('load'),
  panelMode: mode => ipcRenderer.invoke('panel-mode', mode),
  save: data => ipcRenderer.invoke('save', data),
  startup: value => ipcRenderer.invoke('startup', value),
  backup: mode => ipcRenderer.invoke('backup', mode),
  onQuickNote: listener => ipcRenderer.on('quick-note', () => listener()),
  onClose: listener => ipcRenderer.on('prepare-close', () => listener()),
  onUpdate: listener => ipcRenderer.on('prepare-update', () => listener()),
  finishUpdate: () => ipcRenderer.send('finish-update'),
  finishClose: () => ipcRenderer.send('finish-close')
});
