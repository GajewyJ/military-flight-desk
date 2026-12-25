const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronSim', {
  isElectron: true,

  // Native Save File Dialog Window Popup
  saveFileDialog: (defaultFilename, content, extension = 'pln', filterName = 'MSFS Flight Plan') =>
    ipcRenderer.invoke('sim:save-file-dialog', { defaultFilename, content, extension, filterName }),

  // Native Save PDF Dialog Window Popup
  savePdfDialog: (defaultFilename, pdfBase64) =>
    ipcRenderer.invoke('sim:save-pdf-dialog', { defaultFilename, pdfBase64 }),

  // Reveal saved file in OS File Explorer / Finder
  showItemInFolder: (filePath) => ipcRenderer.invoke('sim:show-item', filePath),

  // The mobile page for a phone: start and stop the server, read its status, hand it the plan and the snapshots of the flight
  mobile: {
    start: () => ipcRenderer.invoke('mobile:start'),
    stop: () => ipcRenderer.invoke('mobile:stop'),
    status: () => ipcRenderer.invoke('mobile:status'),
    newKey: () => ipcRenderer.invoke('mobile:new-key'),
    publishPlan: (plan) => ipcRenderer.send('mobile:plan', plan),
    publishState: (state) => ipcRenderer.send('mobile:state', state),
    onStatus: (callback) => {
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('mobile:status', handler);
      return () => ipcRenderer.removeListener('mobile:status', handler);
    },
  },

  // Library of saved missions and flown flights, in the application's data folder
  library: {
    list: (kind) => ipcRenderer.invoke('library:list', kind),
    read: (kind, id) => ipcRenderer.invoke('library:read', kind, id),
    write: (kind, id, meta, data) => ipcRenderer.invoke('library:write', kind, id, meta, data),
    remove: (kind, id) => ipcRenderer.invoke('library:remove', kind, id),
  },

  // Live link to the simulator (SimConnect): switch on/off, read the status, receive the aircraft data
  simLink: {
    setEnabled: (on) => ipcRenderer.invoke('sim:link-enable', Boolean(on)),
    getStatus: () => ipcRenderer.invoke('sim:link-status'),
    onSample: (callback) => {
      const handler = (_event, sample) => callback(sample);
      ipcRenderer.on('sim:link-sample', handler);
      return () => ipcRenderer.removeListener('sim:link-sample', handler);
    },
    onStatus: (callback) => {
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('sim:link-status', handler);
      return () => ipcRenderer.removeListener('sim:link-status', handler);
    },
  },
});
