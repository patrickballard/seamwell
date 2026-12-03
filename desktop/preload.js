// Only Seamwell's own status page (pages/status.html, a local file) gets these. The Seamwell web app
// and anything it frames never see them.
const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("seamwellDesktop", {
    retry: () => ipcRenderer.send("seamwell:retry"),
    quit: () => ipcRenderer.send("seamwell:quit"),
    open: (url) => ipcRenderer.send("seamwell:open", url),
    info: () => ipcRenderer.invoke("seamwell:info"),
  });
}
