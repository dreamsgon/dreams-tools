/* The Google Drive sync window's only way to reach the desktop shell (desktop/main.cjs, "sync:" handlers). */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gmosSync", {
  status: () => ipcRenderer.invoke("sync:status"),
  choose: () => ipcRenderer.invoke("sync:choose"),
  googleClient: client => ipcRenderer.invoke("sync:google-client", client),
  googleSignIn: () => ipcRenderer.invoke("sync:google-signin"),
  googleSignOut: () => ipcRenderer.invoke("sync:google-signout"),
  check: () => ipcRenderer.invoke("sync:check"),
  run: choice => ipcRenderer.invoke("sync:run", choice ?? null),
  open: what => ipcRenderer.invoke("sync:open", what),
});
