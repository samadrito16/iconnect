const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('capturePicker', {
  list: () => ipcRenderer.invoke('capture:list'),
  choose: (index, audio) => ipcRenderer.send('capture:select', index, audio),
  cancel: () => ipcRenderer.send('capture:select', null, false),
})
