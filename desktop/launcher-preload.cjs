const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('finagentOffice', {
  join: (origin, fingerprint) => ipcRenderer.invoke('finagent:join-office', origin, fingerprint),
});
