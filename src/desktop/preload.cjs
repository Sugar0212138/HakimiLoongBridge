"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld(
  "codexBridgeDesktop",
  Object.freeze({
    platform: "desktop",
    invokeTool(name, args) {
      return ipcRenderer.invoke("bridge:invoke-tool", { name, args: args || {} });
    },
    getDesktopSummary() {
      return ipcRenderer.invoke("bridge:desktop-summary");
    },
    getWindowState() {
      return ipcRenderer.invoke("bridge:window-get-state");
    },
    setAlwaysOnTop(value) {
      return ipcRenderer.invoke("bridge:window-set-pin", Boolean(value));
    },
    setCollapsed(value) {
      return ipcRenderer.invoke("bridge:window-set-collapsed", Boolean(value));
    },
    toggleCompactWidth() {
      return ipcRenderer.invoke("bridge:window-toggle-width");
    },
    pickDirectory(defaultPath) {
      return ipcRenderer.invoke("bridge:pick-directory", { defaultPath: defaultPath || undefined });
    },
    minimizeToTray() {
      return ipcRenderer.invoke("bridge:window-hide-tray");
    },
    quitApp() {
      return ipcRenderer.invoke("bridge:app-quit");
    },
    onWindowStateChange(callback) {
      return subscribe("bridge:window-state", callback);
    },
    onSummaryChange(callback) {
      return subscribe("bridge:summary", callback);
    },
    onNavigateTab(callback) {
      return subscribe("bridge:navigate-tab", callback);
    },
  })
);
