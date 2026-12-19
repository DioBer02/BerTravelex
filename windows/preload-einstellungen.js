'use strict';
// Brücke für das Einstellungsfenster: Geheimnisse gehen nur hinein, nie heraus (laden() meldet nur „gesetzt“)
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('einst', {
  laden: () => ipcRenderer.invoke('einst:laden'),
  ordnerWaehlen: () => ipcRenderer.invoke('einst:ordner'),
  speicherTesten: (e) => ipcRenderer.invoke('einst:speicherTest', e),
  fahrzeugTesten: (e) => ipcRenderer.invoke('einst:fahrzeugTest', e),
  anmelden: (e) => ipcRenderer.invoke('einst:anmelden', e),
  anmeldenAbbrechen: () => ipcRenderer.invoke('einst:anmeldenAbbrechen'),
  beiCode: (f) => { ipcRenderer.removeAllListeners('einst:fzInfo'); ipcRenderer.on('einst:fzInfo', (_e, d) => f({ code: String(d && d.code || ''), url: String(d && d.url || '') })); },
  speichern: (e) => ipcRenderer.invoke('einst:speichern', e),
  protokoll: () => ipcRenderer.invoke('einst:logs'),
});
