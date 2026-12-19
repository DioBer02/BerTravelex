'use strict';
// Brücke zur Oberfläche von leoBerTravelex im Windows-Programm: window.btDesktop
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('btDesktop', {
  istDesktop: true,
  einstellungen: () => ipcRenderer.send('bt:einstellungen'),
  // nur auf der Statusseite des Programms (Start fehlgeschlagen / Einrichtung)
  statusEinstellungen: () => ipcRenderer.send('status:einstellungen'),
  statusNochmal: () => ipcRenderer.send('status:nochmal'),
});
