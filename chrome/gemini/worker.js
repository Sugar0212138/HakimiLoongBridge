const host = "com.acbridge.gemini";
const extensionVersion = chrome.runtime.getManifest().version;
let port, tail = Promise.resolve(), retry, nativeReady = false;
let target = "", bindWaiter = null;
const requests = new Map();
// Deliberately session-local. After a worker restart we can no longer prove
// ownership, so all old tabs are treated as user tabs.
const managedTabs = new Map();
function touchManaged(id) {
  const record=managedTabs.get(id);
  if (record) record.used=Date.now();
}
async function createManaged(url,key,active) {
  const tab=await chrome.tabs.create({url,active});
  managedTabs.set(tab.id,{key,url,used:Date.now()});
  return tab;
}
const serial = fn => { const p = tail.then(fn); tail = p.catch(() => {}); return p; };
const profileReady = (async () => {
  const { profile } = await chrome.storage.local.get("profile");
  if (profile) return profile;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ profile: id });
  return id;
})();
function boundUrl(s) {
  try {
    const u = new URL(s);
    if (u.origin === "https://gemini.google.com" && /^\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)\/?$/.test(u.pathname))
      return u.origin + u.pathname.replace(/\/$/, "");
  } catch {}
  return "";
}
const fresh = s => typeof s === "string" && /^new:[0-9a-f-]{36}$/i.test(s);
const landingUrl = s => typeof s === "string" && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem\/[\w-]+)$/.test(s);
function address(s) {
  try {
    const u = new URL(s);
    if (u.username || u.password) return "";
    const account = u.pathname.match(/^\/u\/(\d+)\//)?.[1];
    if (u.searchParams.getAll("authuser").some(value => value !== account)) return "";
    const path = u.origin + u.pathname.replace(/\/$/, "");
    return landingUrl(path) ? path : boundUrl(s);
  } catch { return ""; }
}
const hintKey = url => "tab:" + url;
async function hintTab(url) {
  const key = hintKey(url);
  const id = (await chrome.storage.session.get(key))[key];
  return id == null ? null : chrome.tabs.get(id).catch(() => null);
}
async function locate(url, readOnly = false) {
  const pinned = await hintTab(url);
  if (fresh(url)) return pinned;
  if (pinned && address(pinned.url) === url) return pinned;
  if (pinned && !readOnly) return null;
  if (!url || boundUrl(url) !== url) return null;
  const { hint } = await chrome.storage.session.get("hint");
  if (hint?.url === url) {
    const tab = await chrome.tabs.get(hint.tab).catch(() => null);
    if (tab && address(tab.url) === url) return tab;
    if (tab && !readOnly) return null;
  }
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  const matches = tabs.filter(t => address(t.url) === url);
  if (matches.length !== 1) return null;
  if (!readOnly) await chrome.storage.session.set({ hint: { url, tab: matches[0].id } });
  return matches[0];
}
async function messagePage(id, message, timeout = 6000) {
  let timer;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(id, message, { frameId: 0 }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error("网页未响应")), timeout); }),
    ]);
  } finally { clearTimeout(timer); }
}
const scriptRefreshes = new Map();
// Runs in the selected tab before an unattended reload, even if its content script is stale.
function idleGeminiPage(expected) {
  if (location.origin + location.pathname.replace(/\/$/,"") !== expected) return false;
  const editors = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""]')];
  if (!editors.some(el => el.getClientRects().length) || editors.some(el => (el.value || el.textContent || "").trim() ||
      el.querySelector('img,svg,canvas,audio,video,iframe,input,object,math,[contenteditable="false"]') ||
      (document.hasFocus() && el.contains(document.activeElement)))) return false;
  return !document.querySelector('button.stop,button.stop-button,[data-test-id="stop-button"],button[aria-label*="Stop generating" i],button[aria-label*="Stop response" i],button[aria-label*="停止生成"],button[aria-label*="停止回答"],model-response[aria-busy="true"],[data-generation-state="streaming"],[data-state="awaiting-confirmation"],[role="dialog"],input-area-v2 .attachment-container,input-area-v2 .file-preview,uploader-file-preview') &&
    ![...document.querySelectorAll('input[type="file"]')].some(el => el.files?.length);
}
function refreshPageScript(tab, expected, current, automatic = false) {
  if (!tab || !expected || address(tab.url) !== expected) return Promise.reject(Error("找不到对应的 Gemini 标签页，请重新打开原对话。"));
  const running = scriptRefreshes.get(tab.id);
  if (running) return running.url === expected ? running.promise : Promise.reject(Error("标签页正在切换对话，请重试。"));
  const verifyTab = async () => {
    const live = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current() || !live || address(live.url) !== expected || (live.pendingUrl && address(live.pendingUrl) !== expected))
      throw Error("刷新期间标签页或所选对话已变化。");
    return live;
  };
  const promise = (async () => {
    const deadline = Date.now() + 12000;
    let reloaded = false;
    do {
      const live = await verifyTab();
      if (live.status !== "loading") {
        const info = await messagePage(tab.id,{op:"page_version"},1000).catch(() => null);
        const checked = await verifyTab();
        if (checked.status !== "loading" && info?.pageVersion === extensionVersion) return;
        if (checked.status !== "loading" && !reloaded) {
          if (automatic) {
            const [check] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:idleGeminiPage,args:[expected]}).catch(() => []);
            if (check?.result !== true || [...requests.values()].some(r => r.tabId === tab.id))
              throw Error("页面脚本未连接，无法确认原页空闲。可按需点「刷新 Gemini 页面」。");
            await verifyTab();
          }
          if ([...requests.values()].some(r => r.tabId === tab.id && !r.read))
            throw Error("本轮发送正在准备或点击，请稍后刷新。");
          await chrome.tabs.reload(tab.id);
          reloaded = true;
        }
      }
      await new Promise(resolve => setTimeout(resolve,200));
    } while (Date.now() < deadline);
    throw Error("刷新后仍未收到当前版本页面脚本的响应，请检查 Gemini 网页是否已加载。");
  })().finally(() => scriptRefreshes.delete(tab.id));
  scriptRefreshes.set(tab.id,{url:expected,promise});
  return promise;
}
// A reload can replace the document without changing the URL or the tab ID.
const pageReads = new Set();
function invalidatePageReads(id) {
  for (const read of pageReads) if (read.id === id) read.stale = true;
}
// The old document can still answer messages after Chrome starts a navigation,
// including a reload whose pending URL matches the currently committed URL.
const navigating = tab => tab.status === "loading" || !!tab.pendingUrl;
async function page(tab, url, args) {
  if (!tab || !url || address(tab.url) !== url) throw Error("原对话当前不可用");
  if (navigating(tab)) {
    const reason = args.op === "commit" ? "点击前标签页开始切换或刷新，已保留草稿，请核对原对话。" :
      "标签页正在切换或刷新，等待核对原对话。";
    return {status:"review",reason,error:reason};
  }
  if (args.op === "prepare" || args.op === "commit") return messagePage(tab.id, {...args, url});
  const read = {id:tab.id, stale:false};
  pageReads.add(read);
  try {
    const response = await messagePage(tab.id, {...args, url});
    const live = await chrome.tabs.get(tab.id).catch(() => null);
    if (read.stale || !live || navigating(live) || address(live.url) !== url) {
      const reason = "读取期间标签页已切换或刷新，正在重新核对原对话。";
      return {status:"review",reason,error:reason};
    }
    if (["ping","inspect"].includes(args.op) && response && response.pageVersion !== extensionVersion) {
      return {attention:"page",scriptUnavailable:true,error:`扩展已加载 ${extensionVersion}，所选标签页仍在使用旧脚本。请点「刷新 Gemini 页面」。`};
    }
    const final = args.op === "inspect" ? response : response?.finalTurn;
    if (final?.status === "final" && final.endObservation) {
      final.endObservation.tabActive = live.active;
      final.endObservation.version = response.pageVersion;
    }
    return response;
  } finally {
    pageReads.delete(read);
  }
}
const accountPath = url => new URL(url).pathname.match(/^\/u\/\d+(?=\/|$)/)?.[0] || "";
async function discoverChats(connection, m) {
  let temporary, landing;
  try {
    const tabs = (await chrome.tabs.query({url:"https://gemini.google.com/*"})).filter(t => address(t.url))
      .sort((a,b) => Number(!!b.active) - Number(!!a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const account = accountPath(m.landing || tabs[0]?.url || "https://gemini.google.com/app");
    landing = "https://gemini.google.com" + account + "/app";
    const sources = tabs.filter(t => accountPath(t.url) === account).slice(0, 12);
    if (!sources.length) {
      temporary = await chrome.tabs.create({url:landing, active:false});
      sources.push(temporary);
    }
    const results = await Promise.all(sources.map(async source => {
      const end = Date.now() + 5000;
      let loaded;
      do {
        const tab = await chrome.tabs.get(source.id).catch(() => null);
        if (!tab || port !== connection) return;
        if (tab.url?.startsWith("https://accounts.google.com/")) return {attention:"login"};
        const url = address(tab.url);
        if (url && accountPath(url) === account) {
          const result = await page(tab, url, {op:"list_chats"}).catch(() => null);
          if (result?.attention) return result;
          if (result?.pageVersion === extensionVersion) {
            loaded = result;
            if (result.chats?.length || source !== temporary) return result;
          }
        }
        if (source !== temporary && tab.status !== "loading") return;
        await new Promise(resolve => setTimeout(resolve, 200));
      } while (Date.now() < end);
      return loaded;
    }));
    const reserved = new Set();
    for (const key of m.drafts || []) {
      const tab = await hintTab(key);
      if (tab) reserved.add(address(tab.url));
    }
    const chats = new Map();
    for (const result of results) for (const c of result?.chats || []) {
      if (chats.size >= 200) break;
      if (boundUrl(c.url) === c.url && c.url && accountPath(c.url) === account && !reserved.has(c.url) && !chats.get(c.url))
        chats.set(c.url, c.title);
    }
    const error = results.some(r => Array.isArray(r?.chats)) ? "" : results.some(r => r?.attention === "login")
      ? "请先登录 Gemini，再刷新网页对话。" : "请重新加载扩展并刷新 Gemini 网页，再读取对话。";
    post(connection, "catalog_result", {profile:m.profile, nonce:m.nonce, landing, chats:Array.from(chats, ([url,title]) => ({url,title})), error});
  } catch {
    post(connection, "catalog_result", {profile:m.profile, nonce:m.nonce, error:"暂时无法读取 Gemini 网页对话，请重试。"});
  } finally {
    if (temporary) {
      const tab = await chrome.tabs.get(temporary.id).catch(() => null);
      if (tab && !tab.active && address(tab.url) === landing) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}
async function queryUsage(connection, m) {
  let tab;
  let outcome = {status: "unavailable"};
  try {
    if (!landingUrl(m.landing)) throw Error("无效用量入口");
    tab = await chrome.tabs.create({url: m.landing, active: false});
    const steps = {};
    const deadline = Date.now() + 12000;
    while (port === connection && Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url && current.url !== "about:blank") {
        const url = new URL(current.url);
        if (url.origin === "https://accounts.google.com") { outcome = {status: "login"}; break; }
        if (url.origin !== "https://gemini.google.com" || accountPath(url) !== accountPath(m.landing)) break;
        const read = await messagePage(tab.id, {op: "usage_step", ...steps}, Math.min(1500, Math.max(1, deadline - Date.now()))).catch(() => null);
        if (read?.status === "ok" || read?.status === "login") { outcome = read; break; }
        if (read?.status === "openedSettings" || read?.status === "openedUsage") steps[read.status] = true;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  } catch {} finally {
    if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
    post(connection, "quota_result", {profile: m.profile, nonce: m.nonce, ...outcome});
  }
}
// A reloaded extension can lose its tab hint while the draft is still present.
// Probe only the exact account's landing page, without activating or reloading it.
async function checkDraft(connection, m) {
  const done = fields => post(connection, "draft_result", {profile:m.profile, nonce:m.nonce, request_id:m.request_id, ...fields});
  if (!fresh(m.url) || !landingUrl(m.landing) || m.url !== target) return done({error:"所选新对话已变化"});
  const pinned = await hintTab(m.url);
  const tabs = (pinned ? [pinned] : await chrome.tabs.query({url:"https://gemini.google.com/*"}))
    .filter(tab => address(tab.url) === m.landing);
  if (!tabs.length) return done({error:"未找到原新对话页。请核对网页记录，未重新发送。"});
  const results = await Promise.all(tabs.map(async tab => {
    if (navigating(tab) || [...requests.values()].some(r => r.tabId === tab.id)) return null;
    const version = await messagePage(tab.id,{op:"page_version"},1000).catch(() => null);
    if (!version) {
      // Restore the isolated listener after an extension update. A reload could erase the user's draft.
      const live = await chrome.tabs.get(tab.id).catch(() => null);
      if (!live || navigating(live) || address(live.url) !== m.landing || target !== m.url || port !== connection) return null;
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:["page.js","deletions.js"]}).catch(() => {});
    }
    const result = await page(tab,m.landing,{op:"check_draft",turn:{request_id:m.request_id,text:m.text}}).catch(()=>null);
    if (result?.pageVersion !== extensionVersion) return null;
    return {tab:tab.id,ticket:result.ticket,error:result.error,hasRequest:result.hasRequest};
  }));
  if (m.url !== target || port !== connection) return;
  const found = results.filter(r=>r?.ticket);
  if (results.includes(null)) return done({error:"有新对话页无法核对，请等页面就绪后重试。"});
  const mismatches = results.filter(r=>r.hasRequest);
  if (found.length + mismatches.length > 1) return done({error:"多个页面保留同一轮草稿，无法唯一定位。"});
  if (!found.length) return done({error:mismatches[0]?.error || (results.length === 1 && results[0].error) ||
    "没有找到与本轮完全一致的网页草稿。"});
  done({tab:found[0].tab,ticket:found[0].ticket});
}
async function checkFirst(connection, m) {
  const existing = !!m.predecessorId;
  if (existing && boundUrl(m.url) !== m.url) throw Error("原对话地址无效");
  const pinned = existing ? await locate(m.url,true) : await hintTab(m.url);
  const tabs = pinned ? [pinned] : existing ? [] : await chrome.tabs.query({url:"https://gemini.google.com/*"});
  const eligible = tabs.filter(tab => existing ? address(tab.url) === m.url : boundUrl(tab.url) && address(tab.url).startsWith(m.landing + "/"));
  const matches = [];
  let unreadable = false;
  await Promise.all(eligible.map(async tab => {
    const canonical = address(tab.url);
    const found = await page(tab, canonical, existing ? {op:"check_successor",text:m.text,predecessorId:m.predecessorId} :
      {op:"check_first", text:m.text, closed:m.closed === true}).catch(() => null);
    if (found?.pageVersion !== extensionVersion) { unreadable = true; return; }
    if (found.proof) matches.push({canonical, title:found.title, proof:{...found.proof, tab:tab.id}});
  }));
  const result = matches.length === 1 && !unreadable ? matches[0] : null;
  if (result && m.expected?.canonical === result.canonical && ["id","document","node","tab","displayDigest"].every(k => result.proof[k] === m.expected.proof?.[k]))
    await chrome.storage.session.set({[hintKey(result.canonical)]:result.proof.tab});
  post(connection, "first_result", {profile:m.profile, nonce:m.nonce, request_id:m.request_id, ...result,
    ...(!result && {error: existing ? "请打开原对话，确认上一次提问之后只有本轮完整提问，再重试。" : unreadable ? "请刷新已打开的 Gemini 对话页，再核对首条提问。" : matches.length > 1 ?
      "有多个网页匹配这条提问，请在原网页核对。" : "没有找到能唯一确认的完整首条提问。请打开原聊天后重试。"})});
}
// This operation requires a separate, confirmed desktop request. Never replay
// it on reconnect or select a page by title or by the currently focused tab.
async function deleteChat(connection, m) {
  const done = fields => post(connection,"delete_result",{profile:m.profile,url:m.url,nonce:m.nonce,...fields});
  const matching = async () => (await chrome.tabs.query({url:"https://gemini.google.com/*"})).filter(t=>address(t.url)===m.url);
  const tabs = await matching();
  if (tabs.length>1) return done({error:"原对话在多个标签页打开，请只保留一个。"});
  const tab = tabs[0] || await chrome.tabs.create({url:m.url,active:false});
  const deadline=Date.now()+7000;
  while (port===connection && Date.now()<deadline) {
    const current=await chrome.tabs.get(tab.id);
    if (!navigating(current) && address(current.url)===m.url) {
      if ([...requests.values()].some(r=>r.tabId===tab.id || r.turn.canonical===m.url || r.turn.url===m.url))
        return done({error:"原对话仍在处理消息"});
      const version=await messagePage(tab.id,{op:"page_version"},800).catch(()=>null);
      if (version?.pageVersion!==extensionVersion) {
        // An extension update can orphan a tab. Restore only the deletion
        // listener, without reloading the document or retrying a command.
        try { await chrome.scripting.executeScript({target:{tabId:tab.id},files:["deletions.js"]}); }
        catch { return done({error:"未能加载删除脚本，请在 Bridge 刷新 Gemini 页面。"}); }
      }
      const live=await matching();
      if (port!==connection || live.length!==1 || live[0].id!==tab.id || navigating(live[0]) ||
          [...requests.values()].some(r=>r.tabId===tab.id || r.turn.canonical===m.url || r.turn.url===m.url))
        return done({error:"原对话标签页或轮次已变化，未执行删除。"});
      const result=await messagePage(tab.id,{op:"delete_chat",url:m.url,version:extensionVersion,expires:Date.now()+8500},10000);
      return done(result?.deleted===true && result.url===m.url ? {deleted:true} :
        {error:result?.error || "未确认网页删除结果，请核对原页。"});
    }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  done({error:"无法核对原页和扩展版本，未执行删除。"});
}
function track(message, recovering = false) {
  const turn = {...message, recovering, started:Date.now()};
  const request = {turn, lastReport:"", timer:null, tabId:null};
  requests.set(turn.request_id, request);
  return request;
}
function stopTracking(id) {
  const request = requests.get(id);
  if (request) touchManaged(request.tabId);
  if (request) clearInterval(request.timer);
  requests.delete(id);
}
function post(connection, type, data = {}) {
  if (port === connection) connection.postMessage({ type, ...data });
}
function report(connection, t, type, fields = {}) {
  post(connection, type, { profile: t.profile, request_id: t.request_id, url: t.url, ...(t.canonical && {canonical: t.canonical}), ...fields });
}
async function activateChat(tab, url) {
  const peers = [...requests.values()].filter(r => r.turn.url !== url && r.turn.canonical !== url && r.tabId != null && r.tabId !== tab.id);
  const tabs = await Promise.all(peers.map(r => chrome.tabs.get(r.tabId).catch(() => null)));
  if (tabs.some(peer => peer?.windowId === tab.windowId)) {
    // Two active chats need two active tabs. Keep the current browser window and its active turn in place.
    await chrome.windows.create({tabId:tab.id,focused:false});
    return chrome.tabs.get(tab.id);
  }
  return tab.active ? tab : chrome.tabs.update(tab.id,{active:true});
}
async function selectTab(m, readOnly = false) {
  let tab = await locate(m.url,readOnly);
  let openingDraft = false;
  if (m.ensure && !tab) {
    if (fresh(m.url) && landingUrl(m.landing)) {
      tab = await createManaged(m.landing,m.url,requests.size===0);
      openingDraft = true;
    }
    else if (boundUrl(m.url) === m.url && m.url) {
      const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
      tab = tabs.find(t => boundUrl(t.url) === m.url) || await createManaged(m.url,m.url,false);
    }
  }
  if (tab) {
    touchManaged(tab.id);
    await chrome.storage.session.set({ [hintKey(m.url)]: tab.id });
    const expected = fresh(m.url) ? m.landing : m.url;
    if (m.ensure && (openingDraft || address(tab.url) === expected) && (m.type === "prepare" || fresh(m.url) || tab.frozen || tab.discarded))
      tab = await activateChat(tab,m.url);
  }
  return tab;
}
function following(url) {
  return url && [...requests.values()].find(({turn}) => turn.anchor?.id && (turn.canonical || turn.url) === url);
}
function finishFromLiveRead(connection, request, result) {
  if (!request || port !== connection || requests.get(request.turn.request_id) !== request) return;
  const turn = request.turn;
  const final = result?.finalTurn;
  if (result?.pageVersion !== extensionVersion || result.historyUrl !== (turn.canonical || turn.url) ||
      final?.status !== "final" || final.request_id !== turn.request_id || final.anchor?.id !== turn.anchor.id ||
      final.anchor.index !== turn.bookmark.count || !final.text?.trim() ||
      new TextEncoder().encode(JSON.stringify(final)).length > 700000) return;
  report(connection,turn,"final",{anchor:final.anchor, text:final.text, title:final.title,
    endEvidence:final.endEvidence, endObservation:final.endObservation});
  stopTracking(turn.request_id);
}
async function waitForEditor(tab, expected, isNew, current, nonce, history = false, follow) {
  const end = Date.now() + 8000;
  let result;
  let missed = 0;
  const unavailable = {scriptUnavailable:true,error:"所选标签页的页面脚本未响应，请点「刷新 Gemini 页面」。"};
  const missingTab = {attention:"page", error:"找不到所选 Gemini 标签页，请在 Bridge 点「重新打开」。"};
  if (!tab) return missingTab;
  while (tab && current() && Date.now() < end) {
    tab = await chrome.tabs.get(tab.id).catch(() => null);
    if (!tab) return missingTab;
    if (/^https:\/\/accounts\.google\.com\//.test(tab.url || "")) return {attention: "login", error: "需要登录 Gemini"};
    if (tab.url && tab.url !== "about:blank" && address(tab.url) !== expected) {
      return {attention:"page", error:"标签页地址与选中的 Gemini 账号或对话不符，请核对原页。"};
    }
    result = tab.url && tab.url !== "about:blank"
      ? await page(tab, expected, {op:"ping", fresh:isNew, nonce, history,follow}).catch(() => null)
      : {error:"所选 Gemini 标签页仍在加载，请稍后点「重新打开」。"};
    if (result?.attention || (result?.ok && result.nonce === nonce)) return result;
    missed = !result && tab.status !== "loading" ? missed + 1 : 0;
    if (missed >= 2) return unavailable;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return result?.error ? result : unavailable;
}
let probeNonce;
async function checkReady(connection, m, tab) {
  const expected = fresh(m.url) ? m.landing : m.url;
  const request = following(m.url);
  const result = await waitForEditor(tab, expected, fresh(m.url), () => port === connection && probeNonce === m.nonce, m.nonce, !fresh(m.url),request?.turn);
  if (probeNonce === m.nonce) finishFromLiveRead(connection,request,result);
  if (probeNonce === m.nonce) post(connection, "pong", {profile: m.profile, nonce: m.nonce,
    ...(result?.deletedUrl === expected && boundUrl(expected) && {deletedUrl:expected}),
    url: result?.ok && result.nonce === m.nonce ? m.url : "", title: result?.title,
    historyUrl:result?.historyUrl, history:result?.history, historyBefore:result?.historyBefore, historyEdge:result?.historyEdge, historyNotice:result?.historyNotice,
    reason: result?.error, attention: result?.attention, scriptUnavailable:result?.scriptUnavailable === true});
}
async function inspect(connection, request) {
  const {turn} = request;
  if (port !== connection || requests.get(turn.request_id) !== request) return;
  let r;
  try {
    const tab = await locate(turn.url, !!turn.anchor?.id);
    if (tab) request.tabId = tab.id;
    if (fresh(turn.url)) {
      const canonical = boundUrl(tab?.url);
      if (tab && address(tab.url) === turn.landing) {
        const original = await page(tab, turn.landing, {op:"inspect", turn});
        // The landing page can explain a delay, but only a dedicated chat URL can be adopted.
        if (original?.anchor) {
          const attention = ["tool_confirmation", "interrupted", "page_changed"].includes(original.status) && original.reason;
          r = {status:attention ? "review" : "waiting", error:original.reason,
            reason:original.reason || "原页已出现本轮提问，正在等待 Gemini 分配对话地址。"};
        } else r = original;
      }
      else if (canonical && canonical.startsWith(turn.landing + "/") && (!turn.canonical || canonical === turn.canonical)) {
        r = await page(tab, canonical, {op: "inspect", turn});
        if (r?.anchor) {
          turn.canonical = canonical;
          const owned=managedTabs.get(tab.id);
          if (owned?.key===turn.url) Object.assign(owned,{key:canonical,url:canonical,used:Date.now()});
          r.canonical = canonical;
          await chrome.storage.session.set({[hintKey(canonical)]: tab.id});
        }
      } else {
        r = {status:"review",reason:tab ? "新对话标签页已离开原 Gemini 入口，尚未确认首条提问的地址。" :
          "原新对话标签页已关闭，请在已打开的原聊天中找回首条提问。"};
      }
    } else r = tab ? await page(tab, turn.url, { op: "inspect", turn }) :
      {error:"找不到唯一对应原对话地址的标签页，等待原页重新连接。"};
  } catch {
    r = {error:"原对话的页面脚本未响应，正在重试读取本轮回复。"};
  }
  if (port !== connection || requests.get(turn.request_id) !== request) return;
  const states = ["sent", "generating", "tool_confirmation", "interrupted", "page_changed", "review", "final"];
  if (r?.status === "waiting" && Date.now() - turn.started < 12000 && !turn.recovering) return;
  if (!states.includes(r?.status)) r = { status: turn.anchor ? "page_changed" : "review", attention: r?.attention,
    reason: r?.reason || r?.error || (turn.anchor ? "原页面暂未返回已确认轮次的状态，正在重试。" : "尚未找到能唯一确认的本轮提问") };
  if (r.text && (new TextEncoder().encode(r.text).length > 700000 || new TextEncoder().encode(JSON.stringify(r)).length > 850000))
    r = { status: "page_changed", anchor: r.anchor, text: r.text.slice(0, 50000), reason: "正文超过通道容量，已保存开头，请打开原对话继续" };
  const signature = JSON.stringify(r);
  if (signature !== request.lastReport) {
    const { status, ...fields } = r;
    report(connection, turn, status, fields);
    request.lastReport = signature;
  }
  if (r.anchor) turn.anchor = {...turn.anchor, ...r.anchor};
  if (r.status === "generating" && r.streamObserved) turn.sawGenerating = true;
  if (r.ambiguous || r.status === "final" || r.status === "interrupted") stopTracking(turn.request_id);
}
function observe(connection, request) {
  let pending;
  let reread = false;
  const read = () => {
    if (pending) { reread = true; return pending; }
    pending = (async () => {
      do {
        reread = false;
        await inspect(connection, request);
      } while (reread && requests.get(request.turn.request_id) === request);
    })().finally(() => { pending = null; });
    return pending;
  };
  request.timer = setInterval(() => read().catch(() => {}), 900);
  request.read = read;
  return read();
}
async function attend(m) {
  // A provisional tab may already contain the first sent turn. Never replace it
  // with a blank page once the Bridge has granted a click.
  const pinned = m.url && await hintTab(m.url);
  const loginTab = pinned && /^https:\/\/accounts\.google\.com\//.test(pinned.url || "");
  let tab = loginTab ? pinned : null;
  if (!tab && fresh(m.url) && pinned &&
      (address(pinned.url) === m.landing || boundUrl(pinned.url).startsWith(m.landing + "/"))) tab = pinned;
  if (!tab && boundUrl(m.url)) tab = await selectTab({...m, ensure:true});
  if (!tab && fresh(m.url) && !m.observeOnly && landingUrl(m.landing)) {
    tab = await chrome.tabs.create({url:m.landing, active:true});
    await chrome.storage.session.set({[hintKey(m.url)]: tab.id});
  }
  if (!tab && !m.url && landingUrl(m.landing)) tab = await chrome.tabs.create({url:m.landing, active:true});
  if (!tab) return false;
  await chrome.tabs.update(tab.id, {active:true});
  await chrome.windows.update(tab.windowId, {focused:true});
  return true;
}
async function inspectResources(connection,m) {
  const protect=new Set(m.protect);
  const idleMs=m.action==="release" ? 0 : m.idleMs;
  const sweep=m.action==="release" || (m.action==="auto" && Number.isSafeInteger(idleMs) && idleMs>0);
  const deadline=Date.now()+3500;
  let managed=0,sleeping=0,released=0;
  for (const [id,record] of managedTabs) {
    const tab=await chrome.tabs.get(id).catch(()=>null);
    if (!tab || managedTabs.get(id)!==record) continue;
    if (fresh(record.key) || !boundUrl(record.url) || address(tab.url)!==record.url) continue;
    managed++;
    if (tab.discarded) { sleeping++; continue; }
    const eligible=live=>port===connection && nativeReady && managedTabs.get(id)===record &&
      live && address(live.url)===record.url && !navigating(live) && !live.discarded &&
      !live.active && !live.pinned && !live.audible && live.autoDiscardable!==false &&
      !scriptRefreshes.has(id) && record.url!==target && !protect.has(record.url) &&
      ![...requests.values()].some(r=>r.tabId===id || r.turn.url===record.url || r.turn.canonical===record.url);
    if (!eligible(tab)) { touchManaged(id); continue; }
    if (!sweep || Date.now()-record.used<idleMs || Date.now()>=deadline) continue;
    const proof=await messagePage(id,{op:"can_discard",url:record.url,idleMs},600).catch(()=>null);
    if (proof?.pageVersion!==extensionVersion || proof.idle!==true) continue;
    const live=await chrome.tabs.get(id).catch(()=>null);
    if (Date.now()>=deadline || !eligible(live) || Date.now()-record.used<idleMs) continue;
    const discarded=await chrome.tabs.discard(id).catch(()=>null);
    if (discarded?.id===id && discarded.discarded) { released++; sleeping++; }
  }
  post(connection,"resource_result",{profile:m.profile,nonce:m.nonce,managed,sleeping,released});
}
async function receive(connection, m) {
  if (port !== connection || m.profile !== await profileReady) return;
  if (m.type==="resources" && Array.isArray(m.protect)) {
    void inspectResources(connection,m).catch(()=>post(connection,"resource_result",{profile:m.profile,nonce:m.nonce}));
    return;
  }
  if (m.type === "bound" || m.type === "bind_error") {
    if (bindWaiter) {
      if (m.type === "bound" && m.url === bindWaiter.url) {
        await chrome.storage.session.set({ hint: { url: m.url, tab: bindWaiter.tab } });
        bindWaiter.reply({ binding: m.url, connected: true });
        // Drop the prototype's second copy of the turn only after an explicit successful bind.
        await chrome.storage.local.remove(["binding", "turn"]);
      } else bindWaiter.reply({ error: m.reason || "绑定失败" });
      bindWaiter = null;
    }
    return;
  }
  if (m.type === "quota_read") {
    void queryUsage(connection, m);
    return;
  }
  if (m.type === "catalog_read") { void discoverChats(connection, m); return; }
  if (m.type === "model_menu") {
    const done=value=>post(connection,"model_result",{profile:m.profile,url:m.url,nonce:m.nonce,...value});
    try {
      const {pendingDeletions=[]}=await chrome.storage.local.get("pendingDeletions");
      const tab=await locate(m.url);
      const url=fresh(m.url) ? m.landing : boundUrl(m.url);
      if (!tab || !url || target!==m.url || address(tab.url)!==url || pendingDeletions.includes(m.url) ||
          [...requests.values()].some(r=>r.tabId===tab.id || r.turn.url===m.url))
        return done({error:"目标页未就绪或仍在处理任务，请稍后再试。"});
      const version=await page(tab,url,{op:"page_version"});
      if (version?.pageVersion!==extensionVersion) return done({error:"请先在 Bridge 刷新 Gemini 页面，加载新版脚本。"});
      const result=await page(tab,url,{op:"model_menu",change:m.change});
      done(result?.pageVersion===extensionVersion && result.options ? {options:result.options} :
        {error:result?.error || "网页没有可读取的模型选项"});
    } catch { done({error:"Gemini 页面未响应，请刷新原页面后重试。"}); }
    return;
  }
  if (m.type === "delete_chat" && m.url && boundUrl(m.url)===m.url) {
    void deleteChat(connection,m).catch(()=>post(connection,"delete_result",{profile:m.profile,url:m.url,nonce:m.nonce,
      error:"原网页未返回删除结果，请核对。"}));
    return;
  }
  if (m.type === "read_history" && boundUrl(m.url) && (m.url === target || m.toolTurn)) {
    const tab = await locate(m.url,true).catch(() => null);
    const request = !m.before && !m.toolTurn && following(m.url);
    const result = await page(tab, m.url, {op:"read_history",before:m.before,edge:m.edge,follow:request?.turn}).catch(() => null);
    const ok = result?.pageVersion === extensionVersion && result.historyUrl === m.url && Array.isArray(result.history);
    if (ok) finishFromLiveRead(connection,request,result);
    post(connection, "history_result", {profile:m.profile, url:m.url, nonce:m.nonce,
      ...(ok ? {history:result.history,historyBefore:result.historyBefore,historyEdge:result.historyEdge,historyNotice:result.historyNotice} : {error:result?.error || "未能读取所选对话，请重新打开原网页后刷新。"})});
    return;
  }
  if (m.type === "check_final" && boundUrl(m.url) && m.turn?.anchor?.id && m.turn.request_id === m.request_id) {
    void (async () => {
      const tab = await locate(m.url,true);
      if (!tab || tab.discarded || tab.frozen || port !== connection) return;
      const r = await page(tab,m.url,{op:"inspect",turn:m.turn});
      if (r?.status !== "final" || !r.text?.trim() || new TextEncoder().encode(JSON.stringify(r)).length > 700000) return;
      report(connection,m,"checked_final",{nonce:m.nonce,anchor:r.anchor,text:r.text,endEvidence:r.endEvidence,endObservation:r.endObservation});
    })().catch(()=>{});
    return;
  }
  if (m.type === "check_draft") {
    void checkDraft(connection,m).catch(()=>post(connection,"draft_result",{profile:m.profile,nonce:m.nonce,
      request_id:m.request_id,error:"未能核对网页草稿，请重试。"}));
    return;
  }
  if (m.type === "check_first") {
    void checkFirst(connection, m).catch(() => post(connection,"first_result",{profile:m.profile,nonce:m.nonce,request_id:m.request_id,error:"读取原页失败，请重试。"}));
    return;
  }
  if (m.type === "attend") {
    const ok = await attend(m).catch(() => false);
    post(connection, "attend_result", {profile:m.profile, nonce:m.nonce, ok});
    return;
  }
  if (m.type === "deletion_seen" && boundUrl(m.url) === m.url && m.url) {
    const {pendingDeletions = []} = await chrome.storage.local.get("pendingDeletions");
    if (pendingDeletions.includes(m.url)) {
      const remaining = pendingDeletions.filter(url => url !== m.url);
      if (remaining.length) await chrome.storage.local.set({pendingDeletions:remaining});
      else await chrome.storage.local.remove("pendingDeletions");
    }
    return;
  }
  if (m.type === "ping") {
    const {pendingDeletions = []} = await chrome.storage.local.get("pendingDeletions");
    if (!nativeReady) for (const url of pendingDeletions) post(connection, "chat_deleted", {profile:m.profile, url});
    nativeReady = true;
    target = boundUrl(m.url) || (fresh(m.url) ? m.url : "");
    probeNonce = m.nonce;
    if (m.refreshPage && target && !pendingDeletions.includes(target)) {
      const selected = target;
      const current = () => port === connection && target === selected && probeNonce === m.nonce;
      void (async () => {
        const tab = await locate(selected,true);
        const url = address(tab?.url);
        const expected = fresh(selected) && (url === m.landing || (m.observeOnly && boundUrl(url) && url.startsWith(m.landing + "/"))) ? url : selected;
        await refreshPageScript(tab,expected,current,m.refreshPage === "auto");
        if (!current()) return;
        if (m.observeOnly && fresh(selected)) {
          const request = [...requests.values()].find(r => r.turn.url === selected);
          if (request) await request.read?.();
          if (current()) post(connection,"pong",{profile:m.profile,nonce:m.nonce,url:""});
        } else await checkReady(connection,m,tab);
      })().catch(e => {
        if (current()) post(connection,"pong",{profile:m.profile,nonce:m.nonce,url:"",attention:"page",reason:e.message});
      });
      return;
    }
    if (!target || pendingDeletions.includes(target) || (m.observeOnly && fresh(target))) {
      // The original turn observer must confirm the first question and its URL.
      if (m.activateDraft && m.observeOnly && fresh(target) && !pendingDeletions.includes(target)) {
        const pinned = await hintTab(target);
        const url = address(pinned?.url);
        if (pinned && !pinned.active && url && (url === m.landing || url.startsWith(m.landing + "/")))
          await activateChat(pinned,target).catch(() => {});
        const request = [...requests.values()].find(r => r.turn.url === target);
        if (request) void request.read?.().catch(() => {});
      }
      post(connection, "pong", {profile: m.profile, nonce: m.nonce, url: ""});
      return;
    }
    const tab = target && await selectTab(m,true).catch(() => null);
    void checkReady(connection, m, tab).catch(() => {});
    return;
  }
  if (m.type === "open_conversation" && boundUrl(m.url) === m.url) {
    const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
    const existing = tabs.find(t => boundUrl(t.url) === m.url);
    const tab = existing ? await chrome.tabs.update(existing.id, { active: true }) : await chrome.tabs.create({ url: m.url });
    await chrome.windows.update(tab.windowId, { focused: true });
    if (target === m.url) {
      await chrome.storage.session.set({ hint: { url: m.url, tab: tab.id } });
      post(connection, "page_updated", {profile: m.profile, url: target});
    }
    return;
  }
  if (!boundUrl(m.url) && !fresh(m.url)) return;
  const existing = requests.get(m.request_id);
  if (m.type === "release") { stopTracking(m.request_id); return; }
  if (m.type === "recover") {
    if (!existing) await observe(connection, track(m, true));
    else if (m.readNow) {
      if (m.anchor?.id && existing.turn.anchor?.id === m.anchor.id && m.previewDigest) {
        existing.turn.previewDigest = m.previewDigest;
        existing.turn.displayDigest = m.displayDigest;
      }
      await existing.read?.();
    }
  } else if (m.type === "prepare") {
    if (target !== m.url) return report(connection, m, "rejected", {reason: "选中的对话已变化"});
    if (existing) return;
    let tab;
    const reuse = !!m.draftTicket;
    try {
      if (reuse) {
        tab = await chrome.tabs.get(m.draftTab);
        if (!fresh(m.url) || !landingUrl(m.landing) || navigating(tab) || address(tab.url) !== m.landing)
          throw Error("草稿页已变化");
        await chrome.storage.session.set({[hintKey(m.url)]:tab.id});
      } else tab = await selectTab({...m, ensure:true});
    } catch { return report(connection,m,reuse ? "review" : "rejected",{attention:"page",reason:"Chrome 未能定位本轮独立标签页，草稿已保留。"}); }
    if (port !== connection) return;
    if (tab && [...requests.values()].some(r => r.tabId === tab.id || r.turn.url === m.url))
      return report(connection, m, "rejected", {reason:"所选标签页仍在处理原轮次"});
    const request = track(m);
    const work = request.turn;
    request.tabId = tab?.id;
    const expected = fresh(m.url) ? m.landing : m.url;
    const ready = reuse ? {ok:true} : await waitForEditor(tab, expected, fresh(m.url), () => port === connection);
    if (port !== connection) return;
    const r = ready?.ok ? await page(await chrome.tabs.get(tab.id), expected, {op: "prepare", turn: work}).catch(e => ({error:e.message})) :
      {error: ready?.error || "所选网页尚未就绪，草稿已保留", attention: ready?.attention};
    if (!r?.bookmark) {
      stopTracking(m.request_id);
      return report(connection, m, reuse || r?.ambiguous ? "review" : "rejected", {
        reason: r?.error || "无法取得发送前的消息位置", attention: r?.attention, ambiguous: !!r?.ambiguous,
        version:extensionVersion, mismatch:r?.mismatch,
      });
    }
    work.bookmark = r.bookmark;
    work.preparedTab = tab.id;
    report(connection, m, "click_intent", { challenge: m.challenge, bookmark: r.bookmark });
  } else if (m.type === "click_granted" && existing?.turn.url === m.url &&
      existing.turn.challenge === m.challenge && existing.turn.preparedTab != null && !existing.turn.recovering) {
    const turn = existing.turn;
    const preparedTab = turn.preparedTab;
    delete turn.preparedTab; // Consume the grant before the first await. Recovery never runs this branch.
    const tab = await locate(turn.url);
    if (port !== connection || tab?.id !== preparedTab)
      return report(connection, turn, "review", { reason: "点击前标签页已变化", ambiguous: true });
    const result = await page(tab, fresh(turn.url) ? turn.landing : turn.url, { op: "commit", turn }).catch(() => ({}));
    if (port !== connection) return;
    if (result?.error) return report(connection, turn, "review", { reason: result.error, ambiguous: true });
    if (result?.clicked) { turn.clicked = true; report(connection, turn, "clicked", { permit: m.permit }); }
    await observe(connection, existing);
  }
}
async function hello(connection) { post(connection, "hello", { version: 5, catalog:true, resources:true, modelMenu:true, deleteChat:true, checkFirst:true, checkDraft:true, checkFinal:true, checkSuccessor:true, checkReview:true, readHistory:true, refreshPage:true, profile: await profileReady }); }
function connect() {
  if (port) return;
  clearTimeout(retry);
  const connection = chrome.runtime.connectNative(host);
  port = connection;
  connection.onMessage.addListener(m => serial(() => receive(connection, m)).catch(() => {
    if (m.request_id) report(connection, m, "review", { reason: "网页或通道状态待核对" });
  }));
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== connection) return;
    port = null; nativeReady = false;
    bindWaiter?.reply({ error: "Bridge 通道已断开" }); bindWaiter = null;
    for (const id of requests.keys()) stopTracking(id);
    retry = setTimeout(connect, 3000);
  });
  void hello(connection);
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.op === "chat_title") {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null ||
        msg.pageVersion !== extensionVersion || !msg.url || boundUrl(msg.url) !== msg.url || typeof msg.title !== "string") return;
    serial(async () => {
      const tab = await chrome.tabs.get(sender.tab.id).catch(() => null);
      if (tab && port && nativeReady && address(tab.url) === msg.url && (await hintTab(msg.url))?.id === tab.id)
        post(port,"chat_title",{profile:await profileReady, url:msg.url, title:msg.title.slice(0,120)});
      reply({ok:true});
    }).catch(() => reply({ok:false}));
    return true;
  }
  if (msg?.op === "chat_deleted") {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null ||
        msg.pageVersion !== extensionVersion || !address(sender.url) || !msg.url || boundUrl(msg.url) !== msg.url ||
        accountPath(sender.url) !== accountPath(msg.url)) return;
    serial(async () => {
      const key = hintKey(msg.url);
      if ((await chrome.storage.session.get(key))[key] != null) {
        const {pendingDeletions = []} = await chrome.storage.local.get("pendingDeletions");
        if (!pendingDeletions.includes(msg.url)) await chrome.storage.local.set({pendingDeletions:[...pendingDeletions, msg.url]});
      }
      if (port && nativeReady) post(port, "chat_deleted", {profile:await profileReady, url:msg.url});
      reply({ok:true});
    }).catch(() => reply({ok:false}));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  if (msg.op === "refresh_page") {
    void (async () => {
      const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
      if (tab?.id !== msg.tabId || !msg.url || address(tab.url) !== msg.url) throw Error("当前标签页已变化，请重新打开扩展菜单。");
      await refreshPageScript(tab,msg.url,() => true);
      reply({connected:nativeReady,binding:target,pageStatus:extensionVersion});
    })().catch(e => reply({error:e.message}));
    return true;
  }
  serial(async () => {
    if (msg.op !== "bind") {
      const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
      let pageStatus = "请在 Bridge 打开的 Gemini 页查看页面版本";
      if (tab?.url?.startsWith("https://gemini.google.com/")) {
        const info = await messagePage(tab.id, {op:"page_version"}, 1500).catch(() => null);
        pageStatus = info?.pageVersion === extensionVersion ? extensionVersion : (info ? "旧版脚本，请刷新此页" : "页面未响应，请刷新此页");
      }
      reply({binding:target,connected:nativeReady,pageStatus,tabId:tab?.id,url:address(tab?.url)});
      return;
    }
    if (!nativeReady || !port) throw Error("请先打开支持恢复协议的 Bridge 桌面版");
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = boundUrl(tab?.url);
    if (!url) throw Error("请刷新并绑定一个已有消息的 Gemini 对话");
    const ready = await page(tab, url, { op: "ping" });
    if (!ready?.ok) throw Error(ready?.error || "请刷新并绑定一个已有消息的 Gemini 对话");
    bindWaiter?.reply({ error: "已重新选择对话" });
    bindWaiter = { url, tab: tab.id, reply };
    post(port, "bind", { profile: await profileReady, url });
  }).catch(e => reply({ error: e.message }));
  return true;
});
async function refreshTab(id, removed = false) {
  if (!port || !target) return;
  const key = hintKey(target);
  if ((await chrome.storage.session.get(key))[key] === id) {
    post(port, "page_updated", {profile: await profileReady, url: target, removed});
  }
}
chrome.tabs.onUpdated.addListener((id, change) => {
  const record=managedTabs.get(id);
  if (record && change.url && !fresh(record.key) && address(change.url)!==record.url) managedTabs.delete(id);
  if (change.url || change.status==="loading") touchManaged(id);
  if (change.url || change.status === "loading") invalidatePageReads(id);
  if (change.url || change.title || change.status === "complete") void refreshTab(id);
});
chrome.tabs.onActivated?.addListener(({tabId})=>touchManaged(tabId));
chrome.tabs.onRemoved.addListener(id => { managedTabs.delete(id); invalidatePageReads(id); void refreshTab(id, true); });
chrome.alarms.onAlarm.addListener(a => { if (a.name === "reconnect") connect(); });
chrome.alarms.create("reconnect", { periodInMinutes: 1 });
connect();
