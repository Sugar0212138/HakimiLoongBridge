const refreshPage = document.getElementById("refresh-page");
const pageVersion = document.getElementById("page-version");
let currentPage;
async function refresh(op) {
  const label = document.getElementById("state");
  try {
    const state = await chrome.runtime.sendMessage({op, ...(op === "refresh_page" && currentPage)});
    label.textContent = state.error || (state.connected ? "本机通道已连接" : "等待 Bridge") + " · " + (state.binding || "尚未绑定");
    if (op === "status") currentPage = state.url && {url:state.url,tabId:state.tabId};
    if (state.pageStatus) {
      pageVersion.textContent = "当前页面脚本 · " + state.pageStatus;
      refreshPage.hidden = !currentPage || state.pageStatus === chrome.runtime.getManifest().version;
    }
    if (op === "refresh_page" && state.error) pageVersion.textContent = "页面刷新未完成";
  } catch (e) { label.textContent = e.message; }
}
refreshPage.addEventListener("click",async () => {
  refreshPage.disabled = true;
  pageVersion.textContent = "正在刷新当前 Gemini 页面…";
  try { await refresh("refresh_page"); } finally { refreshPage.disabled = false; }
});
document.getElementById("extension").textContent = "ACBridge Gemini " + chrome.runtime.getManifest().version;
document.getElementById("bind").addEventListener("click", () => refresh("bind"));
refresh("status");
