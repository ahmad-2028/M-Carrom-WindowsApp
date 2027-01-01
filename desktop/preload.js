"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mcarromDesktop", {
  isDesktop: true,
  getServerUrl: () => ipcRenderer.invoke("mcarrom:get-server-url"),
  setServerUrl: (url) => ipcRenderer.invoke("mcarrom:set-server-url", url),
  openServerDialog: () => ipcRenderer.invoke("mcarrom:open-server-dialog"),
  retryConnection: () => ipcRenderer.invoke("mcarrom:retry-connection"),
  signInWithGoogle: () => ipcRenderer.invoke("mcarrom:google-signin"),
  loadAuthToken: () => ipcRenderer.invoke("mcarrom:load-auth-token"),
  saveAuthToken: (token) => ipcRenderer.invoke("mcarrom:save-auth-token", token),
  clearAuthToken: () => ipcRenderer.invoke("mcarrom:clear-auth-token")
});
