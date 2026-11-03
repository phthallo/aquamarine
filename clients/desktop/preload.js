const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aquaticDesktop", {
  settings: () => ipcRenderer.invoke("settings:get"),
  setServer: (server) => ipcRenderer.invoke("settings:server", server),
  capture: (text) => ipcRenderer.invoke("capture", text),
  closeCapture: () => ipcRenderer.invoke("capture:close")
});
