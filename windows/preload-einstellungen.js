'use strict';
// Brücke für das Einstellungsfenster: Geheimnisse gehen nur hinein, nie heraus (laden() meldet nur „gesetzt“)
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('einst', {
  laden: () => ipcRenderer.invoke('einst:laden'),
  ordnerWaehlen: () => ipcRenderer.invoke('einst:ordner'),
  speicherTesten: (e) => ipcRenderer.invoke('einst:speicherTest', e),
  renaultTesten: (e) => ipcRenderer.invoke('einst:renaultTest', e),
  speichern: (e) => ipcRenderer.invoke('einst:speichern', e),
  protokoll: () => ipcRenderer.invoke('einst:logs'),
});
