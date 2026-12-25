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
    pollSnapshot(args,token) { return ipcRenderer.invoke("bridge:desktop-poll",{args,token}); },
    resources(release=false) { return ipcRenderer.invoke("bridge:resources",release===true); },
    setResourceMode(mode) { return ipcRenderer.invoke("bridge:resource-mode",mode); },
    startWebMcp() { return ipcRenderer.invoke("bridge:web-mcp-start"); },
    checkWebDispatch(projectId) { return ipcRenderer.invoke("bridge:web-mcp-check", projectId); },
    startNgrok() { return ipcRenderer.invoke("bridge:ngrok-start"); },
    stopNgrok() { return ipcRenderer.invoke("bridge:ngrok-stop"); },
    openNgrokInspector() { return ipcRenderer.invoke("bridge:ngrok-open-inspector"); },
    projectCenter(payload) { return ipcRenderer.invoke("bridge:project-center",payload); },
    capabilityProfile(payload) { return ipcRenderer.invoke("bridge:capability-profile",payload); },
    productFeedback(payload) { return ipcRenderer.invoke("bridge:product-feedback",payload); },
    extensions(payload) { return ipcRenderer.invoke("bridge:extensions",payload); },
    feedbackHistory(payload) { return ipcRenderer.invoke("bridge:feedback-history",payload); },
    geminiWeb(action, data) {
      return ipcRenderer.invoke("bridge:gemini-web", { action, data });
    },
    previewRemoval(target) { return ipcRenderer.invoke("bridge:preview-removal",target); },
    removeConversation(target,selection) { return ipcRenderer.invoke("bridge:remove-conversation",{target,selection}); },
    onGeminiWeb(callback) {
      return subscribe("bridge:gemini-state", callback);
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
    openExternalUrl(url) {
      return ipcRenderer.invoke("bridge:open-external", { url });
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
    onTurnSettled(callback) { return subscribe("bridge:turn-settled",callback); },
    onNavigateTab(callback) {
      return subscribe("bridge:navigate-tab", callback);
    },
  })
);
