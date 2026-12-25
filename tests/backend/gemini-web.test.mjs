import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GeminiChannel } from "../../src/desktop/gemini-channel.mjs";
import { openGeminiDB } from "../../src/desktop/gemini-db.mjs";
import { JobService } from "../../src/backend/job-service.mjs";
import { WebAuthStore } from "../../src/backend/web-auth.mjs";
import { configureHarness } from "../../src/backend/harness-profile.mjs";
import { resultHistory } from "../../src/backend/web-results.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWebMcpServer } from "../../src/backend/http-mcp.mjs";
import { prepareGeminiMessage, finishManualTurn, markManualCopy, reconcileGeminiTurn, openGeminiTurn, reviewableGeminiTurn, geminiHeaderNotice, geminiHeaderNotices, geminiReplyView } from "../../src/ui/gemini-turn.mjs";
import { filterGeminiChats, geminiSidebarChats, geminiFolderGroups, savedGeminiDrafts } from "../../src/ui/gemini-catalog.mjs";
import { geminiTimeline, appendGeminiTurns, ignoreDuplicateGeminiEnter, visibleGeminiDispatches } from "../../src/ui/gemini-turn.mjs";

const url = "https://gemini.google.com/app/testchat";
const profile = crypto.randomUUID();
const manifest = JSON.parse(await fs.readFile(new URL("../../chrome/gemini/manifest.json", import.meta.url), "utf8"));
const scripts = await Promise.all(["page", "worker"].map(name =>
  fs.readFile(new URL("../../chrome/gemini/" + name + ".js", import.meta.url), "utf8")));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const end = Date.now() + 4000;
  while (!check()) { if (Date.now() >= end) assert.fail("Timed out: " + check); await sleep(5); }
}
function pageFixture() {
  const ui = { items: [], clicks: 0, busy: false, draft: "", handlers: {}, url };
  const visible = { getClientRects: () => [{width:160, height:30}], closest: () => null, getAttribute: () => null };
  function makeEditor(props = {}) {
    return { ...visible, tagName: "DIV", isContentEditable: true, hasAttribute: () => false, draft: "",
      querySelector:()=>null,
      closest(selector) {
        if (selector.includes("input-area-v2")) return this.controls || document;
        if (this.excludedAs && selector.includes(this.excludedAs)) return this;
        return null;
      },
      contains(target) {
        for (let node = target; node; node = node.parentElement) if (node === this) return true;
        return false;
      },
      focus() { document.activeElement = this; },
      classList: {contains: () => false},
      getAttribute: () => null,
      get textContent() { return this === input ? ui.draft : this.draft; },
      querySelectorAll(selector) { return selector === '[contenteditable="false"]' && this.chip ? [this.chip] : []; },
      get childNodes() {
        const data = this === input ? ui.draft : this.draft;
        return data ? [{nodeType:3, data}] : (this.emptyNodes || []);
      },
      get innerText() { return this === input ? ui.draft : this.draft; },
      ...props };
  }
  const input = makeEditor();
  ui.editors = [input];
  const send = { ...visible, getAttribute: () => null, click() { ui.clicks++; ui.draft = ""; } };
  function node(kind, text) {
    const n = { kind, text, id: "id-" + ui.items.length, isConnected: true, closest: () => null,
      compareDocumentPosition: b => ui.items.indexOf(n) < ui.items.indexOf(b) ? 4 : 2,
      matches: s => s.startsWith('[data-generation-state="complete"]') && n.finished && !n.footerOnly,
      querySelectorAll(s) {
        if (s === "message-actions, .response-container-footer") return this.actionBar ? [this.actionBar] : [];
        if (["message-content .markdown, .markdown-main-panel","message-content",".model-response-text",".response-content"].includes(s))
          return kind === "model-response" ? [{...visible, innerText:n.text, closest:() => null, contains:() => false}] : [];
        if (s === ".query-text-line") return (this.lines || []).map(textContent => ({textContent}));
        if (s === ".presented-response-container .response-footer.complete") return this.completeFooter ? [this.completeFooter] : [];
        if (s.includes('thumb-up-button')) return this.feedback || (this.thumbElement && s.includes("message-actions thumb-up-button button")) ? [visible] : [];
        if (s.includes("tool-confirmation")) return this.tool ? [visible] : [];
        if (s.includes("interrupted")) return this.interrupted ? [visible] : [];
        return this.finished ? [{ ...visible, disabled: false }] : [];
      },
      querySelector: s => s.startsWith("message-content") || s.startsWith(".query-text") ? { innerText: n.text } : null,
    };
    ui.items.push(n); return n;
  }
  const selection = {
    removeAllRanges() { this.anchorNode = null; },
    addRange(r) { this.anchorNode = r.root; this.anchorOffset = r.root.childNodes.length; this.isCollapsed = r.atEnd; },
  };
  const document = { get title() { return ui.title || ""; }, get visibilityState() { return ui.hidden ? "hidden" : "visible"; },
    hasFocus:()=>!ui.hidden,
    contains: () => true, addEventListener(type, fn) { ui.handlers[type] = fn; },
    querySelector:() => ui.nav,
    createRange: () => ({selectNodeContents(node) { this.root = node; }, collapse(start) { this.atEnd = !start; }}),
    querySelectorAll(s) {
      if (s.startsWith("bard-mode-switcher button")) return ui.modelTriggers || [];
      if (s.includes("tool-confirmation") && ui.confirming) return [visible];
      if (s.startsWith('[role="menu"], [role="listbox"]')) return ui.modelPanel ? [ui.modelPanel] : [];
      if (s === "user-query" || s === "model-response") return ui.items.filter(i => i.kind === s);
      if (s.startsWith(":is(nav,")) return ui.sidebarLinks || [];
      if (s === '[role="alert"], [role="alertdialog"]') return ui.notices || [];
      if (s.includes('main [role="alert"]')) return ui.chatErrors || [];
      if (s.includes("contenteditable")) return ui.editors;
      if (s === 'input[type="file"]' && ui.hasAttachment) return [{files:[{}]}];
      if (s.includes("button.stop")) return ui.busy ? [visible] : [];
      if (s.includes("button.send-button")) return [send];
      return [];
    }, execCommand: (_, __, text) => {
      ui.fills = (ui.fills || 0) + 1;
      const el = document.activeElement;
      const result = selection.anchorNode === el ? el.textContent + text : text;
      selection.removeAllRanges();
      if (el === input) ui.draft = result;
      else el.draft = result;
      return true;
    } };
  let handler;
  function reload() {
    const window = {getSelection:() => selection}; window.top = window;
    vm.runInNewContext(scripts[0], { chrome: { runtime: { id: "self", getManifest: () => manifest, sendMessage:async m => ui.toWorker?.(m), onMessage: { addListener(fn) { handler = fn; } } } },
      window, get location() { return new URL(ui.url); }, document, getComputedStyle: () => ({ visibility: "visible" }),
      MutationObserver:ui.MutationObserver, Node: { DOCUMENT_POSITION_FOLLOWING: 4 }, URL, URLSearchParams, TextEncoder, crypto, setTimeout, clearTimeout,
      KeyboardEvent:class {constructor(name,props) {Object.assign(this,props);}} });
  }
  reload(); node("user-query", "earlier"); node("model-response", "previous").finished = true;
  return { ui, input, makeEditor, node, reload, call: m => new Promise(resolve => handler(structuredClone(m), { id: "self" }, resolve)) };
}
const event = () => ({ addListener(fn) { this.fire = fn; } });
test("page readiness identifies the exact blocker without typing or clicking", async () => {
  const page = pageFixture();
  const ping = fresh => page.call({op:"ping", url, fresh, nonce:"probe"});
  assert.equal((await ping(false)).ok, true);
  assert.match((await ping(true)).error, /已出现消息/);
  page.ui.items.length = 0;
  assert.match((await ping(false)).error, /历史提问/);
  page.ui.busy = true;
  assert.match((await ping(true)).error, /正在生成/);
  page.ui.busy = false;
  page.ui.hasAttachment = true;
  assert.match((await ping(true)).error, /附件/);
  page.ui.hasAttachment = false;
  page.ui.draft = "keep draft";
  assert.match((await ping(true)).error, /已有草稿/);
  assert.equal(page.ui.draft, "keep draft");
  page.ui.draft = "";
  page.ui.editors = [];
  assert.match((await ping(true)).error, /未识别到可编辑/);
  page.ui.editors = [page.input, page.makeEditor()];
  assert.match((await ping(true)).error, /多个可编辑/);
  page.ui.editors = [page.input];
  assert.equal((await ping(true)).nonce, "probe");
  assert.equal(page.ui.clicks, 0);
});
test("a blank rich editor can prepare and commit past its placeholder, while a literal draft or an embed is protected", async () => {
  const p = pageFixture();
  p.ui.items.length = 0;
  const hint = "问问 Gemini";
  p.input.classList.contains = name => name === "ql-blank";
  p.input.getAttribute = name => name === "data-placeholder" ? hint : null;
  const placeholder = {nodeType:1, textContent:hint, childElementCount:0,
    matches:s => s === '[contenteditable="false"][aria-hidden="true"]'};
  p.input.emptyNodes = [placeholder, {nodeType:3, data:"\u200B"}];
  Object.defineProperty(p.input, "innerText", {get: () => p.ui.draft || hint});
  const ping = () => p.call({op:"ping", url, fresh:true, nonce:"probe"});
  const turn = {url:"new:" + crypto.randomUUID(), request_id:"first", text:"work"};
  const prepare = () => p.call({op:"prepare", url, turn});
  for (const contents of [hint, "\u200B保留", " "]) {
    p.ui.draft = contents;
    assert.match((await ping()).error, /已有草稿/);
    assert.match((await prepare()).error, /已有草稿/);
    assert.equal(p.ui.draft, contents);
  }
  p.ui.draft = "";
  p.input.emptyNodes.push({nodeType:1, matches:s => s.includes("img")});
  assert.match((await ping()).error, /已有草稿/);
  p.input.emptyNodes.pop();
  assert.equal((await ping()).ok, true);
  const {bookmark} = await prepare();
  assert.ok(bookmark);
  assert.match((await ping()).error, /Bridge 上次填写/);
  assert.equal(p.ui.draft, turn.text);
  assert.equal(p.ui.clicks, 0);
  assert.equal((await p.call({op:"commit", url, turn:{...turn, bookmark}})).clicked, true);
  assert.equal(p.ui.clicks, 1);
  const next = {...turn, request_id:"next"};
  const second = await p.call({op:"prepare", url, turn:next});
  assert.ok(second.bookmark);
  p.ui.handlers.beforeinput({isTrusted:true, target:p.input});
  assert.match((await ping()).error, /已有草稿/);
  assert.ok((await p.call({op:"commit", url, turn:{...next, bookmark:second.bookmark}})).error);
  assert.equal(p.ui.clicks, 1);
});
test("clipboard helpers, hidden mirrors and nested editable nodes count as one composer through commit", async () => {
  const page = pageFixture();
  const clipboard = page.makeEditor({excludedAs:".ql-clipboard", draft:"clipboard contents"});
  const hidden = page.makeEditor({excludedAs:'[aria-hidden="true"]'});
  const zeroSize = page.makeEditor({getClientRects:() => [{width:0, height:0}]});
  const nested = page.makeEditor({parentElement:page.input});
  page.ui.editors = [clipboard, nested, hidden, zeroSize, page.input];
  assert.ok((await page.call({op:"ping", url})).ok);
  const turn = {url, request_id:"editor-test", text:"hello"};
  const {bookmark} = await page.call({op:"prepare", url, turn});
  assert.ok(bookmark);
  assert.equal(page.ui.draft, "hello");
  assert.equal(clipboard.draft, "clipboard contents");
  assert.equal((await page.call({op:"commit", url, turn:{...turn, bookmark}})).clicked, true);
  assert.equal(page.ui.clicks, 1);
});

test("separate composers require a trusted pick and keep the same editor and send button until commit", async () => {
  const page = pageFixture();
  const second = page.makeEditor();
  page.ui.editors.push(second);
  page.ui.draft = "keep the other draft";
  let secondClicks = 0;
  function controls(click) {
    const button = {getClientRects:() => [{width:20, height:20}], getAttribute:() => null, click};
    return {
      contains(target) { return page.ui.editors.some(el => el.controls === this && el.contains(target)); },
      querySelectorAll:() => [button],
    };
  }
  page.input.controls = controls(() => page.ui.clicks++);
  second.controls = controls(() => secondClicks++);
  const ping = () => page.call({op:"ping", url});
  const turn = {url, request_id:"picked", text:"to the second composer"};
  assert.match((await ping()).error, /单击/);
  page.ui.handlers.pointerdown({target:second, isTrusted:false, button:0});
  assert.match((await ping()).error, /单击/);
  assert.ok((await page.call({op:"prepare", url, turn})).error);
  assert.equal(second.draft, "");
  page.ui.handlers.pointerdown({target:second, isTrusted:true, button:0});
  assert.ok((await ping()).ok);
  const {bookmark} = await page.call({op:"prepare", url, turn});
  assert.ok(bookmark);
  assert.equal(second.draft, turn.text);
  assert.ok((await page.call({op:"commit", url, turn:{...turn, bookmark}})).clicked);
  assert.equal(secondClicks, 1);
  assert.equal(page.ui.draft, "keep the other draft");
  assert.equal(page.ui.clicks, 0);
  second.draft = "";
  const next = {...turn, request_id:"replaced"};
  const prepared = await page.call({op:"prepare", url, turn:next});
  assert.ok(prepared.bookmark);
  page.ui.editors = [page.input];
  assert.ok((await page.call({op:"commit", url, turn:{...next, bookmark:prepared.bookmark}})).error);
  assert.equal(page.ui.clicks, 0);
  assert.equal(secondClicks, 1);
});

test("a shared send area or a failed focus never causes a write to the wrong field", async () => {
  const page = pageFixture();
  page.ui.editors.push(page.makeEditor());
  const turn = {url, request_id:"ambiguous", text:"must not appear"};
  assert.match((await page.call({op:"ping", url})).error, /同一发送区/);
  page.ui.handlers.pointerdown({target:page.input, isTrusted:true, button:0});
  assert.ok((await page.call({op:"prepare", url, turn})).error);
  page.ui.editors = [page.input];
  page.input.focus = () => {};
  assert.match((await page.call({op:"prepare", url, turn})).error, /焦点/);
  assert.equal(page.ui.draft, "");
  assert.equal(page.ui.clicks, 0);
});
test("the page rejects a changed account selector between preparation and the click grant", async () => {
  const page = pageFixture();
  const turn = {url, request_id:"account-change", text:"keep in the original account"};
  const {bookmark} = await page.call({op:"prepare", url, turn});
  assert.ok(bookmark);
  page.ui.url = url + "?authuser=1";
  assert.match((await page.call({op:"commit", url, turn:{...turn, bookmark}})).error, /绑定对话已变化/);
  assert.equal(page.ui.clicks, 0);
  assert.equal(page.ui.draft, turn.text);
});
function storage(values) {
  return { get: async key => ({ [key]: structuredClone(values[key]) }), set: async patch => Object.assign(values, structuredClone(patch)),
    remove: async keys => { for (const key of [].concat(keys)) delete values[key]; } };
}
async function setup(t, { multi = false, bind = true, realStore } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-turn-"));
  const web = pageFixture(), local = { profile }, session = {}, frames = [];
  const h = { dir, web, local, frames, tabId: 17, afterClick: null, swallowGrant: false };
  const extra = new Map();
  const tabWindows = new Map(), foregroundTabs = new Map([[7,h.tabId]]);
  h.windowOf = id => tabWindows.get(id) ?? 7;
  h.isActive = id => foregroundTabs.get(h.windowOf(id)) === id;
  h.activateTab = id => foregroundTabs.set(h.windowOf(id),id);
  h.createPage = (dest, title = "") => {
    const p = pageFixture();
    p.ui.url = dest; p.ui.title = title;
    if (dest.endsWith("/app")) p.ui.items.length = 0;
    extra.set(100 + extra.size, p);
    return p;
  };
  h.pages = extra;
  let c, port, child;
  const polls = new Set();
  function disconnect() {
    port?.onDisconnect.fire();
    if (c.child === child) { c.child = null; c.peer = null; c.disconnected(); }
  }
  async function bridge() {
    c?.close();
    c = new GeminiChannel(realStore ? await realStore(dir) : { dir, settings: async () => ({ activeController: "gemini" }) }, { exe: path.join(dir, "absent") });
    await c.ready;
    assert.equal(c.error, undefined);
    h.channel = c;
  }
  function extension() {
    const popup = event(), changed = event();
    const byId = id => id === h.tabId ? web : extra.get(id);
    const tab = (id = h.tabId) => {
      const {url, tabStatus, pendingUrl} = byId(id).ui;
      return {id, url, status:tabStatus || "complete", pendingUrl, windowId:h.windowOf(id), active:h.isActive(id),
        discarded:!!byId(id).ui.discarded,pinned:!!byId(id).ui.pinned};
    };
    const chrome = { storage: { local: storage(local), session: storage(session) }, scripting:{
      async executeScript({target,func,args,files}) {
        if (files) {
          if (files.join(",")==="deletions.js") { h.deletionAttached=target.tabId; return []; }
          assert.equal(files.join(","),"page.js,deletions.js");
          h.reattached = target.tabId;
          h.noPage = false;
          byId(target.tabId).reload();
          return [];
        }
        const {ui} = byId(target.tabId);
        const editor = {textContent:ui.draft,querySelector:() => null,contains:() => false,getClientRects:() => [{width:200,height:40}]};
        const document = {hasFocus:() => false,querySelector:() => ui.busy || ui.hasAttachment,
          querySelectorAll:s => s.startsWith("textarea") ? [editor] : []};
        return [{result:vm.runInNewContext("(" + func.toString() + ")(expected)",{location:new URL(ui.url),expected:args[0],document})}];
      }
    }, windows: {
      update: async (_id,opts) => { if (opts.focused) h.focusedWindow = true; },
      create: async opts => {
        assert.equal(opts.focused,false);
        const id = 7 + foregroundTabs.size;
        tabWindows.set(opts.tabId,id); h.activateTab(opts.tabId);
        return {id};
      } },
      tabs: { onUpdated: changed, onRemoved: event(), get: async id => {
        if (!byId(id)) throw Error("closed"); return tab(id);
      }, query: async () => [tab(), ...Array.from(extra.keys(), id => tab(id))],
      update: async (id,opts) => {
        if (opts.active) {
          h.activateTab(id); h.focus = id;
          if (byId(id).ui.discarded) { byId(id).ui.discarded=false; byId(id).reload(); }
        }
        return tab(id);
      },
      discard: async id=>{
        assert.ok(!tab(id).active);
        (h.discards ||= []).push(id);
        byId(id).ui.discarded=true;
        return tab(id);
      },
      create: async opts => {
        if (multi) {
          h.createPage(opts.url); h.created = [...extra.keys()].at(-1); h.background = opts.active === false;
          if (!h.background) h.activateTab(h.created);
          return tab(h.created);
        }
        web.ui.url = opts.url; return tab();
      },
      remove: async id => { assert.ok(extra.has(id)); extra.delete(id); h.closedTab = id; },
      reload: async id => {
        (h.reloads ||= []).push(id);
        if (h.failReload) throw Error("Chrome reload failed");
        h.legacyPage = h.noPage = false;
        byId(id).reload();
        changed.fire(id,{status:"complete"});
      },
      async sendMessage(id, msg) {
        if (msg.op==="can_discard") h.onIdleCheck?.(id);
        if (msg.op === "delete_chat" && h.deleteChat) return h.deleteChat(id,msg);
        if (msg.op === "page_version") await h.beforeVersion?.(id);
        if (h.noPage) throw Error("Receiving end does not exist");
        if (h.needsActiveTab && ["prepare","commit","inspect"].includes(msg.op) && !tab(id).active) throw Error("Tab is frozen");
        if (msg.op === "inspect" && h.failInspect) throw Error("Page message port disconnected");
        if (msg.op === "usage_step") return h.usageStep(id, msg);
        if (h.legacyPage && msg.op === "page_version") return {error:"无效操作"};
        if (h.legacyPage && msg.op === "ping") return {ok:true, nonce:msg.nonce};
        const r = await byId(id).call(msg);
        if (msg.op === "commit" && h.afterClick) h.afterClick();
        if (msg.op === "inspect") h.afterInspect?.(id,r);
        return r;
      } },
      alarms: { onAlarm: event(), create() {} }, runtime: { id:"self", onMessage: popup, getManifest: () => manifest, getURL: () => "extension/popup",
        connectNative() {
          const connection = { onMessage: event(), onDisconnect: event(), postMessage(m) {
            void c.enqueue(() => c.receive(transport, structuredClone(m)));
          } };
          const transport = { kill() {}, stdin: { write(bytes) {
            const m = JSON.parse(bytes.subarray(4)); frames.push(m);
            if (m.type === "click_granted") {
              h.recordAtGrant = c.db.get(m.request_id);
              h.beforeGrant?.();
            }
            if (!(m.type === "click_granted" && h.swallowGrant)) queueMicrotask(() => connection.onMessage.fire(m));
          } } };
          port = connection; child = transport; c.child = transport;
          return port;
        } } };
    vm.runInNewContext(scripts[1], { chrome, URL, Date, crypto, TextEncoder, setInterval(fn) { polls.add(fn); return fn; },
      clearInterval(fn) { polls.delete(fn); }, setTimeout(fn, ms) { if (ms !== 3000) return setTimeout(fn, ms); }, clearTimeout });
    h.sidebarDeletion = (removed, sender = {}) => popup.fire(
      {op:"chat_deleted", url:removed, pageVersion:manifest.version},
      {id:chrome.runtime.id, frameId:0, tab:tab(), url:web.ui.url, ...sender}, () => {});
    web.ui.toWorker = msg => popup.fire(msg, {id:chrome.runtime.id, frameId:0, tab:tab(), url:web.ui.url}, () => {});
    h.bind = () => new Promise(resolve => popup.fire({ op: "bind" }, { url: "extension/popup" }, resolve));
    h.popupStatus = () => new Promise(resolve => popup.fire({op:"status"}, {url:"extension/popup"}, resolve));
    h.popupRefresh = page => new Promise(resolve => popup.fire({op:"refresh_page",url:page.url,tabId:page.tabId}, {url:"extension/popup"}, resolve));
    h.refresh = (id = h.tabId, change = {status:"complete"}) => changed.fire(id, change);
  }
  await bridge(); extension();
  await until(() => c.peer && frames.some(m => m.type === "ping")); await sleep(10);
  if (bind) { assert.equal((await h.bind()).binding, url); await until(() => c.online); }
  h.disconnect = disconnect;
  h.loseTabHints = () => { for (const k of Object.keys(session)) delete session[k]; };
  h.reconnect = async (restartBridge = false, expectSelection = true) => {
    if (restartBridge) await bridge();
    extension(); await until(() => c.peer && (!expectSelection || c.online));
  };
  h.tick = async () => { await Promise.all([...polls].map(poll => poll())); await sleep(15); };
  h.send = async (text = "same") => {
    const request_id = "turn-" + crypto.randomUUID();
    await c.command("send", { selection: c.saved?.url, request_id, text }); return request_id;
  };
  h.turn = () => c.last();
  t.after(async () => { c.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  return h;
}

test("web model and thinking choices are local, scoped, verified, and never click a locked row or send",async t=>{
  const h=await setup(t);
  const ui=h.web.ui;
  const node={getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,querySelector:()=>null};
  let model="Auto", effort="低";
  const clicks=[];
  const rows=["Auto","Neon","Carbon","低","高","升级","允许一次"].map(name=>({...node,innerText:name,
    getAttribute:key=>key==="aria-checked" && [model,effort].includes(name) ? "true" : null,
    querySelector:s=>name==="Carbon" && s.includes("lock") ? {} : null,
    click(){clicks.push(name); if(name==="Neon")model=name; if(name==="高")effort=name;ui.modelPanel=null;}}));
  const panel={...node,contains:el=>rows.includes(el),querySelectorAll:()=>rows,dispatchEvent:e=>{if(e.key==="Escape")ui.modelPanel=null;}};
  ui.modelTriggers=[{...node,innerText:"Gemini",click(){ui.modelPanel=panel;}}];
  const read=(change,where=url)=>h.channel.command("model_menu",{profile,url:where,change});
  const choices=await read();
  assert.deepEqual(choices.models,["Auto","Neon"]);
  assert.deepEqual(choices.efforts,["低","高"]);
  assert.equal(choices.model,"Auto");
  await assert.rejects(read({key:"models",name:"Carbon"}),/选项已变化/);
  assert.equal((await read({key:"models",name:"Neon"})).model,"Neon");
  assert.equal((await read({key:"efforts",name:"高"})).effort,"高");
  assert.deepEqual(clicks,["Neon","高"]);
  await assert.rejects(read(null,url+"-other"),/就绪/);
  ui.draft="do not replace";
  await assert.rejects(read(),/草稿/);
  assert.equal(ui.draft,"do not replace");
  assert.equal(ui.clicks,0);
});

test("web model picker reads Helium and new model rows from the live menu, then verifies the selection", async t => {
  const h = await setup(t);
  const ui = h.web.ui, clicks = [];
  const node = {getClientRects:()=>[1], closest:()=>null, getAttribute:()=>null, querySelector:()=>null};
  let current = "自动";
  function row(title, attrs = {}, description = "") {
    return {...node, innerText:[title,description].filter(Boolean).join("\n"),
      getAttribute:key=>attrs[key] ?? null,
      click() { clicks.push(title); current = title; ui.modelPanel = null; }};
  }
  const rows = [
    row("自动"), row("Helium", {}, "处理日常任务"), row("Neon"), row("低"), row("高"),
    row("Gemini 4.5 Example", {role:"menuitemradio"}, "High"),
    row("Orbit", {"data-test-id":"bard-mode-option-orbit"}, "用于测试的新模型"),
    row("Carbon", {"aria-disabled":"true"}), row("了解详情"), row("允许一次", {role:"option"}),
    row("Upgrade", {"data-test-id":"model-option-upgrade"}, "Gemini 4 Helium"),
    row("Help", {}, "Neon"), row("Unlock", {role:"menuitemradio"}),
  ];
  const panel = {...node, contains:el=>rows.includes(el), querySelectorAll:()=>rows,
    dispatchEvent:e=>{ if (e.key==="Escape") ui.modelPanel=null; }};
  ui.modelTriggers = [{...node, get innerText() { return current+" · 低"; }, click(){ui.modelPanel=panel;}}];
  const read = name=>h.channel.command("model_menu", {profile,url,change:name && {key:"models",name}});
  const first = await read();
  assert.deepEqual(first.models, ["自动","Helium","Neon","Gemini 4.5 Example","Orbit"]);
  assert.deepEqual(first.efforts, ["低","高"]);
  assert.equal(first.model, "自动");
  assert.equal((await read("Helium")).model, "Helium");
  rows[1] = row("Gemini 4 Helium");
  await assert.rejects(read("Helium"), /选项已变化/);
  assert.equal((await read("Gemini 4 Helium")).model, "Gemini 4 Helium");
  assert.equal((await read("Orbit")).model, "Orbit");
  for (const name of ["Carbon","允许一次","Upgrade","Help"]) await assert.rejects(read(name), /选项已变化/);
  rows.push(row("Neon", {"aria-checked":"true"}));
  const duplicate=await read();
  assert.equal(duplicate.model,"");
  assert.ok(!duplicate.models.includes("Neon"));
  await assert.rejects(read("Neon"), /选项已变化/);
  rows.pop();
  rows[1] = row("", {"aria-label":"Gemini Helium", "aria-selected":"true"});
  assert.equal((await read()).model,"Gemini Helium");
  ui.confirming=true;
  await assert.rejects(read("Orbit"), /处理原网页/);
  ui.confirming=false;
  rows[1] = row("Helium");
  rows[1].click = ()=>{ui.modelPanel=null;};
  await assert.rejects(read("Helium"), /未明确显示/);
  assert.deepEqual(clicks, ["Helium","Gemini 4 Helium","Orbit"]);
  assert.equal(ui.modelPanel, null);
  assert.equal(ui.clicks, 0);
});

test("an idle selected chat with an old script automatically reconnects without a send", async t => {
  const h = await setup(t);
  h.legacyPage = true;
  assert.match((await h.popupStatus()).pageStatus, /旧版/);
  assert.match((await h.bind()).error, /刷新 Gemini 页面/);
  await h.channel.command("select", {url});
  await until(() => h.reloads?.length && h.channel.online?.url === url);
  assert.equal(h.channel.state().error, "");
  assert.equal((await h.popupStatus()).pageStatus, manifest.version);
  assert.deepEqual(h.reloads,[h.tabId]);
  assert.equal(h.frames.filter(m => m.type === "click_granted").length, 0);
  assert.equal(h.web.ui.clicks, 0);
});

test("unanswered content script pings trigger one automatic refresh per outage and manual recovery remains available", async t => {
  const h = await setup(t);
  h.noPage = true; h.failReload = true; h.refresh();
  await until(() => h.channel.state().error?.includes("reload failed"));
  assert.deepEqual(h.reloads,[h.tabId]);
  h.refresh(); await until(() => h.channel.state().error?.includes("脚本未响应"));
  assert.deepEqual(h.reloads,[h.tabId]);
  h.failReload = false;
  await h.channel.command("refresh_page",h.channel.saved);
  await until(() => h.channel.online?.url === url);
  h.noPage = true; h.refresh();
  await until(() => h.reloads.length === 3 && h.channel.online?.url === url);
  assert.equal(h.web.ui.clicks,0);
});

test("automatic page refresh protects an unsent web draft and a tracked Gemini generation", async t => {
  const h = await setup(t);
  h.web.ui.draft = "unfinished"; h.legacyPage = true; h.refresh();
  await until(() => h.channel.state().error?.includes("无法确认原页空闲"));
  assert.equal(h.reloads,undefined); assert.equal(h.web.ui.draft,"unfinished");
  h.legacyPage = false; h.web.ui.draft = ""; h.refresh(); await until(() => h.channel.online);
  const id = await h.send("keep running"); await until(() => h.channel.db.get(id).clickedAt);
  h.web.node("user-query","keep running"); h.web.node("model-response","partial"); h.web.ui.busy = true;
  await h.tick(); assert.equal(h.channel.db.get(id).status,"generating");
  h.legacyPage = true; h.refresh(); await until(() => h.channel.state().error?.includes("旧脚本"));
  assert.equal(h.reloads,undefined); assert.equal(h.web.ui.clicks,1);
});

test("extra Enter in a Gemini composer is quiet while a normal send, Shift+Enter and IME pass through", () => {
  function key(value, ready, fields={}) {
    let prevented = false, stopped = false;
    ignoreDuplicateGeminiEnter({key:"Enter",target:{value,matches:s=>s === "textarea[data-gemini-draft]"},
      preventDefault:()=>{prevented=true;},stopPropagation:()=>{stopped=true;},...fields},()=>ready);
    assert.equal(stopped,prevented);
    return stopped;
  }
  assert.equal(key("hello",true),false);
  assert.equal(key("hello",false),true);
  assert.equal(key(" ",true),true);
  assert.equal(key("hello",true,{repeat:true}),true);
  for (const fields of [{shiftKey:true},{isComposing:true},{keyCode:229},{target:{matches:()=>false}}]) assert.equal(key("",false,fields),false);
});

test("one background refresh repairs a missing script, coalesces clicks and preserves healthy tabs and Bridge turns", async t => {
  const h = await setup(t,{multi:true});
  const key = {...h.channel.saved};
  const other = h.createPage(url + "-other");
  const otherTab = [...h.pages.keys()].at(-1);
  h.activateTab(otherTab);
  h.noPage = true;
  const results = await Promise.all([h.channel.command("refresh_page",key),h.channel.command("refresh_page",key)]);
  assert.ok(results.every(s => s.refreshingPage));
  await until(() => h.channel.online?.url === key.url && !h.channel.state().refreshingPage);
  assert.deepEqual(h.reloads,[h.tabId]);
  assert.equal(h.frames.filter(f => f.type === "ping" && f.refreshPage).length,1);
  assert.ok(h.isActive(otherTab)); assert.ok(!h.focusedWindow);
  h.web.ui.draft = "keep this draft";
  await h.channel.command("refresh_page",key);
  await until(() => !h.channel.state().refreshingPage);
  assert.deepEqual(h.reloads,[h.tabId]);
  assert.equal(h.web.ui.draft,"keep this draft");
  assert.match(h.channel.state().error,/草稿/);
  await assert.rejects(h.channel.command("refresh_page",{...key,url:other.ui.url}),/原对话/);
  assert.equal(h.web.ui.clicks + other.ui.clicks,0);
  assert.equal(h.frames.some(f => f.type === "prepare" || f.type === "click_granted"),false);
});

test("the extension popup refreshes its displayed Gemini tab and refuses a changed conversation", async t => {
  const h = await setup(t);
  h.noPage = true;
  const status = await h.popupStatus();
  assert.match(status.pageStatus,/未响应/);
  h.web.ui.url = url + "-other";
  assert.match((await h.popupRefresh(status)).error,/已变化/);
  assert.deepEqual(h.reloads,undefined);
  h.web.ui.url = url;
  const result = await h.popupRefresh(status);
  assert.equal(result.pageStatus,manifest.version);
  assert.deepEqual(h.reloads,[h.tabId]);
  assert.equal(h.web.ui.clicks,0);
});

test("refreshing a clicked new conversation uses its original tab and never grants another click", async t => {
  const h = await setup(t,{multi:true,bind:false});
  const {binding} = await h.channel.command("select",{url:"new"});
  await until(() => h.channel.online?.url === binding.url);
  const page = h.pages.get(h.created), id = await h.send("one original click");
  await until(() => h.channel.db.get(id).clickedAt);
  const tabId = h.created;
  h.noPage = true;
  await h.channel.command("refresh_page",binding);
  await until(() => !h.channel.state().refreshingPage);
  assert.deepEqual(h.reloads,[tabId]);
  assert.equal(h.channel.state().bound,false);
  assert.equal(h.channel.saved.url,binding.url);
  assert.equal(h.channel.db.get(id).confirmedAt,undefined);
  h.pages.delete(tabId);
  await h.channel.command("refresh_page",binding);
  await until(() => !h.channel.state().refreshingPage);
  assert.match(h.channel.state().error,/找不到对应/);
  assert.equal(h.pages.size,0);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f=>f.request_id),[id]);
  assert.equal(page.ui.clicks,1);
});

test("a refresh revalidates the tab after a failed probe and reports a Chrome reload failure", async t => {
  const h = await setup(t);
  h.noPage = true;
  h.beforeVersion = () => { h.web.ui.url = url + "-moved"; };
  await h.channel.command("refresh_page",h.channel.saved);
  await until(() => !h.channel.state().refreshingPage);
  assert.match(h.channel.state().error,/已变化/);
  assert.equal(h.reloads,undefined);
  h.beforeVersion = null; h.web.ui.url = url; h.failReload = true;
  await h.channel.command("refresh_page",h.channel.saved);
  await until(() => !h.channel.state().refreshingPage);
  assert.match(h.channel.state().error,/reload failed/);
  assert.equal(h.channel.state().bound,false);
  assert.equal(h.web.ui.clicks,0);
});

test("a temporarily incomplete multi-line app mention is verified without refilling or clicking early",async () => {
  const page = pageFixture();
  const text = "@ACBridge Web 续接\n\n只读查证\n\nACBridge " + JSON.stringify({resume_session_id:"thread-1"});
  const turn = {url,request_id:"turn-fixture",text};
  let reads = 0;
  Object.defineProperty(page.input,"innerText",{get(){
    if (!page.ui.draft) return "";
    if (++reads < 4) return "@ACBridge Web";
    return page.ui.draft.replace("Web ","Web\u200B ")+"\u200B";
  }});
  const {bookmark} = await page.call({op:"prepare",url,turn});
  assert.ok(bookmark);
  assert.equal(page.ui.fills,1);
  assert.equal(page.ui.clicks,0);
  assert.equal((await page.call({op:"commit",url,turn:{...turn,bookmark}})).clicked,true);
  assert.equal(page.ui.clicks,1);
});

function richDispatchEditor(page, {label = "ACBridge Web", display = label, flatten = false} = {}) {
  const chip = {nodeType:1, tagName:"SPAN", parentElement:page.input, textContent:label, contains:node=>node===chip};
  const text = data => ({nodeType:3,data});
  const body = () => page.ui.draft.slice("@ACBridge Web ".length);
  Object.defineProperties(page.input,{
    chip:{get:()=>page.ui.draft && chip},
    childNodes:{get:()=>!page.ui.draft ? [] : body().split("\n").map((line,i)=>({
      nodeType:1,tagName:"P",matches:()=>false,
      childNodes:i ? [text(line)] : [text("\uFEFF"),chip,text("\u200B "+line)]
    }))},
    innerText:{get:()=>!page.ui.draft ? "" : display + "\u200B " + (flatten ? body().replaceAll("\n","") : body())}
  });
  return chip;
}

test("Codex resume verifies a split Gemini app chip and multiline draft, then follows the exact label-less bubble", async t=>{
  const h = await setup(t,{multi:true,bind:false});
  const {binding} = await h.channel.command("select",{url:"new"});
  await until(()=>h.channel.online);
  const tab = h.pages.get(h.created);
  richDispatchEditor(tab,{flatten:true});
  const msg = await prepareGeminiMessage({getItem(){},setItem(){}},"bridge-smoke","续接原对话。\n\n只读检查\n查看 SMOKE.md\n报告第一行。\n\n不要修改文件。",binding,
    {mode:"resume",resume_session_id:crypto.randomUUID()},async()=>{});
  await h.channel.command("send",{...msg,selection:binding.url});
  await until(()=>h.turn().clickedAt);
  assert.equal(tab.ui.fills,1);
  assert.equal(tab.ui.clicks,1);
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,1);
  assert.equal(h.turn().confirmedAt,undefined);
  tab.ui.url=binding.landing+"/verified";
  const body=msg.text.slice("@ACBridge Web ".length);
  tab.node("user-query",body);
  tab.node("model-response","resume reply").finished=true;
  await h.tick(); await until(()=>h.turn().status==="completed");
  assert.equal(h.turn().request_id,msg.request_id);
  assert.equal(h.turn().reply,"resume reply");
  assert.equal(h.turn().dispatchKey,msg.dispatchKey);
});

test("a retained app label cannot mask a different task, project, request, dispatch key or resume ID",async()=>{
  const page=pageFixture();
  page.ui.items.length=0;
  const landing="https://gemini.google.com/app";
  page.ui.url=landing;
  const choice={mode:"resume",resume_session_id:crypto.randomUUID()};
  const binding={profile,url:"new:"+crypto.randomUUID()};
  const msg=await prepareGeminiMessage({getItem(){},setItem(){}},"bridge-smoke","sensitive-task\n\n只读检查",binding,choice,async()=>{});
  const turn={url:binding.url,text:msg.text,request_id:msg.request_id};
  const check=()=>page.call({op:"check_draft",url:landing,turn});
  const chip=richDispatchEditor(page,{display:""});
  page.ui.draft=msg.text;
  assert.ok((await check()).ticket);
  for(const part of ["sensitive-task","bridge-smoke",msg.request_id,msg.dispatchKey,choice.resume_session_id]){
    page.ui.draft=msg.text.replace(part,"different");
    const result=await check();
    assert.equal(result.ticket,undefined);
    assert.match(result.error,part==="sensitive-task" ? /任务正文/ : /派单参数/);
    for(const raw of ["sensitive-task","bridge-smoke",msg.request_id,msg.dispatchKey,choice.resume_session_id]) assert.ok(!result.error.includes(raw));
  }
  page.ui.draft=msg.text;
  chip.textContent="Another app";
  assert.match((await check()).error,/无法确认应用标签/);
  chip.textContent="ACBridge Web";
  page.input.querySelectorAll=()=>[chip,{contains:()=>false,textContent:"ACBridge Web"}];
  assert.match((await check()).error,/多个不可编辑标签/);
  assert.equal(page.ui.clicks,0);
  assert.equal(page.ui.fills,undefined);
  const plain=pageFixture();
  plain.ui.items.length=0; plain.ui.url=landing;
  plain.ui.draft=msg.text.slice("@ACBridge Web ".length);
  assert.equal((await plain.call({op:"check_draft",url:landing,turn})).ticket,undefined);
  const bubble=plain.node("user-query",plain.ui.draft.replace(choice.resume_session_id,"other"));
  const proof=()=>plain.call({op:"check_first",url:landing,text:msg.text});
  assert.equal((await proof()).proof,null);
  bubble.text=plain.ui.draft;
  assert.ok((await proof()).proof);
  bubble.text="sensitive-task";
  assert.equal((await plain.call({op:"check_first",url:landing,text:"@ACBridge Web sensitive-task"})).proof,null);
});

async function stoppedProjectDraft(t) {
  const h = await setup(t,{multi:true,bind:false});
  const {binding} = await h.channel.command("select",{url:"new"});
  await until(()=>h.channel.online);
  const tab = h.pages.get(h.created);
  let partial = true;
  Object.defineProperty(tab.input,"innerText",{get:()=>tab.ui.draft && partial ? tab.ui.draft+" unexpected" : tab.ui.draft});
  const msg = await prepareGeminiMessage({getItem(){},setItem(){}},"bridge-smoke","续接\n只读回答",binding,
    {mode:"resume",resume_session_id:"thread-selected"},async()=>{});
  await h.channel.command("send",{...msg,selection:binding.url});
  await until(()=>h.channel.state().draftCheck?.error);
  assert.equal(h.turn().status,"review");
  assert.equal(h.turn().clickIntentAt,undefined);
  assert.equal(tab.ui.clicks,0);
  assert.deepEqual(visibleGeminiDispatches(h.channel.state().turns),[]);
  partial = false;
  return {h,tab,msg,binding};
}

test("a retained unsent dispatch survives extension and Bridge restart and requires one explicit continuation of its exact draft", async t=>{
  const {h,tab,msg,binding}=await stoppedProjectDraft(t);
  h.disconnect(); h.loseTabHints(); h.noPage=true;
  await h.reconnect(true,false);
  await until(()=>h.channel.state().draftCheck?.token);
  assert.equal(h.reattached,h.created);
  assert.equal(h.reloads,undefined);
  assert.equal(tab.ui.clicks,0);
  assert.equal(reviewableGeminiTurn(h.channel.state()).request_id,msg.request_id);
  const args={request_id:msg.request_id,token:h.channel.state().draftCheck.token};
  await assert.rejects(h.channel.command("continue_draft",{...args,token:"stale"}),/尚未核实/);
  await h.channel.command("continue_draft",args);
  await assert.rejects(h.channel.command("continue_draft",args),/已变化/);
  await until(()=>h.turn().clickedAt);
  assert.equal(tab.ui.clicks,1);
  assert.equal(tab.ui.fills,1);
  assert.equal(h.turn().dispatchKey,msg.dispatchKey);
  assert.equal(h.turn().request_id,msg.request_id);
  assert.deepEqual(visibleGeminiDispatches(h.channel.state().turns),[]);
  tab.ui.url=binding.landing+"/third";
  tab.node("user-query",msg.text);
  tab.node("model-response","third reply").finished=true;
  await h.tick(); await until(()=>h.turn().status==="completed");
  assert.equal(h.turn().reply,"third reply");
  assert.equal(visibleGeminiDispatches(h.channel.state().turns).length,1);
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,1);
  assert.equal(h.channel.state().draftCheck,null);
});

test("changed drafts, duplicate candidates and manual edits cannot consume a previous draft check",async t=>{
  const {h,tab,msg,binding}=await stoppedProjectDraft(t);
  const retry=async()=>{
    await h.channel.command("check_draft",{request_id:msg.request_id});
    await until(()=>!h.channel.state().draftCheck.loading);
    return h.channel.state().draftCheck;
  };
  h.loseTabHints();
  const duplicate=h.createPage(binding.landing);
  duplicate.ui.draft=tab.ui.draft;
  assert.match((await retry()).error,/多个页面/);
  duplicate.ui.draft=tab.ui.draft.replace("thread-selected","other-thread");
  assert.match((await retry()).error,/多个页面/);
  duplicate.ui.draft=tab.ui.draft.replace(msg.request_id,"turn-"+crypto.randomUUID());
  tab.ui.draft=msg.text.replace("thread-selected","different-thread");
  const mismatch=await retry();
  assert.match(mismatch.error,/派单参数/);
  assert.equal(mismatch.token,undefined);
  tab.ui.draft=msg.text;
  duplicate.ui.draft="";
  const verified=await retry();
  assert.ok(verified.token);
  tab.ui.handlers.beforeinput({isTrusted:true,target:tab.input});
  await h.channel.command("continue_draft",verified);
  await until(()=>h.turn().status==="review");
  tab.ui.draft+="edited";
  await until(()=>!h.channel.state().draftCheck?.loading);
  assert.match((await retry()).error,/不一致/);
  assert.equal(tab.ui.fills,1);
  assert.equal(tab.ui.clicks,0);
  assert.equal(duplicate.ui.clicks,0);
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,0);
});

test("returning to the original parked project draft after switching and restarting checks that draft without opening a replacement",async t=>{
  const {h,tab,msg,binding}=await stoppedProjectDraft(t);
  const originalTab=h.created;
  await h.channel.command("select",{url:"new"});
  await until(()=>h.channel.online);
  assert.equal(h.channel.state().draftCheck,null);
  assert.equal(h.channel.db.get(msg.request_id).status,"closed");
  const legacy=h.channel.db.get(msg.request_id);
  delete legacy.parkedBeforeClick;
  h.channel.db.save(legacy);
  await h.channel.command("select",{url:binding.url});
  await until(()=>h.channel.state().draftCheck?.token);
  h.disconnect(); h.loseTabHints();
  await h.reconnect(true,false);
  await until(()=>h.channel.state().draftCheck?.token);
  assert.equal(h.pages.size,2);
  assert.equal(h.channel.state().draftCheck.request_id,msg.request_id);
  assert.equal(geminiHeaderNotice(h.channel.state()).turn.request_id,msg.request_id);
  assert.equal(reviewableGeminiTurn(h.channel.state()).request_id,msg.request_id);
  assert.equal(tab.ui.clicks,0);
  await h.channel.command("continue_draft",h.channel.state().draftCheck);
  await until(()=>h.channel.db.get(msg.request_id).clickedAt);
  assert.equal(h.pages.get(originalTab).ui.clicks,1);
  assert.equal(h.pages.get(h.created).ui.clicks,0);
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,1);
});

test("manually ending an unsent project draft cannot restore permission after restart",async t=>{
  const {h,tab,msg}=await stoppedProjectDraft(t);
  await h.channel.command("release",{request_id:msg.request_id});
  h.disconnect(); await h.reconnect(true,false);
  assert.equal(h.channel.state().draftCheck,null);
  await assert.rejects(h.channel.command("continue_draft",{request_id:msg.request_id}),/变化/);
  assert.equal(tab.ui.clicks,0);
});

test("a missing tab and a changed draft identify one unsent review; closing moves it into history", async t => {
  const h = await setup(t, {multi:true, bind:false});
  await h.channel.command("select", {url:"new"});
  await until(() => h.channel.online);
  const tab = h.pages.get(h.created);
  Object.defineProperty(tab.input, "innerText", {get:() => tab.ui.draft && tab.ui.draft + " changed"});
  const id = await h.send("test");
  await until(() => h.turn().status === "review");
  assert.match(h.turn().detail, /输入框内容与本轮原文不一致（任务正文，网页 12 字，原文 4 字）\nBridge 尚未授权点击发送/);
  assert.equal(h.turn().clickIntentAt, undefined);
  assert.equal(tab.ui.clicks, 0);
  h.pages.delete(h.created);
  h.refresh(h.created);
  await until(() => h.channel.state().error?.includes("找不到所选 Gemini 标签页"));
  const binding = h.channel.saved;
  for (let i = 0; i < 2; i++) {
    const state = await h.channel.command("status");
    const view = geminiReplyView(state, binding);
    assert.deepEqual(geminiHeaderNotice(state), {turn:state.turns.at(-1), selected:true});
    assert.equal(view.focus, undefined);
    assert.equal(view.showPageAction, false);
    assert.equal(view.pageRequestId, undefined);
    assert.deepEqual(view.history, []);
  }
  const closed = await h.channel.command("release", {request_id:id});
  const after = geminiReplyView(closed, binding);
  assert.equal(geminiHeaderNotice(closed), undefined);
  assert.equal(after.focus, undefined);
  assert.deepEqual(after.history.map(t => [t.request_id, t.status]), [[id, "closed"]]);
  assert.equal(after.showPageAction, true);
  assert.equal(after.pageRequestId, undefined);
  assert.equal(h.frames.filter(f => f.type === "prepare").length, 1);
  assert.equal(h.frames.filter(f => f.type === "click_granted").length, 0);
});

test("switching from a failed preparation permits a fresh turn and can discard the old draft without reopening its tab", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const c = h.channel;
  const old = (await c.command("select", {url:"new"})).binding;
  await until(() => c.online?.url === old.url);
  const oldTab = h.pages.get(h.created);
  Object.defineProperty(oldTab.input, "innerText", {get:() => oldTab.ui.draft && oldTab.ui.draft + " changed"});
  const id = await h.send("test");
  await until(() => h.turn().status === "review");
  assert.equal(c.db.get(id).clickIntentAt, undefined);
  const selected = (await c.command("select", {url:"new"})).binding;
  await until(() => c.online?.url === selected.url);
  assert.equal(c.db.get(id).status, "closed");
  const newTab = h.pages.get(h.created);
  const pageCount = h.pages.size;
  await assert.rejects(c.command("forget_draft", {...old, request_id:"stale"}), /已经变化/);
  await assert.rejects(c.command("forget_draft", {...old, profile:crypto.randomUUID(), request_id:id}), /已经变化/);
  const state = await c.command("forget_draft", {...old, request_id:id});
  assert.equal(state.binding.url, selected.url);
  assert.equal(state.bound, true);
  assert.equal(state.drafts.some(d => d.url === old.url), false);
  assert.equal(h.pages.size, pageCount);
  assert.equal(c.db.get(id).draft, "test");
  const failure=c.db.get(id).preparationFailure;
  assert.match(failure.reason,/任务正文/);
  assert.equal(failure.version,manifest.version);
  assert.deepEqual([failure.first,failure.fields,failure.plain],[4,"----",true]);
  assert.doesNotMatch(JSON.stringify(failure),/test|changed/);
  const next = await h.send("a fresh question");
  await until(() => newTab.ui.clicks === 1);
  newTab.ui.url = url + "-new-only"; newTab.node("user-query", "a fresh question");
  newTab.node("model-response", "own answer").finished = true;
  await h.tick(); await until(() => c.db.get(next).status === "completed");
  assert.equal(c.db.get(next).reply, "own answer");
  assert.equal(oldTab.ui.clicks, 0);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id), [next]);
  h.disconnect(); await h.reconnect(true);
  assert.equal(h.channel.state().drafts.some(d => d.url === old.url), false);
  assert.deepEqual(h.channel.db.get(id).preparationFailure,failure);
});

test("restart releases only a proven pre-grant legacy review when another draft is selected", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const old = (await h.channel.command("select", {url:"new"})).binding;
  const current = (await h.channel.command("select", {url:"new"})).binding;
  const base = {profile, conversation:old.url, status:"review", manualOnly:true, fingerprint:"f".repeat(64),
    prompt:"test", draft:"test", detail:"草稿或网页消息已变化"};
  for (const [fields, expected] of [
    [{}, "closed"], [{clickIntentAt:123}, "review"], [{detail:"旧版记录缺少点击凭据，请在原对话核对"}, "review"],
  ]) {
    const id = "turn-" + crypto.randomUUID();
    h.channel.db.save({...base, ...fields, request_id:id});
    h.disconnect(); await h.reconnect(true);
    assert.equal(h.channel.db.get(id).status, expected);
    assert.equal(h.channel.saved.url, current.url);
    if (expected === "review") {
      await assert.rejects(h.channel.command("forget_draft", {...old, request_id:id}), /原对话核对/);
      assert.equal(openGeminiTurn(h.channel.state()), undefined);
      assert.equal(h.channel.openTurn(old).request_id, id);
    }
  }
  assert.equal(h.frames.filter(f => f.type === "click_granted").length, 0);
});

test("a tool confirmation in a different conversation keeps its original action target", () => {
  const binding = {profile, url};
  const old = {profile, conversation:url, request_id:"first", status:"closed", attention:"page"};
  const done = {profile, conversation:url, request_id:"second", status:"completed", reply:"answer"};
  const background = {profile, conversation:url + "-other", request_id:"third", status:"tool_confirmation"};
  const state = {binding, connected:true, attention:"page", turns:[old, done, background]};
  const view = geminiReplyView(state, binding);
  assert.equal(view.focus, done);
  assert.deepEqual(view.history, [old]);
  assert.deepEqual(geminiHeaderNotice(state), {turn:background, selected:false});
  assert.equal(view.showPageAction, true);
  assert.equal(view.pageRequestId, undefined);
});

test("a new conversation keeps review in the header and the confirmed preview belongs only to its original chat", () => {
  const turn = {profile, conversation:url, request_id:"original", status:"review", confirmedAt:123, preview:"partial reply"};
  const state = {binding:{profile, url:"new:second"}, connected:true, turns:[turn]};
  const view = geminiReplyView(state, state.binding);
  assert.deepEqual(view.current, []);
  assert.equal(view.focus, undefined);
  assert.deepEqual(view.history, []);
  assert.equal(view.showPageAction, false);
  assert.deepEqual(geminiHeaderNotice(state), {turn, selected:false});
  state.binding.url = url;
  assert.deepEqual(geminiHeaderNotice(state), {turn, selected:true});
  assert.equal(geminiReplyView(state, state.binding).focus.preview, "partial reply");
  state.binding.profile = "unrelated profile";
  assert.equal(geminiHeaderNotice(state), undefined);
});

test("identical drafts in two chats retain independent request and dispatch IDs through promotion and late completion", async () => {
  const values = new Map();
  const storage = {getItem:k => values.get(k), setItem:(k,v) => values.set(k,v), removeItem:k => values.delete(k)};
  const draft = {profile, url:"new:" + crypto.randomUUID()};
  const a = {profile, url};
  const b = {profile, url:url + "-other"};
  const prepare = scope => prepareGeminiMessage(storage, "ray", "same text", scope);
  const legacy = await prepare(undefined);
  await assert.rejects(prepare(b), /尚未关联/);
  reconcileGeminiTurn(storage, {...legacy, profile, conversation:draft.url, status:"pending"});
  const first = await prepare(draft);
  const second = await prepare(b);
  assert.equal(first.request_id, legacy.request_id);
  assert.notEqual(first.request_id, second.request_id);
  assert.notEqual(first.dispatchKey, second.dispatchKey);
  markManualCopy(storage, second.request_id, b);
  const promoted = {...first, profile, newKey:draft.url, conversation:a.url};
  reconcileGeminiTurn(storage, {...promoted, status:"generating"});
  assert.deepEqual(await prepare(a), first);
  reconcileGeminiTurn(storage, {...promoted, status:"completed"});
  assert.notEqual((await prepare(a)).request_id, first.request_id);
  assert.deepEqual(await prepare(b), {...second, copied:true});
});

test("forgetting an unconfirmed draft closes just its reviewed turn and never opens a replacement tab", async t => {
  const h = await setup(t, {multi:true});
  const c = h.channel;
  const {binding} = await c.command("select", {url:"new"});
  await until(() => c.online?.url === binding.url);
  const tab = h.pages.get(h.created);
  Object.defineProperty(tab.input, "innerText", {get:() => tab.ui.draft && tab.ui.draft + " changed"});
  const id = await h.send("test");
  await until(() => h.turn().status === "review");
  h.pages.delete(h.created);
  await c.command("select", {url:binding.url});
  await until(() => !c.nonce);
  assert.equal(c.online, null);
  assert.equal(h.pages.size, 0);
  await assert.rejects(c.command("attend", {request_id:id}), /无法定位/);
  await assert.rejects(c.command("forget", {...binding, request_id:"stale"}), /核对轮次/);
  const state = await c.command("forget", {...binding, request_id:id});
  assert.equal(state.binding, null);
  assert.equal(state.drafts.length, 0);
  assert.deepEqual(state.conversations.map(x => x.url), [url]);
  assert.equal(c.db.get(id).status, "closed");
  assert.equal(c.db.get(id).draft, "test");
  await assert.rejects(c.command("select", {url:binding.url}), /未关联/);
  h.disconnect(); await h.reconnect(true, false);
  await h.channel.command("select", {url:"new"});
  await until(() => h.channel.online);
  assert.equal(geminiHeaderNotice(h.channel.state()), undefined);
  assert.deepEqual(geminiReplyView(h.channel.state(), h.channel.saved).current, []);
  assert.equal(h.frames.filter(f => f.type === "click_granted").length, 0);
});

test("a sidebar deletion removes only its linked chat and survives restart with the old request identity intact", async t => {
  const h = await setup(t, {multi:true});
  const other = url + "-other";
  h.channel.db.touch(profile, other, "test");
  const id = await h.send("test"); await until(() => h.web.ui.clicks === 1);
  h.web.node("user-query", "test"); h.web.node("model-response", "done").finished = true;
  await h.tick(); await until(() => h.turn().status === "completed");
  await h.channel.command("select", {url:other});
  await until(() => h.channel.online?.url === other);
  h.sidebarDeletion(url, {url:"https://gemini.google.com/u/2/app", frameId:0});
  h.sidebarDeletion(url, {frameId:2});
  await sleep(10);
  assert.equal(h.channel.state().conversations.length, 2);
  h.sidebarDeletion(url);
  await until(() => h.channel.db.hidden(profile,url));
  assert.equal(h.channel.online.url, other);
  assert.equal(h.channel.db.known(profile,url), true);
  assert.equal(h.channel.db.get(id).reply, "done");
  h.disconnect(); await h.reconnect(true);
  assert.deepEqual(h.channel.state().conversations.map(c => c.url), [other]);
  await assert.rejects(h.channel.command("select", {url}), /未关联/);
  h.sidebarDeletion(other);
  await until(() => h.channel.saved === null);
  assert.equal(h.channel.online, null);
  assert.equal(h.web.ui.clicks, 1);
});

test("resource release protects original tabs, selected chats, drafts, approvals, live turns and restores the same URL",async t=>{
  const h=await setup(t,{multi:true});
  const c=h.channel;
  const other=url+"-managed";
  c.db.touch(profile,other,"managed");
  await c.command("select",{url:other});
  await until(()=>c.online?.url===other);
  const id=h.created, managed=h.pages.get(id);
  managed.ui.hidden=true;
  const release=()=>c.resources("release",0);
  assert.deepEqual(await release(),{managed:1,sleeping:0,released:0});
  await c.command("select",{url});
  await until(()=>c.online?.url===url);
  assert.equal((await c.resources("auto",180000)).released,0);
  for(const prop of ["busy","draft","hasAttachment","confirming","pinned"]) {
    managed.ui[prop]=prop==="draft" ? "unsent" : true;
    assert.equal((await release()).released,0,prop);
    managed.ui[prop]=prop==="draft" ? "" : false;
  }
  c.turns.push({request_id:"protected",profile,conversation:other,status:"review"});
  assert.equal((await release()).released,0);
  c.turns.pop();
  h.onIdleCheck=()=>h.activateTab(id);
  assert.equal((await release()).released,0);
  h.onIdleCheck=null;
  h.activateTab(h.tabId);
  assert.deepEqual(await release(),{managed:1,sleeping:1,released:1});
  assert.deepEqual(h.discards,[id]);
  await c.command("select",{url:other});
  await until(()=>c.online?.url===other);
  assert.equal(h.pages.size,1);
  assert.equal(managed.ui.discarded,false);
  assert.equal(managed.ui.clicks,0);
  h.web.ui.hidden=true;
  assert.equal((await release()).managed,1);
  assert.deepEqual(h.discards,[id]);
});

test("a managed page navigated to another conversation loses its ownership even after navigating back",async t=>{
  const h=await setup(t,{multi:true}), c=h.channel;
  const other=url+"-managed";
  c.db.touch(profile,other,"managed");
  await c.command("select",{url:other});
  await until(()=>c.online?.url===other);
  const id=h.created;
  await c.command("select",{url});
  await until(()=>c.online?.url===url);
  h.refresh(id,{url:other+"2"});
  h.refresh(id,{url:other});
  assert.equal((await c.resources("release",0)).managed,0);
  assert.equal(h.discards,undefined);
});

test("a new Gemini page can sleep only after promotion and completion, then restores without a second send",async t=>{
  const h=await setup(t,{multi:true}), c=h.channel;
  const {binding}=await c.command("select",{url:"new"});
  await until(()=>c.online?.url===binding.url);
  const id=h.created,tab=h.pages.get(id);
  assert.equal((await c.resources("release",0)).managed,0);
  await h.send("first");
  await until(()=>tab.ui.clicks===1);
  tab.node("user-query","first");
  tab.ui.url=url+"-promoted";
  await h.tick();
  await until(()=>c.online?.url===tab.ui.url);
  await c.command("select",{url});
  await until(()=>c.online?.url===url);
  h.activateTab(h.tabId);
  tab.ui.hidden=true;
  assert.equal((await c.resources("release",0)).released,0);
  tab.node("model-response","answer").finished=true;
  await h.tick();
  await until(()=>h.turn()?.status==="completed");
  assert.equal((await c.resources("auto",180000)).released,0);
  await sleep(15);
  assert.equal((await c.resources("auto",5)).released,1);
  await c.command("select",{url:tab.ui.url});
  await until(()=>c.online?.url===tab.ui.url);
  assert.equal(tab.ui.clicks,1);
  assert.equal(h.turn().reply,"answer");
});

test("desktop Gemini deletion stays bound to the original profile, page and confirmation",async t=>{
  const h=await setup(t);
  const c=h.channel;
  const other=url+"-other";
  c.db.touch(profile,other,"other");
  const page=h.createPage(other);
  const target={url:other,profile};
  await assert.rejects(c.removeConversation({...target,profile:crypto.randomUUID()},true),/原 Chrome/);
  await assert.rejects(c.command("delete_chat",target),/无效/);
  let calls=0;
  h.deleteChat=(id,m)=>{
    calls++;
    assert.equal(h.pages.get(id),page);
    assert.equal(m.url,other);
    return {deleted:true,url:calls===1 ? url : other};
  };
  await assert.rejects(c.removeConversation(target,true),/未确认/);
  assert.equal(c.db.hidden(profile,other),false);
  h.noPage=true;
  await c.removeConversation(target,true);
  assert.equal(h.pages.get(h.deletionAttached),page);
  assert.equal(h.reloads,undefined);
  h.noPage=false;
  assert.equal(c.db.hidden(profile,other),true);
  assert.equal(c.saved.url,url);
  assert.equal(c.db.hidden(profile,url),false);
  assert.equal(calls,2);
  assert.equal(h.web.ui.clicks,0);
  await c.removeConversation({profile,url},false);
  assert.equal(calls,2);
  assert.equal(c.saved,null);
});

test("a second tab opening during deletion preflight prevents any deletion command",async t=>{
  const h=await setup(t);
  const other=url+"-duplicate";
  h.channel.db.touch(profile,other,"target");
  const page=h.createPage(other);
  let calls=0;
  h.deleteChat=()=>{ calls++; return {deleted:true,url:other}; };
  h.beforeVersion=id=>{
    if (h.pages.get(id)===page) h.createPage(other);
  };
  await assert.rejects(h.channel.removeConversation({profile,url:other},true),/标签页或轮次已变化/);
  assert.equal(calls,0);
  assert.equal(h.channel.db.hidden(profile,other),false);
});

test("Gemini sidebar deletion needs the chosen row, a trusted delete action and a fresh success notice", async () => {
  const source = await fs.readFile(new URL("../../chrome/gemini/deletions.js", import.meta.url), "utf8");
  const listeners = {}, sent = [], window = {}; window.top = window;
  let links = [], notices = [], mutation;
  const list = {isConnected:true, contains:item => item === row, querySelectorAll:() => links};
  const link = {href:url + "-other"};
  const row = {matches:() => false, querySelectorAll:() => [link]};
  const menu = {innerText:"", getAttribute:k => k === "aria-haspopup" ? "menu" : "More",
    closest:sel => sel.startsWith("nav,") ? list : sel.startsWith("a[href]") ? row : null};
  const del = {innerText:"删除", getAttribute:() => null, closest:sel => sel.startsWith('[role="menu"]') ? {} : null};
  const notice = () => ({innerText:"对话已删除", getClientRects:() => [1], closest:() => null});
  vm.runInNewContext(source, {window, location:new URL(url), URL,
    document:{body:{}, addEventListener:(k,f) => {listeners[k] = f;}, querySelectorAll:() => notices},
    MutationObserver:class {constructor(cb){this.cb=cb;} observe(){mutation=this.cb;} disconnect(){mutation=null;}},
    chrome:{runtime:{getManifest:() => manifest, sendMessage:async m => {sent.push(m);}}},
    setTimeout:() => 1, clearTimeout() {}});
  const click = (ctl, isTrusted=true) => listeners.click({isTrusted, target:{closest:() => ctl}});
  const old = notice(); notices = [old]; links = [link];
  click(menu); listeners.keydown({key:"Escape"}); click(del);
  assert.ok(!mutation);
  click(menu); click(del, false); assert.ok(!mutation);
  click(del); links = []; mutation(); assert.equal(sent.length, 0);
  links = [link]; notices = [notice()]; mutation(); assert.equal(sent.length, 0);
  links = []; mutation();
  assert.deepEqual(sent.map(m => [m.op, m.url]), [["chat_deleted", link.href]]);
  assert.equal(mutation, null);
  const peer = {href:url}, dialog = {innerText:"删除此对话？", isConnected:true};
  const confirm = {...del, closest:() => dialog};
  links = [link, peer]; notices = [];
  click(menu); click(del); click(confirm);
  links = [peer]; mutation(); assert.equal(sent.length, 1);
  dialog.isConnected = false; mutation();
  assert.deepEqual(sent.map(m => m.url), [link.href, link.href]);
});

test("only an explicit deletion notice on the selected empty canonical page retires its catalog entry", async t => {
  const h = await setup(t);
  const notice = {innerText:"This chat has been deleted.", closest:() => null, getClientRects:() => [1]};
  h.web.ui.chatErrors = [notice];
  assert.ok((await h.web.call({op:"ping", url})).ok); // Existing history takes precedence.
  h.web.ui.items = [];
  notice.innerText = "Unable to load conversation";
  assert.equal((await h.web.call({op:"ping", url})).deletedUrl, undefined);
  notice.innerText = "This chat has been deleted.";
  notice.closest = () => ({});
  assert.equal((await h.web.call({op:"ping", url})).deletedUrl, undefined);
  notice.closest = () => null;
  h.refresh();
  await until(() => !h.channel.saved);
  assert.equal(h.channel.db.hidden(profile,url), true);
  assert.equal(h.web.ui.clicks, 0);
});

test("a verified deletion of a linked chat during disconnect is replayed after reconnect without a send", async t => {
  const h = await setup(t);
  h.disconnect();
  h.sidebarDeletion(url);
  await until(() => h.local.pendingDeletions?.includes(url));
  await h.reconnect(true, false);
  await until(() => h.channel.saved === null && !h.local.pendingDeletions);
  assert.equal(h.channel.db.hidden(profile,url), true);
  assert.equal(h.frames.filter(m => m.type === "prepare").length, 0);
  assert.equal(h.web.ui.clicks, 0);
});

test("a title change in Gemini's sidebar updates a linked chat without switching it or bumping its recent-use time", async t => {
  const h = await setup(t);
  h.web.ui.nav = {};
  h.web.ui.MutationObserver = class {
    constructor(fn) { this.update = fn; }
    observe() { h.web.ui.sidebarChanged = this.update; }
    disconnect() {}
  };
  const link = {href:url, innerText:"Original title",closest:()=>null};
  h.web.ui.sidebarLinks = [link];
  h.web.reload(); h.refresh();
  await until(() => h.channel.db.list(profile)[0].title === "Original title");
  const used = h.channel.db.list(profile)[0].lastUsedAt;
  link.innerText = "Edited in Gemini";
  h.web.ui.sidebarChanged();
  await until(() => h.channel.db.list(profile)[0].title === link.innerText);
  assert.equal(h.channel.db.list(profile)[0].lastUsedAt,used);
  assert.equal(h.channel.saved.url,url);
  assert.equal(h.web.ui.clicks,0);
});

test("disabled Gemini recovers a clicked turn across restart but never sends another one",async t=>{
  const h=await setup(t);
  const {createDesktopPlugins}=await import("../../src/desktop/desktop-plugins.mjs");
  const plugins=createDesktopPlugins(h.dir,{activity:()=>({"bridge.gemini":h.channel.activeCount()})});
  t.after(()=>plugins.close());
  h.afterClick=()=>{h.afterClick=null;h.disconnect();};
  const id=await h.send();
  await until(()=>h.turn().status==="review");
  const view=await plugins.manage({op:"set",id:"bridge.gemini",enabled:false,expected:0,details:true});
  assert.equal(view.items.find(i=>i.id==="bridge.gemini").localTurns,1);
  await h.reconnect(true);
  h.web.node("user-query","same");h.web.node("model-response","original answer").finished=true;
  await h.tick();await until(()=>h.turn().status==="completed");
  assert.equal(h.turn().adapterVersion,"1.0.0");
  assert.equal(h.turn().reply,"original answer");
  await h.channel.command("send",{selection:h.channel.saved.url,request_id:id,text:"same"});
  await assert.rejects(h.send("different"),{code:"PLUGIN_OFF"});
  assert.equal(h.web.ui.clicks,1);
  assert.equal(h.turn().request_id,id);
});

test("click then disconnect: reconnect only observes the persisted intent, never clicks twice", async t => {
  const h = await setup(t);
  h.afterClick = () => { h.afterClick = null; h.disconnect(); };
  const id = await h.send();
  await until(() => h.turn().status === "review");
  assert.equal(h.web.ui.clicks, 1); assert.ok(h.turn().clickIntentAt); assert.ok(!h.turn().confirmedAt);
  assert.equal(h.recordAtGrant.status, "click_intent");
  assert.equal(h.recordAtGrant.request_id, id);
  assert.equal(h.recordAtGrant.bookmark.lastId, "id-0");
  assert.equal(h.turn().prompt, "same");
  await h.reconnect(true);
  h.web.node("user-query", "same"); h.web.node("model-response", "correct").finished = true;
  await h.tick(); await until(() => h.turn().status === "completed");
  assert.equal(h.turn().request_id, id); assert.equal(h.turn().reply, "correct");
  assert.equal(h.frames.filter(m => m.type === "click_granted").length, 1);
  assert.equal(h.frames.filter(m => m.type === "recover").length, 1);
  assert.deepEqual(Object.keys(h.local), ["profile"]);
});

test("lost grant and a manual identical question stay in review; a second candidate never becomes a reply", async t => {
  const h = await setup(t);
  h.swallowGrant = true; const id = await h.send(); await until(() => h.turn().status === "click_intent");
  h.disconnect(); h.web.ui.draft = ""; h.web.node("user-query", "same"); h.web.node("model-response", "manual").finished = true;
  await h.reconnect(true); await until(() => h.turn().manualOnly);
  assert.equal(h.web.ui.clicks, 0); assert.equal(h.turn().reply, undefined);
  await h.channel.command("release", { request_id: id });
  h.swallowGrant = false; await h.send(); await until(() => h.web.ui.clicks === 1);
  h.web.node("user-query", "same"); h.web.node("user-query", "same");
  await h.tick();
  assert.equal(h.turn().manualOnly, true); assert.ok(!h.turn().confirmedAt);
});

test("losing the click acknowledgement and reloading the same URL leaves a single matching candidate in review", async t => {
  const h = await setup(t);
  h.afterClick = () => { h.afterClick = null; h.disconnect(); };
  const id = await h.send("once");
  await until(() => h.turn().status === "review");
  h.web.reload();
  h.web.node("user-query","once");
  h.web.node("model-response","unverified answer").finished = true;
  await h.reconnect(true);
  await h.tick();
  await h.channel.command("refresh_history",h.channel.saved);
  await until(() => !h.channel.state().readingHistory);
  const saved = h.channel.db.get(id);
  assert.equal(saved.status,"review");
  assert.equal(saved.confirmedAt,undefined);
  assert.equal(saved.reply,undefined);
  assert.equal(geminiHeaderNotice(h.channel.state()).turn.request_id,id);
  await assert.rejects(h.send("once"),/核对/);
  assert.equal(h.web.ui.clicks,1);
  assert.deepEqual(h.frames.filter(m => m.type === "click_granted").map(m => m.request_id),[id]);
});

test("restart during generation and refresh of the original chat recover a saved preview by message identity", async t => {
  const h = await setup(t); await h.send(); await until(() => h.web.ui.clicks);
  h.web.node("user-query", "same");
  const response = h.web.node("model-response", "partial"); h.web.ui.busy = true;
  await h.tick(); assert.equal(h.turn().preview, "partial"); assert.equal(h.turn().status, "generating");
  h.disconnect(); h.web.reload(); h.tabId++; await h.reconnect(true);
  await until(() => h.turn().status === "generating");
  assert.equal(h.turn().preview, "partial"); assert.equal(h.turn().anchor.responseId, response.id);
  h.web.ui.busy = false;
  await h.tick(); assert.equal(h.turn().status, "page_changed"); assert.equal(h.turn().reply, undefined);
  response.tool = true; await h.tick(); assert.equal(h.turn().status, "tool_confirmation");
  response.tool = false; response.finished = true; response.footerOnly = true; response.text = "finished"; await h.tick();
  assert.equal(h.turn().reply, "finished"); assert.equal(h.web.ui.clicks, 1);
  assert.equal(h.turn().endEvidence, "generation-ended");
});

test("same URL reload in a background tab recovers a growing answer with Gemini's doubled accessible question", async t => {
  const h = await setup(t, {multi:true});
  const prompt = "question Alpha";
  const id = await h.send(prompt);
  await until(() => h.turn().clickedAt);
  const label = "你说 " + prompt + " " + prompt;
  const user = h.web.node("user-query",label);
  user.lines = [prompt];
  const response = h.web.node("model-response","first paragraph");
  response.id = ""; // Gemini can expose a user message ID without a response ID.
  h.web.ui.busy = true;
  await h.tick();
  assert.equal(h.turn().preview,"first paragraph");
  const other = h.createPage(url + "-other");
  const otherId = [...h.pages.keys()].at(-1);
  h.activateTab(otherId);
  h.web.ui.hidden = true;
  h.disconnect();
  h.web.reload();
  h.web.ui.items.splice(2);
  const reloaded = h.web.node("user-query",label);
  assert.equal(reloaded.id,user.id);
  const complete = "first paragraph\n\nsecond paragraph\n\nEND-Alpha";
  const final = h.web.node("model-response",complete);
  final.id = "";
  final.finished = true;
  h.web.ui.busy = false;
  await h.reconnect(true);
  await h.tick();
  const saved = h.channel.db.get(id);
  assert.equal(saved.reply,complete,saved.detail);
  assert.equal(saved.status,"completed");
  assert.equal(saved.endEvidence,"response-complete");
  assert.equal(saved.endObservation.visibility,"hidden");
  assert.equal(saved.endObservation.tabActive,false);
  assert.equal(saved.endObservation.successors,1);
  assert.equal(saved.endObservation.version,manifest.version);
  const timeline = geminiTimeline(h.channel.state(),h.channel.saved);
  assert.deepEqual(timeline.filter(row => row.turn).map(row => row.turn.reply),[complete]);
  assert.ok(h.isActive(otherId));
  assert.equal(other.ui.clicks,0);
  assert.equal(h.web.ui.clicks,1);
  assert.deepEqual(h.frames.filter(m => m.type === "click_granted").map(m => m.request_id),[id]);
});

test("a late final from a navigating or reloading document is discarded until the original chat is verified again", async t => {
  const h = await setup(t);
  const id = await h.send("check");
  await until(() => h.turn().clickedAt);
  h.web.node("user-query","check");
  const answer = h.web.node("model-response","partial");
  h.web.ui.busy = true;
  await h.tick();
  answer.finished = true;
  h.web.ui.busy = false;
  answer.text = "stale before switching";
  h.afterInspect = () => {
    h.afterInspect = null;
    h.web.ui.url = url + "-other";
    h.refresh(h.tabId,{url:h.web.ui.url});
  };
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,undefined);
  assert.equal(h.channel.db.get(id).preview,"partial");
  h.web.ui.url = url;
  answer.text = "stale during reload";
  h.afterInspect = () => {
    h.afterInspect = null;
    h.refresh(h.tabId,{status:"loading"});
    h.web.reload();
  };
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,undefined);
  answer.text = "verified in the original conversation";
  h.refresh();
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,answer.text);
  assert.equal(h.channel.db.get(id).endObservation.visibility,"visible");
  assert.equal(h.channel.db.get(id).endObservation.tabActive,true);
  assert.equal(h.channel.db.get(id).endObservation.successors,1);
  assert.equal(h.web.ui.clicks,1);
});

test("poll and history reads started during a same-URL reload ignore the previous document's final", async t => {
  const h = await setup(t);
  const id = await h.send("one");
  await until(() => h.turn().clickedAt);
  h.web.node("user-query","one");
  const answer = h.web.node("model-response","live preview");
  h.web.ui.busy = true;
  await h.tick();
  assert.equal(h.turn().preview,"live preview");
  h.web.ui.busy = false;
  answer.finished = true;
  answer.text = "old document";
  h.web.ui.tabStatus = "loading";
  h.refresh(h.tabId,{status:"loading"});
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,undefined);
  h.web.ui.tabStatus = "complete";
  h.web.ui.pendingUrl = url;
  await h.channel.command("refresh_history",h.channel.saved);
  await until(() => !h.channel.state().readingHistory);
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,undefined);
  assert.equal(h.channel.db.get(id).preview,"live preview");
  assert.ok(!h.channel.state().webHistory.some(row => row.text === "old document"));
  h.web.reload();
  h.web.ui.pendingUrl = undefined;
  answer.text = "reloaded final";
  h.refresh();
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,"reloaded final");
  assert.equal(h.web.ui.clicks,1);
  assert.deepEqual(h.frames.filter(m => m.type === "click_granted").map(m => m.request_id),[id]);
});

test("a navigation pending at the click grant preserves the draft and reconnect never clicks", async t => {
  const h = await setup(t);
  h.beforeGrant = () => { h.web.ui.pendingUrl = url + "-different"; };
  const id = await h.send("keep this");
  await until(() => h.turn().clickedAt || h.turn().status === "review");
  assert.equal(h.web.ui.clicks,0);
  assert.equal(h.turn().status,"review");
  assert.equal(h.turn().confirmedAt,undefined);
  assert.equal(h.turn().draft,"keep this");
  assert.equal(geminiHeaderNotice(h.channel.state()).turn.request_id,id);
  h.disconnect();
  h.web.ui.pendingUrl = undefined;
  h.web.ui.draft = "";
  await h.reconnect(true);
  await h.tick();
  assert.equal(h.web.ui.clicks,0);
  assert.equal(h.channel.db.get(id).status,"review");
  assert.equal(h.frames.filter(m => m.type === "click_granted").length,1);
});

test("duplicate user IDs at initial confirmation cannot certify a final answer", async t => {
  const h = await setup(t);
  const id = await h.send("check");
  await until(() => h.turn().clickedAt);
  h.web.ui.items.unshift({...h.web.ui.items[0],id:"reused"});
  h.web.node("user-query","check").id = "reused";
  h.web.node("model-response","wrong").finished = true;
  await h.tick();
  const turn = h.channel.db.get(id);
  assert.equal(turn.status,"review");
  assert.equal(turn.confirmedAt,undefined);
  assert.equal(turn.reply,undefined);
  assert.equal(h.web.ui.clicks,1);
});

test("a final reply keeps all presented message blocks in order and excludes unrelated action text", async t => {
  const h = await setup(t);
  const id = await h.send("send two blocks");
  await until(() => h.turn().clickedAt);
  h.web.node("user-query","send two blocks");
  const response = h.web.node("model-response","");
  response.finished = true;
  const container = {};
  const block = (innerText, children = []) => ({
    innerText, getClientRects:() => [{}], contains:node => children.includes(node),
    closest:selector => selector === ".presented-response-container" ? container : null
  });
  const first = block("START\nfirst paragraph");
  const firstWrapper = block("accessible label\n" + first.innerText,[first]);
  const last = block("second paragraph\nEND");
  const action = block("unrelated suggestion");
  const select = response.querySelectorAll.bind(response);
  response.querySelectorAll = selector => {
    if (selector === "message-content .markdown, .markdown-main-panel") return [first,action];
    if (selector === "message-content") return [firstWrapper,last];
    return select(selector);
  };
  await h.tick();
  const expected = first.innerText + "\n\n" + last.innerText;
  assert.equal(h.channel.db.get(id).reply,expected);
  await h.channel.command("refresh_history",h.channel.saved);
  await until(() => !h.channel.state().readingHistory);
  assert.equal(h.channel.state().webHistory.at(-1).text,expected);
  assert.equal(h.web.ui.clicks,1);
});

test("an empty newly inserted question bubble can render its full prompt and reply on a later observation", async t => {
  const h = await setup(t);
  const id = await h.send("two lines\nsecond line");
  await until(() => h.turn().clickedAt);
  const bubble = h.web.node("user-query", "");
  await h.tick();
  assert.equal(h.channel.db.get(id).confirmedAt, undefined);
  assert.ok(!h.channel.db.get(id).manualOnly);
  bubble.querySelector = selector => ({innerText: selector === ".query-text-full" ? "two lines\nsecond line" : "two lines…"});
  h.web.node("model-response", "full answer").finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(id).reply, "full answer");
  assert.equal(h.web.ui.clicks, 1);
});

test("a recovered preview completes with Gemini's presented footer and the next turn uses its own copy and rating controls", async t => {
  const h = await setup(t);
  const first = await h.send("again"); await until(() => h.channel.db.get(first).clickedAt);
  h.web.node("user-query","again");
  const response = h.web.node("model-response","first answer");
  await h.tick();
  assert.equal(h.channel.db.get(first).status,"page_changed");
  assert.equal(h.channel.db.get(first).preview,"first answer");
  const footer = {getClientRects:() => [{}], closest:s => s === ".presented-response-container" ? response : null};
  response.completeFooter = {...footer, closest:() => ({})}; // A marker within rendered message content.
  await h.tick(); assert.equal(h.channel.db.get(first).reply,undefined);
  response.completeFooter = footer;
  response.tool = true; await h.tick(); assert.equal(h.channel.db.get(first).status,"tool_confirmation");
  response.tool = false;
  h.web.ui.busy = true; await h.tick(); assert.equal(h.channel.db.get(first).status,"generating");
  h.web.ui.busy = false;
  h.disconnect(); h.web.reload(); await h.reconnect(true);
  await until(() => h.channel.db.get(first).status === "completed");
  assert.equal(h.channel.db.get(first).endEvidence,"response-complete");
  assert.equal(h.channel.db.get(first).reply,"first answer");
  const second = await h.send("again"); await until(() => h.channel.db.get(second).clickedAt);
  h.web.node("user-query","again");
  const next = h.web.node("model-response","second answer");
  next.footerOnly = true; next.finished = true;
  await h.tick(); assert.equal(h.channel.db.get(second).reply,undefined);
  next.thumbElement = true;
  await h.tick(); assert.equal(h.channel.db.get(second).endEvidence,"response-actions");
  assert.equal(h.channel.db.get(second).reply,"second answer");
  assert.equal(h.web.ui.clicks,2);
});

test("a live history refresh finishes the confirmed ID after its observer loses the tab, even when a later prompt is identical", async t => {
  const h = await setup(t,{multi:true});
  const id = await h.send("yes"); await until(() => h.channel.db.get(id).clickedAt);
  const user = h.web.node("user-query","You said yes"); user.lines = ["yes"];
  const original = "a".repeat(117);
  h.web.node("model-response",original);
  await h.tick();
  assert.equal(h.channel.db.get(id).preview,original);
  await h.channel.command("refresh_history",h.channel.saved);
  await until(() => !h.channel.state().readingHistory);
  h.disconnect();
  const legacy = h.channel.db.get(id);
  delete legacy.anchor.displayDigest;
  h.channel.save(legacy);
  const page = h.createPage(url);
  const bubble = page.node("user-query","You said yes"); bubble.id = user.id;
  const answer = page.node("model-response",original);
  answer.id = h.channel.db.get(id).anchor.responseId;
  page.node("user-query","yes"); page.node("model-response","other answer").finished = true;
  h.web.ui.url = url + "-unrelated";
  h.failInspect = true;
  await h.reconnect(true,false);
  await h.tick(); assert.equal(h.channel.db.get(id).status,"page_changed");
  assert.match(h.channel.db.get(id).detail,/页面脚本未响应/);
  const refresh = async () => {
    await h.channel.command("refresh_history",h.channel.saved);
    await until(() => !h.channel.state().readingHistory);
  };
  await refresh(); assert.equal(h.channel.db.get(id).reply,undefined);
  const control = label => ({querySelector:() => null,closest:() => null,getAttribute:k => k === "aria-label" ? label : null});
  answer.actionBar = {closest:() => null, querySelectorAll:() => [control("复制回答"),control("点赞")]};
  page.ui.busy = true; // The *later* question is still generating.
  await refresh();
  await until(() => h.channel.db.get(id).status === "completed");
  assert.equal(h.channel.db.get(id).reply,original);
  assert.equal(h.channel.db.get(id).endEvidence,"response-actions");
  assert.equal(h.web.ui.clicks,1); assert.equal(page.ui.clicks,0);
  assert.equal(h.frames.filter(f => f.type === "click_granted").length,1);
  page.ui.busy = false;
  await until(() => h.channel.online);
  const nextId = await h.send("next");
  await until(() => h.channel.db.get(nextId).clickedAt || h.channel.db.get(nextId).status === "rejected");
  assert.ok(h.channel.db.get(nextId).clickedAt,h.channel.db.get(nextId).detail);
  assert.equal(h.web.ui.clicks,1); assert.equal(page.ui.clicks,1);
});

test("a cached preview cannot settle a missing, duplicated, changed or streaming live pair", async t => {
  const h = await setup(t);
  const id = await h.send("test"); await until(() => h.channel.db.get(id).clickedAt);
  const user = h.web.node("user-query","test");
  const answer = h.web.node("model-response","saved preview");
  await h.tick(); h.disconnect(); h.web.reload(); h.failInspect = true;
  await h.reconnect(true);
  const refresh = async () => {
    await h.channel.command("refresh_history",h.channel.saved);
    await until(() => !h.channel.state().readingHistory);
    assert.equal(h.channel.db.get(id).reply,undefined);
    assert.equal(h.channel.db.get(id).preview,"saved preview");
  };
  answer.finished = true;
  const originalId = user.id;
  user.id = "other"; await refresh();
  user.id = originalId; const duplicate = h.web.node("user-query","test");
  duplicate.id = originalId; await refresh(); h.web.ui.items.pop();
  user.text = "edited prompt"; answer.text = "edited answer"; await refresh();
  answer.text = "saved preview"; await refresh();
  user.text = "test"; answer.text = "saved preview"; h.web.ui.busy = true; await refresh();
  h.web.ui.busy = false; answer.tool = true; await refresh();
  answer.tool = false; answer.interrupted = true; await refresh();
  assert.equal(h.web.ui.clicks,1);
});

test("a multiline Gemini bubble with accessibility labels matches the full question, and a finished action bar recovers its reply", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const c = h.channel;
  await c.command("select", {url:"new"}); await until(() => c.online);
  const page = h.pages.get(h.created);
  const id = await h.send("line one\n\nline two"); await until(() => c.db.get(id).clickedAt);
  page.ui.url = url + "-new";
  page.ui.title = "Stale browser title - Gemini";
  page.ui.sidebarLinks = [{href:page.ui.url, innerText:"Official sidebar title",closest:()=>null}];
  const user = page.node("user-query", "You said line one line two");
  user.lines = ["line one","line two"];
  const answer = page.node("model-response","precise reply");
  answer.finished = true; answer.footerOnly = true; answer.feedback = true;
  await h.tick(); await until(() => c.db.get(id).status === "completed");
  assert.equal(c.db.get(id).reply, "precise reply");
  assert.equal(c.db.list(profile)[0].title, "Official sidebar title");
  page.ui.sidebarLinks[0].innerText = "Renamed in Gemini";
  await c.command("discover"); await until(() => !c.state().webChats.loading);
  assert.equal(c.db.list(profile)[0].title, "Renamed in Gemini");
  assert.equal(page.ui.clicks,1);
});

test("a previously reviewed first message can be claimed after reload only with an exact unique candidate and a second proof", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const c = h.channel;
  await c.command("select", {url:"new"}); await until(() => c.online);
  const page = h.pages.get(h.created);
  const id = await h.send("recover me"); await until(() => c.db.get(id).clickedAt);
  page.ui.url = url + "-recover";
  const question = page.node("user-query","different text");
  await h.tick(); assert.equal(c.db.get(id).manualOnly,true);
  page.reload(); question.text = "recover me";
  page.node("model-response","original answer").finished = true;
  const find = async () => {
    await c.command("find_first", {request_id:id});
    await until(() => !c.state().firstCheck.loading);
    return c.state().firstCheck;
  };
  let candidate = await find();
  assert.equal(candidate.canonical,page.ui.url);
  assert.equal(c.db.get(id).reply,undefined);
  page.reload();
  await c.command("confirm_first", {request_id:id,token:candidate.token});
  await until(() => c.state().firstCheck?.error);
  assert.equal(c.db.get(id).confirmedAt,undefined);
  candidate = await find();
  await c.command("confirm_first", {request_id:id,token:candidate.token});
  await until(() => c.db.get(id).status === "completed");
  assert.equal(c.db.get(id).reply,"original answer");
  assert.equal(c.saved.url,page.ui.url);
  assert.equal(page.ui.clicks,1);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[id]);
});

test("a closed first turn survives restart, explicitly reconnects its original chat, and accepts a follow-up exactly once", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const draft = (await h.channel.command("select", {url:"new"})).binding;
  await until(() => h.channel.online);
  const page = h.pages.get(h.created);
  const first = await h.send("original question");
  await until(() => h.channel.db.get(first).clickedAt);
  page.ui.url = url + "-continued";
  const bubble = page.node("user-query","incomplete rendering");
  await h.tick();
  assert.equal(h.channel.db.get(first).status,"review");
  const closed = await h.channel.command("release", {request_id:first});
  assert.equal(geminiHeaderNotice(closed)?.turn.status,"closed");
  const activeElsewhere = url + "-elsewhere";
  h.channel.db.touch(profile,activeElsewhere,"Other chat");
  for (let i = 0; i < 10; i++) h.channel.db.save({request_id:"elsewhere-" + i, profile, conversation:activeElsewhere, status:"completed"});
  bubble.text = "original question";
  page.node("model-response","original answer").finished = true;
  page.node("user-query","manual follow-up"); page.node("model-response","manual answer").finished = true;
  h.disconnect(); await h.reconnect(true,false);
  const c = h.channel;
  await until(() => c.nonce === null);
  assert.equal(c.saved.url,draft.url);
  assert.equal(c.online,null);
  assert.equal(geminiHeaderNotice(c.state()).turn.request_id,first);
  assert.equal(c.turns.some(t => t.request_id === first),false);
  await c.command("find_first", {request_id:first});
  await until(() => c.state().firstCheck?.token);
  const token = c.state().firstCheck.token;
  await c.command("select",{url:activeElsewhere});
  await assert.rejects(c.command("confirm_first",{request_id:first,token}));
  await c.command("select",{url:draft.url});
  await assert.rejects(c.command("confirm_first",{request_id:first,token}));
  await c.command("find_first",{request_id:first});
  await until(() => c.state().firstCheck?.token);
  await c.command("confirm_first",{request_id:first,token:c.state().firstCheck.token});
  await until(() => c.online?.url === page.ui.url);
  assert.equal(c.db.get(first).status,"closed");
  assert.deepEqual(c.state().webHistory.map(r => r.text),["original answer","manual answer"]);
  assert.equal(h.frames.some(f => f.type === "recover" && f.request_id === first),false);
  const second = await h.send("next question");
  await until(() => page.ui.clicks === 2);
  page.node("user-query","next question"); page.node("model-response","next answer").finished = true;
  await h.tick();
  assert.equal(c.db.get(second).conversation,page.ui.url);
  assert.equal(c.db.get(second).reply,"next answer");
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[first,second]);
});

test("a mismatched closed draft can continue in an explicitly selected webpage without claiming or replaying the old message", async t => {
  const h = await setup(t, {multi:true,bind:false});
  const c = h.channel;
  const draft = (await c.command("select",{url:"new"})).binding;
  await until(() => c.online);
  const page = h.pages.get(h.created);
  const first = await h.send("original wire text"); await until(() => c.db.get(first).clickedAt);
  page.ui.url = url + "-chosen"; page.ui.title = "Original chat - Gemini";
  page.node("user-query","different visible text"); page.node("model-response","visible answer").finished = true;
  await h.tick(); await c.command("release",{request_id:first});
  await c.command("find_first",{request_id:first}); await until(() => c.state().firstCheck?.error);
  await c.command("discover"); await until(() => !c.state().webChats.loading);
  assert.ok(c.state().webChats.chats.some(chat => chat.url === page.ui.url && chat.title === "Original chat"));
  await c.command("select",{url:page.ui.url,importProfile:profile}); await until(() => c.online?.url === page.ui.url);
  assert.equal(c.db.get(first).conversation,draft.url);
  assert.equal(c.db.get(first).status,"closed");
  assert.equal(c.db.get(first).confirmedAt,undefined);
  assert.deepEqual(c.state().webHistory.map(r => r.text),["visible answer"]);
  const next = await h.send("follow-up"); await until(() => page.ui.clicks === 2);
  page.node("user-query","follow-up"); page.node("model-response","follow-up answer").finished = true;
  await h.tick();
  assert.equal(c.db.get(next).reply,"follow-up answer");
  assert.equal(c.db.get(next).conversation,page.ui.url);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[first,next]);
});

test("a final answer rechecks an unavailable editor so the next message can use the same selected chat", async t => {
  const h = await setup(t, {multi:true,bind:false});
  await h.channel.command("select",{url:"new"}); await until(() => h.channel.online);
  const page = h.pages.get(h.created);
  const first = await h.send("one"); await until(() => page.ui.clicks === 1);
  page.ui.url = url + "-editor";
  page.node("user-query","one"); const reply = page.node("model-response","partial");
  page.ui.hasAttachment = true; page.ui.busy = true;
  await h.tick(); await until(() => h.channel.state().attention === "page");
  assert.equal(h.channel.db.get(first).status,"generating");
  page.ui.hasAttachment = false; page.ui.busy = false; reply.finished = true;
  await h.tick(); await until(() => h.channel.online?.url === page.ui.url);
  assert.equal(h.channel.db.get(first).status,"completed");
  const next = await h.send("two"); await until(() => page.ui.clicks === 2);
  page.node("user-query","two"); page.node("model-response","answer two").finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(next).reply,"answer two");
});

test("consecutive identical prompts get separate anchored replies and explicit interruptions preserve partial content", async t => {
  const h = await setup(t);
  for (const which of [1, 2]) {
    await h.send(); await until(() => h.web.ui.clicks === which);
    const user = h.web.node("user-query", "same"); const response = h.web.node("model-response", "answer " + which);
    response.finished = true;
    await h.tick(); assert.equal(h.turn().reply, response.text); assert.equal(h.turn().anchor.id, user.id);
  }
  assert.notEqual(h.channel.turns[0].request_id, h.channel.turns[1].request_id);
  await h.send(); await until(() => h.web.ui.clicks === 3);
  h.web.node("user-query", "same"); h.web.node("model-response", "fragment").interrupted = true;
  await h.tick(); assert.equal(h.turn().status, "interrupted"); assert.equal(h.turn().preview, "fragment");
  assert.equal(h.turn().reply, undefined);
});

test("a reviewed chat and a confirmed interrupted chat can both resume after restart without resending either question", async t => {
  const h = await setup(t,{multi:true});
  const interruptedId = await h.send("older B"); await until(() => h.channel.db.get(interruptedId).clickedAt);
  h.web.node("user-query","older B"); h.web.node("model-response","partial B").interrupted = true;
  await h.tick(); assert.equal(h.channel.db.get(interruptedId).status,"interrupted");
  const other = url + "-a", a = h.createPage(other);
  h.channel.db.touch(profile,other,"A");
  await h.channel.command("select",{url:other}); await until(() => h.channel.online?.url === other);
  const reviewedId = await h.send("older A"); await until(() => h.channel.db.get(reviewedId).clickedAt);
  h.disconnect(); a.reload();
  const question = a.node("user-query","你说 older A older A");
  a.node("model-response","answer A").finished = true;
  await h.reconnect(true);
  const c = h.channel;
  await until(() => c.db.get(reviewedId).status === "review");
  assert.equal(c.db.get(reviewedId).confirmedAt,undefined);
  await c.command("select",{url}); await until(() => c.online?.url === url);
  assert.equal(openGeminiTurn(c.state()),undefined);
  assert.equal(reviewableGeminiTurn(c.state()),undefined);
  const saved = new Map();
  const storage = {getItem:k => saved.get(k),setItem:(k,v) => saved.set(k,v),removeItem:k => saved.delete(k)};
  const local = await prepareGeminiMessage(storage,"","older B",c.saved);
  reconcileGeminiTurn(storage,{...c.db.get(interruptedId),request_id:local.request_id});
  const nextB = await prepareGeminiMessage(storage,"","new B",c.saved);
  assert.notEqual(nextB.request_id,local.request_id);
  await c.command("send",{...nextB,selection:url}); await until(() => h.web.ui.clicks === 2);
  h.web.node("user-query","new B"); h.web.node("model-response","B running"); h.web.ui.busy = true; await h.tick();
  await c.command("select",{url:other}); await until(() => c.state().firstCheck?.token);
  assert.equal(reviewableGeminiTurn(c.state()).request_id,reviewedId);
  const token = c.state().firstCheck.token;
  question.text = "你说 different older A";
  await c.command("confirm_first",{request_id:reviewedId,token}); await until(() => c.state().firstCheck?.error);
  assert.equal(c.db.get(reviewedId).confirmedAt,undefined);
  question.text = "你说 older A older A";
  await c.command("find_first",{request_id:reviewedId}); await until(() => c.state().firstCheck?.token);
  await c.command("confirm_first",{request_id:reviewedId,token:c.state().firstCheck.token});
  await until(() => c.db.get(reviewedId).status === "completed" && c.online?.url === other);
  assert.equal(c.db.get(reviewedId).reply,"answer A");
  assert.equal(c.db.get(interruptedId).preview,"partial B");
  assert.equal(c.db.get(nextB.request_id).status,"generating");
  const nextA = await h.send("new A"); await until(() => a.ui.clicks === 2);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[interruptedId,reviewedId,nextB.request_id,nextA]);
});

test("another conversation or profile cannot send, rebind an active turn, or supply its answer", async t => {
  const h = await setup(t); await h.send(); await until(() => h.web.ui.clicks);
  h.web.ui.url = url + "other"; h.refresh(); await until(() => !h.channel.online);
  assert.match((await h.bind()).error, /上一轮/);
  await assert.rejects(h.send("another"));
  assert.equal(h.channel.saved.url, url);
  h.channel.receive(h.channel.child, { type: "final", profile: crypto.randomUUID(), request_id: h.turn().request_id, url, text: "wrong" });
  assert.equal(h.turn().reply, undefined);
  await h.channel.command("open", { request_id: h.turn().request_id }); await until(() => h.channel.online);
  assert.equal(h.web.ui.url, url); assert.equal(h.web.ui.clicks, 1);
});

test("a single identical candidate after a trusted manual send stays in review even if a final footer appears", async t => {
  const h = await setup(t);
  await h.send(); await until(() => h.web.ui.clicks);
  h.web.ui.handlers.keydown({ isTrusted: true, type: "keydown", key: "Enter", target: {} });
  h.web.node("user-query", "same"); h.web.node("model-response", "manual candidate").finished = true;
  await h.tick();
  assert.equal(h.turn().status, "review"); assert.equal(h.turn().manualOnly, true);
  assert.equal(h.turn().confirmedAt, undefined); assert.equal(h.turn().reply, undefined);
});

test("a disconnected bound conversation retains the original draft and never dispatches it on reconnect", async t => {
  const h = await setup(t); h.disconnect();
  const id = "turn-" + crypto.randomUUID();
  await h.channel.command("send", { selection: url, request_id: id, text: "wire prompt", draft: "original draft" });
  assert.equal(h.turn().status, "rejected"); assert.equal(h.turn().draft, "original draft");
  await h.reconnect(true); await h.tick();
  assert.equal(h.turn().request_id, id); assert.equal(h.frames.some(m => m.type === "prepare"), false);
});

test("without message IDs, the unique boundary works in the original document; loss of history keeps the preview", async t => {
  const h = await setup(t);
  h.web.ui.items.forEach(n => n.id = "");
  await h.send(); await until(() => h.web.ui.clicks);
  h.web.node("user-query", "same").id = "";
  const response = h.web.node("model-response", "fragment"); response.id = "";
  response.finished = true; response.footerOnly = true;
  await h.tick(); await h.tick();
  assert.equal(h.turn().status, "page_changed"); assert.equal(h.turn().preview, "fragment");
  assert.equal(h.turn().reply, undefined); // A stationary copy button never certifies completion on its own.
  h.web.ui.items.splice(0, 2); h.web.reload(); h.disconnect(); await h.reconnect(true);
  await until(() => h.turn().detail.includes("历史"));
  assert.equal(h.turn().status, "review"); assert.equal(h.turn().preview, "fragment");
  assert.equal(h.web.ui.clicks, 1);
});

test("a confirmed question with no ID keeps its reply when Gemini unloads earlier questions", async t => {
  const h = await setup(t);
  h.web.node("user-query","second earlier question");
  h.web.node("model-response","second earlier answer").finished = true;
  const id = await h.send("yes"); await until(() => h.channel.db.get(id).clickedAt);
  const user = h.web.node("user-query","yes"); user.id = "";
  await h.tick();
  const sent = h.channel.db.get(id);
  assert.ok(sent.confirmedAt && sent.anchor.userNode.node);
  assert.equal(sent.anchor.index,2);
  h.web.ui.items.splice(0,4);
  const answer = h.web.node("model-response","the live answer");
  h.web.ui.busy = true;
  await h.tick(); assert.equal(h.channel.db.get(id).preview,"the live answer");
  h.web.ui.busy = false; answer.finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(id).reply,"the live answer");
  assert.equal(h.web.ui.clicks,1);
});

test("4.2.3 confirmed records recover from a unique saved predecessor after reload without resending", async t => {
  const h = await setup(t);
  h.web.node("user-query","stable predecessor");
  h.web.node("model-response","older reply").finished = true;
  const id = await h.send("yes"); await until(() => h.channel.db.get(id).clickedAt);
  const user = h.web.node("user-query","yes"); user.id = "";
  await h.tick();
  const sent = h.channel.db.get(id);
  assert.equal(sent.bookmark.count,2);
  assert.ok(sent.confirmedAt && sent.bookmark.lastId);
  h.disconnect();
  const legacy = {...sent,status:"review",detail:"找不到发送前的消息历史",anchor:{id:"",responseId:"",index:2}};
  h.channel.save(legacy);
  h.web.reload(); h.web.ui.items[0].text = "updated earlier question";
  h.web.node("model-response","recovered answer").finished = true;
  await h.reconnect(true);
  await until(() => h.channel.db.get(id).status === "completed");
  const state = h.channel.state();
  const row = geminiTimeline(state,state.binding).find(r => r.turn?.request_id === id);
  assert.equal(row.turn.reply,"recovered answer");
  assert.equal(h.web.ui.clicks,1);
});

test("recovery rejects two successor questions even with the same confirmed prompt and a finished answer", async t => {
  const h = await setup(t);
  const id = await h.send("yes"); await until(() => h.channel.db.get(id).clickedAt);
  h.web.node("user-query","yes").id = ""; await h.tick();
  assert.ok(h.channel.db.get(id).confirmedAt);
  h.disconnect(); h.web.reload();
  h.web.node("user-query","yes").id = "";
  h.web.node("model-response","answer to the later question").finished = true;
  await h.reconnect(true);
  await until(() => h.channel.db.get(id).manualOnly);
  assert.equal(h.channel.db.get(id).reply,undefined);
  assert.equal(h.web.ui.clicks,1);
});

test("refresh reads the presented answer and preserves cached replies when the selected page is still loading", async t => {
  const h = await setup(t);
  const c = h.channel;
  const response = h.web.ui.items[1];
  const presented = {};
  const block = (text, hidden) => ({innerText:text, contains:() => false, getClientRects:() => [{}],
    closest(selector) { return selector.includes("[hidden]") ? (hidden ? {} : null) : presented; }});
  response.querySelectorAll = selector => selector === "message-content" ?
    [block("hidden alternate",true),block("shown on Gemini",false)] : [];
  async function refresh() {
    await c.command("refresh_history",c.saved);
    await until(() => !c.state().readingHistory);
    return c.state();
  }
  assert.deepEqual((await refresh()).webHistory.map(row => row.text),["shown on Gemini"]);
  h.web.ui.items.length = 0;
  const cached = await refresh();
  assert.match(cached.historyError,/尚未显示/);
  assert.deepEqual(cached.webHistory.map(row => row.text),["shown on Gemini"]);
  assert.equal(h.web.ui.clicks,0);
});

test("Bridge opens a dedicated new chat without popup binding and admits it only after the anchored first question has a URL", async t => {
  const h = await setup(t, {multi: true, bind: false});
  const c = h.channel;
  const selecting = await c.command("select", {url: "new"});
  const key = selecting.binding.url;
  assert.match(key, /^new:/); assert.equal(selecting.bound, false);
  await c.command("set_folder", {...selecting.binding, folder:h.dir});
  await until(() => c.online?.url === key);
  const tab = h.pages.get(h.created);
  assert.equal(tab.ui.url, "https://gemini.google.com/app");
  assert.ok(h.isActive(h.created));
  h.activateTab(h.tabId); // The user selected another Chrome tab after opening the draft.
  h.needsActiveTab = true;
  await h.send("first"); await until(() => tab.ui.clicks === 1);
  assert.ok(h.isActive(h.created)); assert.ok(!h.focusedWindow);
  tab.node("user-query", "first");
  await h.tick();
  assert.equal(c.state().conversations.length, 0); assert.ok(!h.turn().confirmedAt);
  tab.ui.url = url + "-fresh"; tab.ui.title = "Test conversation - Gemini";
  await h.tick(); await until(() => c.online?.url === tab.ui.url);
  assert.equal(h.turn().conversation, tab.ui.url); assert.ok(h.turn().confirmedAt);
  assert.equal(c.state().drafts.length, 0);
  assert.equal(c.state().conversations[0].folder, h.dir);
  assert.deepEqual(c.state().conversations.map(x => x.title), ["Test conversation"]);
  assert.ok(c.state().conversations[0].lastUsedAt > 0);
  tab.node("model-response", "first answer").finished = true;
  await h.tick(); assert.equal(h.turn().reply, "first answer");
  assert.equal(h.web.ui.clicks, 0);
  await h.reconnect(true); assert.equal(h.channel.saved.url, tab.ui.url);
});

test("repeated New reuses the same blank page and never reuses a draft with a recorded turn", async t => {
  const h = await setup(t, {multi:true});
  const c = h.channel;
  const {binding:first} = await c.command("select", {url:"new"});
  const again = await c.command("select", {url:"new", emptyDraft:first});
  assert.equal(again.binding.url, first.url);
  await until(() => c.online?.url === first.url);
  const pings = h.frames.filter(f => f.type === "ping").length;
  assert.equal((await c.command("select", {url:"new", emptyDraft:first})).drafts.length, 1);
  assert.equal(h.frames.filter(f => f.type === "ping").length, pings);
  assert.equal(h.pages.size, 1);
  const id = await h.send("keep my first turn");
  await until(() => h.turn().clickedAt);
  const next = await c.command("select", {url:"new", emptyDraft:first});
  assert.notEqual(next.binding.url, first.url);
  assert.deepEqual(savedGeminiDrafts(next, () => ({})), [{url:first.url, title:"keep my first turn"}]);
  assert.equal(c.db.get(id).conversation, first.url);
  assert.equal(h.frames.filter(f => f.type === "prepare").length, 1);
});

test("the picker hides legacy empty placeholders and retains typed drafts and uncertain sends for the catalog profile", () => {
  const state = {catalogProfile:profile, drafts:[
    ...Array.from({length:40}, (_, i) => ({url:"new:" + i})),
    {url:"typed"}, {url:"in-flight", requestId:"r"}, {url:"local-request"}
  ]};
  const drafts = savedGeminiDrafts(state, (p, key) => {
    assert.equal(p, profile);
    return {text:key === "typed" ? "draft\ntext" : "", request:key === "local-request" ? "id" : null};
  });
  assert.deepEqual(drafts.map(d => d.url), ["typed", "in-flight", "local-request"]);
  assert.equal(drafts[0].title, "draft text");
});

test("the sidebar finds a reviewed draft with no linked chats by its title, ID, local date and project folder", () => {
  const createdAt = new Date(2026, 11, 11, 15).getTime();
  const state = {catalogProfile:profile, conversations:[], drafts:[{url:"new:empty"},{url:"new:pending",title:"Ray trace", requestId:"r"}],
    turns:[{profile, conversation:"new:pending", status:"review", project:"ray", createdAt},
      {profile:"other", conversation:"new:pending", project:"wrong", status:"completed"}]};
  const chats = geminiSidebarChats(state, () => ({}));
  assert.equal(chats.length, 1);
  assert.equal(chats[0].draftStatus, "review");
  const folders = {ray:"D:/work/Optics"};
  assert.deepEqual(filterGeminiChats(chats, "TRACE optics 2026-12-11 pending", folders), chats);
  assert.deepEqual(filterGeminiChats(chats, "wrong", folders), []);
  assert.equal(geminiFolderGroups(chats, folders)[0].path, folders.ray);
  state.drafts = [];
  state.conversations = [{url,title:"Ray trace"}];
  assert.deepEqual(geminiSidebarChats(state, () => ({})), state.conversations);
});

test("Bridge discovers open and sidebar chats in its account and imports only the selected, verified page", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const c = h.channel;
  const other = url + "-sidebar";
  const hidden = url + "-removed";
  c.db.touch(profile,hidden,"Removed");
  c.db.forget(profile,hidden);
  h.web.ui.title = "Open chat - Gemini";
  h.web.ui.sidebarLinks = [other,other,hidden,"https://example.org/app/chat","https://gemini.google.com/u/1/app/other",url + "?authuser=2"]
    .map(href => ({href, innerText:"Sidebar title", closest:() => null}));
  const discover = () => c.command("discover");
  assert.equal((await discover()).webChats.loading, true);
  await until(() => !c.state().webChats.loading);
  assert.deepEqual(c.state().webChats.chats, [{url:other,title:"Sidebar title"},{url,title:"Open chat"}]);
  assert.deepEqual(c.db.list(profile), []);
  assert.ok(!c.saved);
  await assert.rejects(c.command("select", {url:other,importProfile:"other"}), /未关联/);
  await assert.rejects(c.command("select", {url:hidden,importProfile:profile}), /未关联/);
  const oldTab = h.createPage(other);
  oldTab.ui.draft = "existing draft";
  await c.command("select", {url:other,importProfile:profile});
  await until(() => c.state().attention === "page");
  assert.equal(c.db.known(profile,other), false);
  assert.ok(!c.db.getBinding());
  assert.equal(oldTab.ui.draft, "existing draft");
  assert.deepEqual(c.state().webHistory.map(h => [h.query,h.text]), [["earlier","previous"]]);
  assert.equal(c.state().bound,false);
  oldTab.ui.draft = "";
  await c.command("select", {url:other});
  await until(() => c.online?.url === other);
  assert.deepEqual(c.db.list(profile).map(chat => [chat.url,chat.title]), [[other,"Sidebar title"]]);
  assert.deepEqual(c.db.getBinding(), {profile,url:other});
  assert.deepEqual(c.state().webHistory.map(h => [h.query,h.text]), [["earlier","previous"]]);
  await c.command("select", {url:"new"});
  assert.deepEqual(c.state().webHistory, []);
  assert.equal(c.state().webChats.chats.some(chat => chat.url === other), false);
  assert.equal(h.frames.some(f => ["prepare","click_granted"].includes(f.type)), false);
});

test("a catalog refresh batches title changes without reviving, importing or reordering chats",async t=>{
  const {channel:{db}}=await setup(t,{bind:false});
  const old=url+"-old",hidden=url+"-hidden",remote=url+"-new";
  db.touch(profile,url,"current",20);
  db.touch(profile,old,"old",10);
  db.touch(profile,hidden,"hidden",5);
  db.touch("elsewhere",old,"other",2);
  db.forget(profile,hidden);
  const rows=[{url:old,title:"renamed"},{url:hidden,title:"unexpected"},{url,title:""},{url:remote,title:"new"}];
  for(let i=0;i<2;i++) assert.deepEqual(db.syncCatalog(profile,rows),[rows[3]]);
  assert.deepEqual(db.list(profile).map(c=>[c.title,c.lastUsedAt]),[["current",20],["renamed",10]]);
  assert.equal(db.list("elsewhere")[0].title,"other");
  assert.ok(!db.known(profile,remote));
  db.unhide(profile,hidden);
  assert.equal(db.list(profile).at(-1).title,"hidden");
  assert.throws(()=>db.syncCatalog(profile,[{url:old,title:"rollback"},{url,title:Symbol("invalid")}]));
  assert.equal(db.list(profile).find(c=>c.url===old).title,"renamed");
});

test("sidebar folder lookup uses the full saved history for each linked chat and excludes removed chats and other profiles", async t => {
  const h = await setup(t);
  const c = h.channel;
  const dir = path.join(h.dir, "RaySimGPU");
  await fs.mkdir(dir);
  await c.relay.projects.register({id:"ray", rootDir:dir});
  c.db.save({profile, conversation:url, project:"ray", request_id:"old", status:"completed"});
  for (let i = 0; i < 12; i++) c.db.save({profile, conversation:url, request_id:"plain-" + i, status:"completed"});
  c.db.touch(profile, url + "-unassigned", "Other chat");
  c.db.touch("another-profile", url, "Other account");
  c.db.save({profile:"another-profile", conversation:url, project:"wrong", request_id:"other", status:"completed"});
  h.disconnect(); await h.reconnect(true);
  const state = await h.channel.command("status");
  const groups = geminiFolderGroups(state.conversations, state.projectFolders);
  assert.deepEqual(groups.find(g => g.path === dir).chats.map(c => c.url), [url]);
  assert.deepEqual(groups.find(g => g.name === "未关联目录").chats.map(c => c.url), [url + "-unassigned"]);
  const sameFolder = geminiFolderGroups([{folder:"D:\\Work\\RaySimGPU\\"}, {project:"ray"}], {ray:"d:/work/raysimgpu"});
  assert.equal(sameFolder.length, 1);
  assert.equal(sameFolder[0].chats.length, 2);
  await assert.rejects(h.channel.command("set_folder", {profile,url:url + "-unassigned",folder:h.dir}), /已经变化/);
  const assigned = await h.channel.command("set_folder", {profile,url,folder:h.dir});
  assert.deepEqual(geminiFolderGroups(assigned.conversations, assigned.projectFolders).find(g => g.path === h.dir).chats.map(c => c.url), [url]);
  h.disconnect(); await h.reconnect(true);
  assert.equal(h.channel.state().conversations.find(c => c.url === url).folder, h.dir);
  await h.channel.command("forget", {profile,url});
  assert.deepEqual((await h.channel.command("status")).conversations.map(c => c.url), [url + "-unassigned"]);
});

test("a decorated Gemini landing keeps the selected tab and its draft, and only becomes ready after the draft is removed", async t => {
  const h = await setup(t, {multi:true, bind:false});
  assert.equal(h.channel.state().error || "", "");
  const {binding} = await h.channel.command("select", {url:"new"});
  await until(() => h.channel.online?.url === binding.url);
  const id = h.created, tab = h.pages.get(id);
  tab.ui.url = "https://gemini.google.com/app/?hl=zh-CN#chat";
  tab.ui.draft = "keep this in Chrome";
  h.refresh(id);
  await until(() => h.channel.state().error?.includes("已有草稿"));
  assert.equal(h.channel.state().bound, false);
  await h.channel.command("attend");
  assert.equal(h.focus, id);
  assert.equal(h.pages.size, 1);
  assert.equal(tab.ui.draft, "keep this in Chrome");
  tab.ui.draft = "";
  await h.channel.command("select", {url:binding.url});
  await until(() => h.channel.online?.url === binding.url);
  assert.equal(h.frames.some(m => m.type === "prepare" || m.type === "click_granted"), false);
  for (const different of ["/u/1/app", "/app?authuser=1", "/app/other"]) {
    tab.ui.url = "https://gemini.google.com" + different;
    await h.channel.command("select", {url:binding.url});
    await until(() => !h.channel.online && h.channel.nonce === null);
    assert.match(h.channel.state().error, /账号或对话不符/);
  }
  assert.equal(tab.ui.clicks, 0);
  assert.equal(h.web.ui.clicks, 0);
});

test("a posted question with a new Gemini alert reports the delay and keeps watching the same turn", async t => {
  const h = await setup(t, {multi:true, bind:false});
  await h.channel.command("select", {url:"new"});
  await until(() => h.channel.online);
  const tab = h.pages.get(h.created);
  const banner = {innerText:"Something went wrong", getClientRects:() => [{width:10,height:10}], closest:() => null};
  tab.ui.notices = [banner];
  const id = await h.send("check");
  await until(() => tab.ui.clicks === 1);
  tab.node("user-query", "check");
  await h.tick();
  assert.equal(h.channel.db.get(id).status, "click_intent");
  banner.innerText = "已达到今天的用量上限";
  await h.tick();
  assert.match(h.channel.db.get(id).detail, /用量限制/);
  assert.equal(h.channel.state().conversations.length, 0);
  tab.ui.url = url + "-continued";
  await h.tick();
  assert.equal(h.channel.db.get(id).status, "page_changed");
  assert.ok(h.channel.db.get(id).confirmedAt);
  tab.ui.notices = [];
  await h.tick();
  assert.equal(h.channel.db.get(id).status, "sent");
  tab.node("model-response", "继续回答").finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(id).reply, "继续回答");
  assert.equal(tab.ui.clicks, 1);
});

test("a preselected ACBridge Web chip is preserved through a single granted click on the enclosing composer's send button", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const {binding} = await h.channel.command("select", {url:"new"});
  await until(() => h.channel.online?.url === binding.url);
  const tab = h.pages.get(h.created);
  const prefix = "@ACBridge Web";
  tab.ui.draft = prefix;
  const chip = {textContent:prefix, parentElement:tab.input};
  tab.input.chip = chip;
  const prompt = prefix + " 只回复编号 42";
  const button = {getClientRects:() => [{width:36,height:36}], getAttribute:() => null, click() {
    assert.equal(tab.ui.draft, prompt);
    assert.equal(tab.input.chip, chip);
    assert.equal(h.recordAtGrant.status, "click_intent");
    tab.ui.clicks++;
    tab.ui.draft = "";
  }};
  const outer = {contains:el => el === tab.input, querySelectorAll:s => s.includes('button[aria-label="发送"]') ? [button] : []};
  tab.input.controls = {contains:el => el === tab.input, querySelectorAll:() => [], parentElement:{closest:() => outer}};
  await h.channel.command("select", {url:binding.url});
  await until(() => h.channel.online?.url === binding.url);
  const id = await h.send(prompt);
  await until(() => tab.ui.clicks === 1);
  tab.ui.url = url + "-42";
  tab.node("user-query", prompt);
  tab.node("model-response", "42").finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(id).reply, "42");
  assert.equal(h.frames.filter(f => f.type === "click_granted").length, 1);
  assert.equal(h.web.ui.clicks, 0);
});

test("the bare app prefix only accepts addressed tasks and never absorbs other drafts", async () => {
  const page = pageFixture();
  const marker = "@ACBridge Web";
  page.ui.draft = marker;
  const prepare = text => page.call({op:"prepare", url, turn:{url, request_id:"prefill", text}});
  assert.match((await prepare("普通问题")).error, /提及应用/);
  assert.equal(page.ui.draft, marker);
  for (const draft of [marker + " 我未发的任务", "@Another app"]) {
    page.ui.draft = draft;
    assert.match((await prepare(marker + " new")).error, /已有草稿/);
    assert.equal(page.ui.draft, draft);
  }
  page.ui.draft = marker;
  const {bookmark} = await prepare(marker + " new");
  assert.ok(bookmark);
  assert.equal(page.ui.draft, marker + " new");
  assert.equal(page.ui.clicks, 0);
});

test("a disabled button preserves the typed task and never falls through to a different button", async () => {
  const page = pageFixture();
  const disabled = {getClientRects:() => [{width:30,height:30}], disabled:true, getAttribute:() => null};
  page.input.controls = {querySelectorAll:() => [disabled], parentElement:{closest() { assert.fail("searched outside a disabled send area"); }}};
  const turn = {url, request_id:"blocked", text:"keep my task"};
  const result = await page.call({op:"prepare", url, turn});
  assert.match(result.error, /任务文字已填入.*发送按钮仍不可用.*尚未点击/);
  assert.equal(result.attention, "page");
  assert.equal(result.bookmark, undefined);
  assert.equal(page.ui.draft, turn.text);
  assert.equal(page.ui.clicks, 0);
});

test("the transcript keeps both identical questions and their own replies through pending, refresh and restart", async t => {
  const h = await setup(t,{multi:true});
  const read = () => {
    const state = h.channel.state();
    return geminiTimeline(state,state.binding).map(({turn,web}) => [turn?.prompt || web?.query, turn?.reply || web?.text || ""]);
  };
  const expected = [["earlier","previous"]];
  for (const answer of ["first answer","second answer"]) {
    const id = await h.send("same question");
    await until(() => h.channel.db.get(id).clickedAt);
    assert.deepEqual(read(),[...expected, ["same question",""]]);
    h.web.node("user-query","same question");
    h.web.node("model-response",answer).finished = true;
    await h.tick();
    await until(() => h.channel.db.get(id).status === "completed");
    expected.push(["same question",answer]);
    assert.deepEqual(read(),expected);
  }
  h.web.ui.draft = "keep this draft";
  h.web.node("user-query","asked in Chrome");
  h.web.node("model-response","read from Chrome").finished = true;
  await h.channel.command("refresh_history",h.channel.saved);
  await until(() => !h.channel.state().readingHistory);
  expected.push(["asked in Chrome","read from Chrome"]);
  assert.deepEqual(read(),expected);
  assert.equal(h.web.ui.draft,"keep this draft");
  assert.equal(h.web.ui.clicks,2);
  const document = {createElement(tag) {
    return {tag, ownerDocument:document, children:[], append(...nodes) { this.children.push(...nodes); }};
  }};
  const transcript = document.createElement("main");
  appendGeminiTurns(transcript,geminiTimeline(h.channel.state(),h.channel.saved),{});
  assert.deepEqual(transcript.children.map(row => row.tag),expected.map(() => "article"));
  assert.deepEqual(transcript.children.map(row => row.children.filter(child => child.tag === "div").map(child => child.textContent)),expected);
  h.disconnect();
  assert.deepEqual(read(),expected);
  await h.reconnect(true,false);
  await until(() => h.channel.nonce === null);
  assert.deepEqual(read(),expected);
  assert.equal(h.channel.online,null);
  await h.channel.command("select",{url:"new"});
  assert.deepEqual(read(),[]);
});

test("older webpage rounds prepend in order and a changed boundary cannot splice in shifted answers", async t => {
  const h = await setup(t);
  const c = h.channel;
  for (let i = 0; i < 18; i++) {
    h.web.node("user-query","same");
    h.web.node("model-response","answer " + i).finished = true;
  }
  async function read(earlier) {
    await c.command("refresh_history",{...c.saved,earlier});
    await until(() => !c.state().readingHistory);
    return c.state();
  }
  let state = await read(false);
  assert.equal(state.webHistory.length,8);
  assert.equal(state.hasEarlierHistory,true);
  state = await read(true);
  assert.deepEqual(state.webHistory.map(row => row.text),Array.from({length:16},(_,i) => "answer " + (i+2)));
  const removed = h.web.ui.items.splice(0,2);
  state = await read(true);
  assert.match(state.historyError,/历史位置已变化/);
  assert.equal(state.webHistory.length,16);
  h.web.ui.items.unshift(...removed);
  state = await read(true);
  assert.equal(state.webHistory.length,19);
  assert.equal(state.webHistory[0].text,"previous");
  assert.equal(state.hasEarlierHistory,false);
  assert.equal(h.web.ui.clicks,0);
});

test("two chats send identical prompts once, recover together and receive their own final replies in reverse order", async t => {
  const h = await setup(t, {multi: true});
  const other = url + "-other";
  h.channel.db.touch(profile, other, "Other chat");
  const id = await h.send("A"); await until(() => h.web.ui.clicks === 1);
  h.web.node("user-query", "A"); const answer = h.web.node("model-response", "partial");
  h.web.ui.busy = true; await h.tick(); assert.equal(h.turn().status, "generating");
  const selection = await h.channel.command("select", {url: other});
  assert.equal(selection.bound, false);
  await until(() => h.channel.online?.url === other);
  assert.equal(h.pages.get(h.created).ui.url, other);
  const b = h.pages.get(h.created);
  const second = await h.send("A"); await until(() => b.ui.clicks === 1);
  b.node("user-query", "A"); const answerB = b.node("model-response", "partial B");
  b.ui.busy = true; await h.tick();
  assert.equal(h.channel.db.get(second).status, "generating");
  await assert.rejects(h.send("another"), /上一轮/);
  h.disconnect(); await h.reconnect(true);
  assert.equal(h.channel.saved.url, other);
  await until(() => [id, second].every(key => h.channel.db.get(key).status === "generating"));
  const notices = geminiHeaderNotices({...h.channel.state(), binding:{profile, url:"new:another"}});
  assert.deepEqual(notices.map(n => n.turn.request_id), [id, second]);
  answerB.text = "answer B"; answerB.finished = true; b.ui.busy = false;
  await h.tick(); assert.equal(h.channel.db.get(second).reply, "answer B");
  assert.equal(h.channel.db.get(id).status, "generating");
  assert.equal(openGeminiTurn(h.channel.state()), undefined);
  answer.text = "answer A"; answer.finished = true; h.web.ui.busy = false;
  await h.tick(); assert.equal(h.channel.db.get(id).reply, "answer A");
  assert.deepEqual(h.channel.db.scoped(h.channel.saved).map(t => t.reply), ["answer B"]);
  assert.equal(geminiReplyView(h.channel.state(), h.channel.saved).focus.reply, "answer B");
  assert.equal(h.web.ui.clicks, 1); assert.equal(b.ui.clicks, 1);
  assert.deepEqual(h.frames.filter(m => m.type === "click_granted").map(m => m.request_id), [id, second]);
  await assert.rejects(h.channel.command("send", {selection: url, request_id: "turn-" + crypto.randomUUID(), text: "stale"}), /已变化/);
  await h.channel.command("select", {url}); await until(() => h.channel.online?.url === url);
  assert.equal(h.focus, undefined); assert.equal(h.background, true);
  assert.equal(h.channel.db.scoped(h.channel.saved)[0].reply, "answer A");
});

test("two chats keep independent titles and replies when older history changes before confirming a send", async t => {
  const h = await setup(t,{multi:true});
  h.web.ui.title = "Alpha";
  h.web.node("user-query","previous question");
  h.web.node("model-response","previous answer").finished = true;
  const a = await h.send("same question");
  await until(() => h.channel.db.get(a).clickedAt);
  const other = url + "-beta";
  const beta = h.createPage(other,"Beta");
  h.channel.db.touch(profile,other,"Beta");
  await h.channel.command("select",{url:other}); await until(() => h.channel.online?.url === other);
  const b = await h.send("same question");
  await until(() => h.channel.db.get(b).clickedAt);
  beta.node("user-query","same question");
  beta.node("model-response","B only").finished = true;
  h.web.ui.items.splice(0,2);
  h.web.node("user-query","same question").id = "alpha-question";
  const alphaAnswer = h.web.node("model-response","A only");
  h.web.ui.busy = true;
  await h.tick();
  assert.equal(h.channel.db.get(b).reply,"B only");
  assert.equal(h.channel.db.get(a).status,"generating");
  assert.equal(h.channel.db.get(a).anchor.index,2);
  h.disconnect(); await h.reconnect(true);
  h.web.ui.busy = false; alphaAnswer.finished = true;
  await h.tick();
  assert.equal(h.channel.db.get(a).reply,"A only");
  assert.equal(h.channel.saved.url,other);
  for (const [chat,title,reply] of [[url,"Alpha","A only"],[other,"Beta","B only"]]) {
    await h.channel.command("select",{url:chat}); await until(() => h.channel.online?.url === chat);
    const state = h.channel.state();
    assert.equal(state.conversations.find(c => c.url === chat).title,title);
    assert.deepEqual(geminiTimeline(state,state.binding).filter(row => row.turn).map(row => row.turn.reply),[reply]);
  }
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[a,b]);
  assert.deepEqual([h.web.ui.clicks,beta.ui.clicks],[1,1]);
});

test("a click interrupted before confirmation can only be claimed in its own chat after fresh proof of the unique successor", async t => {
  const h = await setup(t,{multi:true});
  const id = await h.send("identical prompt");
  await until(() => h.channel.db.get(id).clickedAt);
  h.disconnect(); h.web.reload();
  const candidate = h.web.node("user-query","identical prompt");
  h.web.node("model-response","A original answer").finished = true;
  const other = url + "-beta";
  const b = h.createPage(other,"Beta");
  b.node("user-query","identical prompt"); b.node("model-response","wrong chat").finished = true;
  await h.reconnect(true);
  await until(() => h.channel.db.get(id).status === "review");
  const c = h.channel;
  c.db.touch(profile,other,"Beta");
  await c.command("select",{url:other}); await until(() => c.online?.url === other);
  assert.equal(c.state().checkSuccessorId,undefined);
  await assert.rejects(c.command("find_first",{request_id:id}),/原来的待核对/);
  await c.command("select",{url}); await until(() => c.online?.url === url);
  assert.equal(c.state().checkSuccessorId,id);
  async function find() {
    await c.command("find_first",{request_id:id}); await until(() => !c.state().firstCheck.loading);
    return c.state().firstCheck;
  }
  const extra = h.web.node("user-query","identical prompt");
  assert.ok((await find()).error);
  h.web.ui.items.splice(h.web.ui.items.indexOf(extra),1);
  candidate.text = "changed prompt";
  assert.ok((await find()).error);
  candidate.text = "identical prompt";
  const first = await find();
  assert.equal(first.canonical,url);
  assert.equal(c.db.get(id).confirmedAt,undefined);
  h.web.reload();
  await c.command("confirm_first",{request_id:id,token:first.token});
  await until(() => c.state().firstCheck?.error);
  const fresh = await find();
  await c.command("confirm_first",{request_id:id,token:fresh.token});
  await until(() => c.db.get(id).status === "completed");
  assert.equal(c.db.get(id).reply,"A original answer");
  assert.equal(c.db.get(id).anchor.index,1);
  assert.equal(c.db.get(id).newKey,undefined);
  assert.deepEqual([h.web.ui.clicks,b.ui.clicks],[1,0]);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),[id]);
});

test("concurrent first replies promote their own draft URLs while the selected chat stays selected", async t => {
  const h = await setup(t, {multi:true, bind:false});
  const fresh = async () => {
    const {binding} = await h.channel.command("select", {url:"new"});
    await until(() => h.channel.online?.url === binding.url);
    const page = h.pages.get(h.created);
    const id = await h.send("same first question");
    await until(() => h.channel.db.get(id).clickedAt);
    return {id, page, binding};
  };
  const a = await fresh();
  const b = await fresh();
  for (const [turn, suffix] of [[a, "A"], [b, "B"]]) {
    turn.page.ui.url = url + suffix;
    turn.page.node("user-query", "same first question");
    turn.page.node("model-response", "answer " + suffix).finished = true;
    await h.tick();
    const saved = h.channel.db.get(turn.id);
    assert.equal(saved.conversation, url + suffix);
    assert.equal(saved.newKey, turn.binding.url);
    assert.equal(saved.reply, "answer " + suffix);
    assert.equal(turn.page.ui.clicks, 1);
    assert.equal(h.channel.saved.url, turn === a ? b.binding.url : url + "B");
  }
  assert.deepEqual(h.channel.db.drafts(profile), []);
});

test("three fresh chats that suspend when inactive can stream together without attending any Chrome window", async t => {
  const h = await setup(t,{multi:true,bind:false});
  h.needsActiveTab = true;
  async function start(label) {
    const {binding} = await h.channel.command("select",{url:"new"});
    await until(() => h.channel.online?.url === binding.url);
    const tabId = h.created, page = h.pages.get(tabId);
    const id = await h.send("same prompt");
    await until(() => h.channel.db.get(id).clickedAt);
    page.ui.url = url + "-" + label;
    page.node("user-query","same prompt");
    page.ui.busy = true;
    const answer = page.node("model-response",label + " preview");
    await h.tick(); assert.equal(h.channel.db.get(id).status,"generating");
    return {id,tabId,page,answer};
  }
  const a = await start("A"), b = await start("B"), c = await start("C");
  const turns = [a,b,c];
  assert.equal(new Set(turns.map(t => h.windowOf(t.tabId))).size,3);
  assert.ok(turns.every(t => h.isActive(t.tabId)));
  for (const turn of turns) turn.answer.text += " continued";
  await h.tick();
  for (const turn of turns) assert.equal(h.channel.db.get(turn.id).preview,turn.answer.text);
  for (const turn of [b,c,a]) {
    turn.page.ui.busy = false; turn.answer.finished = true;
    await h.tick();
    assert.equal(h.channel.db.get(turn.id).reply,turn.answer.text);
    assert.equal(turn.page.ui.clicks,1);
  }
  assert.equal(h.channel.saved.url,c.page.ui.url);
  assert.deepEqual(h.frames.filter(f => f.type === "click_granted").map(f => f.request_id),turns.map(t => t.id));
  assert.ok(!h.focusedWindow);
});

test("a failed fresh chat never adopts a known URL or sends to the previous tab, and preserves its draft", async t => {
  const h = await setup(t, {multi: true});
  await h.channel.command("select", {url: "new"}); await until(() => h.channel.online);
  const key = h.channel.saved.url; const tab = h.pages.get(h.created);
  const id = await h.send("keep this"); await until(() => tab.ui.clicks === 1);
  tab.node("user-query", "keep this"); tab.ui.url = url;
  tab.node("model-response", "wrong").finished = true;
  await h.tick();
  assert.equal(h.turn().status, "review"); assert.equal(h.turn().reply, undefined);
  assert.equal(h.channel.saved.url, key); assert.equal(h.channel.db.get(id).draft, "keep this");
  assert.deepEqual(h.channel.state().conversations.map(c => c.url), [url]);
  assert.equal(h.web.ui.clicks, 0);
});

test("switching before a first response binds the new URL to its own request without replacing the selected chat", async t => {
  const h = await setup(t, {multi: true});
  await h.channel.command("select", {url: "new"}); await until(() => h.channel.online);
  const tab = h.pages.get(h.created);
  const id = await h.send("from fresh"); await until(() => tab.ui.clicks === 1);
  await h.channel.command("select", {url}); await until(() => h.channel.online?.url === url);
  tab.ui.url = url + "-background"; tab.node("user-query", "from fresh");
  tab.node("model-response", "background answer").finished = true;
  await h.tick();
  assert.equal(h.channel.saved.url, url);
  assert.equal(h.channel.db.get(id).conversation, tab.ui.url);
  assert.equal(h.channel.db.get(id).reply, "background answer");
  assert.deepEqual(h.channel.db.scoped(h.channel.saved), []);
});

test("a new dedicated URL with a different first question stays a draft", async t => {
  const h = await setup(t, {multi: true, bind: false});
  await h.channel.command("select", {url: "new"}); await until(() => h.channel.online);
  const tab = h.pages.get(h.created);
  await h.send("expected"); await until(() => tab.ui.clicks === 1);
  tab.ui.url = url + "-other"; tab.node("user-query", "different"); tab.node("model-response", "unrelated").finished = true;
  await h.tick();
  assert.equal(h.turn().manualOnly, true);
  assert.equal(h.turn().reply, undefined);
  assert.equal(h.turn().draft, "expected");
  assert.equal(h.channel.state().conversations.length, 0);
});

test("attending a lost provisional tab reports the failure and never opens a replacement after a click", async t => {
  const h = await setup(t, {multi: true});
  await h.channel.command("select", {url: "new"});
  await until(() => h.channel.online);
  const tab = h.pages.get(h.created);
  await h.send("keep this turn");
  await until(() => tab.ui.clicks === 1);
  h.pages.delete(h.created);
  await assert.rejects(h.channel.command("attend"), /无法定位或打开原页面/);
  assert.equal(h.pages.size, 0);
  assert.equal(h.web.ui.clicks, 0);
  assert.equal(tab.ui.clicks, 1);
});

test("reselecting a clicked draft after restart never marks a replacement tab ready", async t => {
  const h = await setup(t, {multi: true});
  const {binding} = await h.channel.command("select", {url: "new"});
  await until(() => h.channel.online?.url === binding.url);
  const tab = h.pages.get(h.created);
  const id = await h.send("first question");
  await until(() => tab.ui.clicks === 1);
  h.pages.delete(h.created);
  await h.channel.command("select", {url});
  await until(() => h.channel.online?.url === url);
  h.disconnect();
  await h.reconnect(true);
  await h.channel.command("select", {url: binding.url});
  await until(() => h.channel.nonce === null);
  const state = await h.channel.command("status");
  assert.equal(state.bound, false);
  assert.match(state.error, /发送状态待核对/);
  assert.equal(state.selectionNeedsReview, true);
  assert.equal(geminiHeaderNotice(state)?.turn.request_id, id);
  assert.equal(geminiReplyView(state, state.binding).showPageAction, false);
  assert.ok(state.drafts.some(d => d.url === binding.url));
  assert.equal(h.channel.db.get(id).draft, "first question");
  assert.equal(h.pages.size, 0);
  assert.equal(h.web.ui.clicks, 0);
  assert.equal(tab.ui.clicks, 1);
  await assert.rejects(h.send("first question"), /上一轮/);
  assert.equal(h.frames.filter(f => f.type === "click_granted").length, 1);
});

test("unprefixed project chat starts no Codex job; a Gemini tool call attaches one deduplicated receipt to its own turn", async t => {
  const h = await setup(t);
  const service = new JobService(h.dir, {autoStart:false});
  await service.projects.register({id:"ray", rootDir:h.dir});
  await service.store.updateSettings({activeController:"gemini"});
  const server = createWebMcpServer({jobService:service, principal:{id:"web", allowedProjects:["ray"]}});
  const client = new Client({name:"gemini-controller-test", version:"1"});
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(left); await client.connect(right);
  t.after(async () => { await client.close(); await server.close(); });
  const values = new Map();
  const drafts = {getItem:k => values.get(k), setItem:(k,v) => values.set(k,v), removeItem:k => values.delete(k)};
  async function send(raw) {
    const message = await prepareGeminiMessage(drafts, "ray", raw);
    await h.channel.command("send", {selection:url, ...message});
    await until(() => h.turn().clickedAt);
    assert.equal(h.turn().draft, raw);
    assert.doesNotMatch(h.turn().prompt, /@ACBridge Web/);
    assert.equal(h.turn().optionalDispatch, true);
    h.web.node("user-query", message.text);
    return message;
  }
  async function answer(message, reply) {
    h.web.node("model-response", reply).finished = true;
    await h.tick(); await until(() => h.turn().status === "completed");
    assert.equal(h.turn().reply, reply);
    finishManualTurn(drafts, message.request_id);
  }
  await answer(await send("解释功率求和，只讨论"), "可以直接分析。");
  assert.deepEqual(await service.readJobs(), []);
  const delegated = await send("查一下项目中实际采用的求和公式");
  assert.deepEqual(await service.readJobs(), []);
  assert.ok(delegated.text.startsWith("查一下项目中实际采用的求和公式\n\nACBridge "));
  assert.doesNotMatch(delegated.text, /你是项目主控|能直接回答|同一执行重试/);
  const args = {...JSON.parse(delegated.text.split("\n\nACBridge ")[1]), goal:"检查实现中的求和公式"};
  const submit = () => client.callTool({name:"submit_task", arguments:args});
  const original = await submit(), retry = await submit();
  assert.ok(!original.isError && !retry.isError);
  assert.equal(retry.structuredContent.deduplicated, true);
  assert.equal(retry.structuredContent.job_id, original.structuredContent.job_id);
  await answer(delegated, "已交给 Codex 核查。");
  const turns = (await h.channel.command("status")).turns;
  assert.equal(turns[0].receipt, undefined);
  assert.equal(turns[1].receipt.job_id, original.structuredContent.job_id);
  assert.equal((await service.readJobs()).length, 1);
});

test("explicit new and resumed dispatches reach the extension once each and keep separate Gemini replies", async t => {
  const h = await setup(t);
  const values = new Map();
  const storage = {getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const binding = {profile,url};
  const reservations = [];
  for (const target of [{mode:"new"}, {mode:"resume",resume_session_id:"thread-selected"}]) {
    const msg = await prepareGeminiMessage(storage,"ray","检查项目",binding,target,async choice=>reservations.push(choice));
    await h.channel.command("send", {selection:url, ...msg});
    await until(()=>h.channel.db.get(msg.request_id)?.clickedAt);
    const turn = h.channel.db.get(msg.request_id);
    assert.equal(turn.prompt,msg.text);
    assert.ok(turn.prompt.startsWith("@ACBridge Web 检查项目"));
    assert.equal(turn.draft,"检查项目");
    assert.equal(turn.dispatchKey,reservations.at(-1).dispatch_key);
    assert.equal(JSON.parse(turn.prompt.split("\n\nACBridge ")[1]).resume_session_id,target.resume_session_id);
    h.web.node("user-query",msg.text);
    h.web.node("model-response","reply-"+target.mode).finished=true;
    await h.tick();
    await until(()=>h.channel.db.get(msg.request_id)?.status==="completed");
    finishManualTurn(storage,msg.request_id,binding);
  }
  assert.equal(h.web.ui.clicks,2);
  assert.deepEqual(reservations.map(r=>h.channel.db.get(r.request_id).reply),["reply-new","reply-resume"]);
});

test("plain-text dispatch retains the exact resume reservation and cannot silently replace an addressed draft", async t=>{
  const h=await setup(t);
  const values=new Map(), reservations=[];
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const binding={profile,url};
  const choice={mode:"resume",resume_session_id:"selected-thread"};
  const send=(task,autoMention)=>prepareGeminiMessage(storage,"bridge-smoke",task,binding,
    {...choice,autoMention},async args=>reservations.push(args));
  const first=await send("只读检查",true);
  await assert.rejects(send("只读检查",false),/核对网页/);
  assert.equal(reservations.length,1);
  finishManualTurn(storage,first.request_id,binding);
  const msg=await send("只读检查",false);
  assert.ok(msg.text.startsWith("只读检查"));
  assert.doesNotMatch(msg.text,/@ACBridge Web/);
  assert.match(msg.text,/ACBridge Web 的 submit_task.*get_task_status.*get_task_result/);
  assert.equal(msg.optionalDispatch,false);
  const expected={request_id:msg.request_id,dispatch_key:msg.dispatchKey,resume_session_id:"selected-thread"};
  assert.deepEqual(reservations.at(-1),{mode:"resume",...expected});
  assert.deepEqual(JSON.parse(msg.text.split("\n\nACBridge ")[1]),{project_id:"bridge-smoke",...expected});
  await h.channel.command("send",{...msg,selection:url});
  await until(()=>h.turn().clickedAt);
  h.web.node("user-query",msg.text);
  h.web.node("model-response","answer").finished=true;
  await h.tick();
  await until(()=>h.turn().status==="completed");
  assert.equal(h.web.ui.clicks,1);
  finishManualTurn(storage,msg.request_id,binding);
  const addressed=await send("@ACBridge Web 只读检查",false);
  assert.ok(addressed.text.startsWith("@ACBridge Web 只读检查"));
});

const consentSheet = "ACBridge Web\n\n要允许 Gemini 使用“get task result”吗？\n\n" +
  "选择允许 Gemini 在此应用上执行操作，无需再询问。查看权限\n\n不允许\n允许一次\n始终允许";

test("a completed ACBridge Web permission sheet keeps the same turn open until a real answer arrives", async t => {
  const h = await setup(t);
  const id = await h.send("check first line");
  await until(() => h.turn().clickedAt);
  h.web.node("user-query","check first line");
  const answer = h.web.node("model-response",consentSheet);
  answer.id = "";
  answer.finished = true;
  await h.tick();
  await until(() => h.turn().status === "tool_confirmation");
  const state = h.channel.state();
  assert.equal(geminiReplyView(state,state.binding).pageRequestId,id);
  assert.equal(h.channel.db.get(id).reply,undefined);
  assert.equal(h.turn().preview,undefined);
  assert.equal(h.frames.some(f=>f.type==="release"),false);
  answer.text = "工具已完成。正文提到「允许一次」也可以正常显示。";
  await until(() => h.turn().status === "completed");
  assert.equal(h.channel.db.get(id).reply,answer.text);
  assert.equal(h.frames.filter(f=>f.type==="recover").length,1);
  assert.equal(h.web.ui.clicks,1);
});

test("reopening a legacy permission sheet rechecks the same question without a response ID and never adopts a later reply",async t=>{
  const h = await setup(t);
  const id = await h.send("same");
  await until(()=>h.turn().clickedAt);
  h.web.node("user-query","same");
  const answer = h.web.node("model-response","initial");
  answer.id = "";
  answer.finished = true;
  await h.tick();
  await until(()=>h.turn().reply==="initial");
  h.channel.db.save({...h.turn(),reply:consentSheet});
  h.disconnect();
  answer.text = consentSheet;
  h.web.node("user-query","same");
  h.web.node("model-response","different turn").finished = true;
  await h.reconnect(true);
  await until(()=>h.frames.some(f=>f.type==="check_final") && !h.channel.replyChecks.get(id)?.nonce);
  assert.equal(h.channel.db.get(id).reply,consentSheet);
  answer.text = "the actual answer";
  h.afterInspect = (_,r)=>{ if (r.anchor) r.anchor.displayDigest = "0".repeat(64); };
  await h.channel.command("refresh_history",{profile,url});
  await until(()=>h.frames.filter(f=>f.type==="check_final").length===2 && !h.channel.replyChecks.get(id)?.nonce);
  assert.equal(h.channel.db.get(id).reply,consentSheet);
  h.afterInspect = null;
  await h.channel.command("refresh_history",{profile,url});
  await until(()=>h.channel.db.get(id).reply === "the actual answer");
  assert.equal(h.web.ui.clicks,1);
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,1);
});

test("a separate Gemini permission bubble belongs to the original job only after exact receipt and page completion",async t=>{
  const h=await setup(t);
  const service=new JobService(h.dir,{autoStart:false});
  await service.projects.register({id:"ray",rootDir:h.dir});
  const request_id="turn-"+crypto.randomUUID(),dispatchKey="exec-"+crypto.randomUUID();
  await h.channel.command("send",{selection:url,project:"ray",request_id,dispatchKey,text:"first task"});
  await until(()=>h.turn().clickedAt);
  const question=h.web.node("user-query","first task");
  const card=h.web.node("model-response",consentSheet);
  card.id="";card.finished=true;
  await h.tick();
  await until(()=>h.turn().status==="tool_confirmation");
  const {job}=await service.submitTask({project_id:"ray",request_id,callerId:"alice",goal:"verify",dispatch_key:dispatchKey});
  await service.mutateJobs(jobs=>{jobs[0].status="succeeded"; jobs[0].codexSessionId="thread-123";});
  const action=h.web.node("user-query","你说 始终允许 始终允许");
  const result=h.web.node("model-response","other job thread-123");
  result.finished=true;
  const refresh=async()=>{
    await h.channel.command("refresh_history",{profile,url});
    await until(()=>!h.channel.historyNonce);
    await h.channel.queue;
  };
  await refresh();
  assert.equal(h.turn().reply,undefined);
  result.text=job.jobId+" thread-123 original";
  action.text="unrelated question";
  await refresh();
  assert.equal(h.turn().reply,undefined);
  action.text="你说 始终允许 始终允许";
  result.finished=false;
  await refresh();
  assert.equal(h.turn().reply,undefined);
  result.finished=true;
  h.web.node("user-query","other");
  h.web.node("model-response","unrelated").finished=true;
  await until(()=>h.turn().reply===result.text);
  assert.equal(h.turn().anchor.id,question.id);
  assert.deepEqual(h.turn().toolMessageIds,[action.id]);
  await refresh();
  const state=h.channel.state();
  assert.equal(geminiTimeline(state,state.binding).some(r=>r.web?.id===action.id),false);
  assert.equal(h.web.ui.clicks,1);
});

test("a Codex result arriving after the early Gemini answer rechecks only that exact response without another click",async t=>{
  const h = await setup(t);
  const service = new JobService(h.dir,{autoStart:false});
  await service.projects.register({id:"ray",rootDir:h.dir});
  const request_id="turn-"+crypto.randomUUID(), dispatchKey="exec-"+crypto.randomUUID();
  await h.channel.command("send",{selection:url,project:"ray",request_id,dispatchKey,text:"first task"});
  await until(()=>h.turn().clickedAt);
  h.web.node("user-query","first task");
  const answer=h.web.node("model-response","checking");
  answer.finished=true;
  await h.tick();
  await until(()=>h.turn().reply==="checking");
  const {job}=await service.submitTask({project_id:"ray",request_id,callerId:"alice",goal:"verify",dispatch_key:dispatchKey});
  await service.mutateJobs(jobs=>{
    jobs[0].finishedAt=new Date(h.turn().completedAt+1).toISOString();
    jobs[0].status="succeeded";
  });
  h.web.node("user-query","another question");
  h.web.node("model-response","wrong answer").finished=true;
  answer.text="final tool result";
  const state=await h.channel.command("status");
  assert.equal(state.turns.at(-1).receipt.job_id,job.jobId);
  await until(()=>h.turn().reply==="final tool result");
  assert.equal(h.channel.db.get(request_id).reply,"final tool result");
  await h.channel.command("status");
  assert.equal(h.frames.filter(f=>f.type==="check_final").length,1);
  assert.equal(h.web.ui.clicks,1);
  assert.equal(h.turn().status,"completed");
});

async function reviewFixture(t,auto=true) {
  const h=await setup(t);
  const service=new JobService(h.dir,{autoStart:false,store:h.channel.store});
  await fs.mkdir(path.join(h.dir,"project"));
  await service.projects.register({id:"smoke",rootDir:path.join(h.dir,"project")});
  const auth=new WebAuthStore(h.dir);
  const {token}=await auth.issueToken({callerId:"alice",allowedProjects:["smoke"]});
  const principal=await auth.verifyBearer(token);
  await configureHarness(h.dir,"smoke",{enabled:true,callers:["alice"],read:["src"]});
  const request_id="turn-"+crypto.randomUUID(),dispatchKey="exec-"+crypto.randomUUID();
  await service.reserveWebTarget("smoke",{request_id,dispatch_key:dispatchKey,mode:"new",auto_review:auto});
  await h.channel.command("send",{selection:url,project:"smoke",request_id,dispatchKey,text:"long job"});
  await until(()=>h.turn().clickedAt);
  h.web.node("user-query","long job");
  h.web.node("model-response","已接收，任务仍在执行").finished=true;
  await h.tick();
  await until(()=>h.turn().status==="completed");
  const {job}=await service.submitTask({principal,source:"gemini-web",project_id:"smoke",request_id,
    callerId:"alice",goal:"verify",dispatch_key:dispatchKey});
  await service.mutateJobs(([row])=>Object.assign(row,{finishedAt:new Date(h.turn().completedAt+1).toISOString(),
    status:"succeeded",sanitizedSummary:"untrusted response never forwarded into prompt"}));
  const server=createWebMcpServer({jobService:service,principal});
  const client=new Client({name:"review-test",version:"1"});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const tool=(name,args={job_id:job.jobId})=>client.callTool({name,arguments:args});
  return {h,service,job,request_id,tool};
}

test("completed results remain pending by default and ordinary desktop reads do not consume them",async t=>{
  const {h,job,tool}=await reviewFixture(t,false);
  const check=async()=>(await h.channel.command("status")).turns.at(-1).receipt;
  assert.equal((await check()).pending_review,true);
  await h.channel.command("codex_result",{request_id:h.turn().request_id,job_id:job.jobId});
  assert.equal((await check()).pending_review,true);
  assert.ok(!(await tool("get_task_status")).isError);
  assert.equal((await check()).pending_review,true);
  assert.ok(!(await tool("get_task_result")).isError);
  assert.ok((await check()).result_read_at);
  assert.equal(h.web.ui.clicks,1);
});

test("explicit result review reserves one click, isolates the caller and persists delivery across reconnect",async t=>{
  const {h,job,request_id,tool,service}=await reviewFixture(t);
  await Promise.all([h.channel.command("status"),h.channel.command("status")]);
  await until(()=>h.turn().webReview && (h.turn().clickedAt || h.turn().detail));
  const review=h.turn();
  assert.ok(review.clickedAt,review.detail);
  assert.notEqual(review.request_id,request_id);
  assert.equal(review.webReview.jobId,job.jobId);
  assert.equal(h.recordAtGrant.webReview.original,request_id);
  assert.ok(review.prompt.includes(job.jobId));
  assert.doesNotMatch(review.prompt,/untrusted/);
  assert.equal(h.web.ui.clicks,2);
  assert.equal((await tool("submit_task",{project_id:"smoke",request_id:"wrong",goal:"another job",dispatch_key:"other"})).isError,true);
  assert.equal((await service.readJobs()).length,1);
  h.disconnect();
  await h.reconnect(true);
  await h.channel.command("status");
  assert.equal(h.frames.filter(f=>f.type==="click_granted").length,2);
  assert.equal(Object.keys((await resultHistory(h.dir)).active).length,1);
  assert.ok(!(await tool("get_task_result")).isError);
  h.web.node("user-query",review.prompt);
  h.web.node("model-response","复核完成").finished=true;
  await h.tick();
  await until(()=>h.channel.db.get(review.request_id).reply==="复核完成");
  const state=await h.channel.command("status");
  assert.ok(state.turns.find(r=>r.request_id===request_id).receipt.result_read_at);
  assert.equal(Object.keys((await resultHistory(h.dir)).active).length,0);
  assert.equal(h.web.ui.clicks,2);
});

test("auto review recovers an exact permission step only for the requested job and never clicks again",async t=>{
  const {h,job,tool}=await reviewFixture(t);
  await h.channel.command("status");
  await until(()=>h.turn().webReview && h.turn().clickedAt);
  const review=h.turn();
  h.web.node("user-query",review.prompt);
  const permission=h.web.node("model-response",consentSheet);
  permission.id="";permission.finished=true;
  await h.tick();
  await until(()=>h.turn().status==="tool_confirmation");
  assert.ok(!(await tool("get_task_result")).isError);
  h.web.node("user-query","允许一次");
  const reply=h.web.node("model-response","unrelated job");
  reply.finished=true;
  const refresh=async()=>{
    await h.channel.command("refresh_history",{profile,url});
    await until(()=>!h.channel.historyNonce);
    await h.channel.queue;
  };
  await refresh();
  assert.equal(h.channel.db.get(review.request_id).reply,undefined);
  reply.text="核对完毕 "+job.jobId;
  await refresh();
  await until(()=>h.channel.db.get(review.request_id).reply===reply.text);
  await h.channel.queue;
  assert.equal(Object.keys((await resultHistory(h.dir)).active).length,0);
  assert.equal(h.web.ui.clicks,2);
});

test("on-demand project prompts reserve their original identifiers without forcing a dispatch",async()=>{
  const values=new Map(),reserved=[];
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const prepare=project=>prepareGeminiMessage(storage,project,"只读代码",{profile,url},undefined,
    async row=>reserved.push(row));
  const msg=await prepare("smoke");
  assert.equal(msg.optionalDispatch,true);
  assert.equal(reserved.length,1);
  assert.deepEqual(reserved[0],{request_id:msg.request_id,dispatch_key:msg.dispatchKey,mode:"new"});
  assert.doesNotMatch(msg.text,/submit_task|chat_key|@ACBridge/);
  assert.deepEqual(await prepare("smoke"),msg);
  assert.deepEqual(reserved[0],reserved[1]);
  finishManualTurn(storage,msg.request_id,{profile,url});
  assert.equal((await prepare("")).text,"只读代码");
  assert.equal(reserved.length,2);
});

test("an intervening manual question blocks even an opted-in review before changing the composer",async t=>{
  const {h}=await reviewFixture(t);
  h.web.node("user-query","my other question");
  h.web.node("model-response","different answer").finished=true;
  await h.channel.command("status");
  await until(()=>h.turn().status==="rejected");
  assert.equal(h.web.ui.draft,"");
  await h.channel.command("status");
  assert.equal(h.web.ui.clicks,1);
  assert.equal(h.frames.filter(f=>f.type==="prepare").length,2);
});

test("a result already returned to MCP or a revoked review policy cannot wake the controller",async t=>{
  for (const mode of ["read","revoke"]) {
    const {h,tool}=await reviewFixture(t);
    if (mode==="read") assert.ok(!(await tool("get_task_result")).isError);
    else await configureHarness(h.dir,"smoke",{budget:{maxReviews:0}});
    await h.channel.command("status");
    await h.channel.command("status");
    assert.equal(h.frames.filter(f=>f.type==="prepare").length,1);
  }
});

test("Bridge shows the same authorized dispatch receipt across web turns, retention and restart", async t => {
  const h = await setup(t);
  const service = new JobService(h.dir, {autoStart:false});
  await service.projects.register({id:"paper", rootDir:h.dir});
  const dispatchKey = "exec-" + crypto.randomUUID();
  const input = {callerId:"alice", project_id:"paper", dispatch_key:dispatchKey, goal:"inspect paper"};
  async function webTurn() {
    const request_id = "turn-" + crypto.randomUUID();
    const text = "request " + request_id;
    await h.channel.command("send", {selection:url, text, request_id, project:"paper", dispatchKey});
    await until(() => h.turn().clickedAt);
    h.web.node("user-query", text);
    h.web.node("model-response", "reply").finished = true;
    await h.tick();
    await until(() => h.turn().status === "completed");
    return request_id;
  }
  const first = await webTurn();
  const original = await service.submitTask({...input, request_id:first});
  const retry = await webTurn();
  assert.equal((await service.submitTask({...input, request_id:retry})).job.jobId, original.job.jobId);
  const refused = await webTurn();
  await assert.rejects(service.submitTask({...input, request_id:refused, goal:"different"}), {code:"DISPATCH_KEY_CONFLICT"});
  await assert.rejects(service.submitTask({...input, request_id:refused, callerId:"bob"}), {code:"FORBIDDEN"});
  const receipts = state => state.turns.map(turn => turn.receipt);
  const expected = status => ({job_id:original.job.jobId, status});
  assert.deepEqual(receipts(await h.channel.command("status")), [expected("queued"), expected("queued"), undefined]);
  assert.equal((await service.readJobs()).length, 1);
  const longText="safe".repeat(1200);
  await service.mutateJobs(([j])=>Object.assign(j,{rawResponse:"private",sanitizedSummary:"short",desktopResponse:longText}));
  const detail=request_id=>h.channel.command("codex_result",{request_id,job_id:original.job.jobId});
  assert.equal((await detail(first)).text,longText);
  assert.equal((await detail(retry)).text,longText);
  await assert.rejects(detail(refused),/不可用/);
  const lightweight=await h.channel.command("status");
  assert.equal(receipts(lightweight)[0].summary,"short");
  assert.ok(!JSON.stringify(lightweight).includes(longText));
  await service.submitTask({...input, request_id:refused, callerId:"bob", dispatch_key:"different-key"});
  assert.equal((await h.channel.command("status")).turns.at(-1).receipt, undefined);
  await service.mutateJobs(jobs => {
    const job = jobs.find(j => j.jobId === original.job.jobId);
    job.status = "succeeded";
    for (let i = 0; i < 200; i++) jobs.unshift({...job, jobId:"other" + i, dedupKey:undefined, dispatchKey:undefined, requestId:undefined});
  });
  assert.equal(await service.getJob(original.job.jobId), null);
  h.disconnect();
  await h.reconnect(true);
  const reopened = await h.channel.command("select", {url});
  assert.deepEqual(receipts(reopened), [expected("succeeded"), expected("succeeded"), undefined]);
  await fs.writeFile(service.file, "unreadable fixture");
  const unavailable = await h.channel.command("select", {url});
  assert.equal(unavailable.binding.url, url);
  assert.match(unavailable.receiptError, /无法读取/);
});

test("a handoff with project notes and no tracked job retains optional delegation", async t => {
  const {Storage} = await import("../../src/backend/storage.mjs");
  const {ProjectRelay} = await import("../../src/backend/project-relay.mjs");
  const h = await setup(t, {realStore: async dir => {
    const store = new Storage(dir);
    const relay = new ProjectRelay(store);
    await relay.projects.register({id:"ray", rootDir:dir});
    await relay.save("ray", {revision:0, goal:"核对误差上界", decisions:"", next:"查阅实现"});
    await store.updateSettings({activeController:"gemini", projectRelay:await relay.capture("ray", "gemini")});
    return store;
  }});
  const values = new Map();
  const drafts = {getItem:k => values.get(k), setItem:(k,v) => values.set(k,v)};
  const message = await prepareGeminiMessage(drafts, "ray", "接着做");
  await h.channel.command("send", {selection:url, ...message});
  assert.equal(h.turn().dispatchKey, message.dispatchKey);
  assert.equal(h.turn().relayQuery, false);
  assert.ok(h.turn().prompt.includes(message.dispatchKey));
  assert.match(h.turn().prompt, /核对误差上界/);
  await until(() => h.web.ui.clicks === 1);
});

test("manual quota refresh uses one background tab, keeps chat intact and timestamps only observed values", async t => {
  const h = await setup(t, {multi: true});
  let reads = 0;
  h.usageStep = async id => {
    assert.notEqual(id, h.tabId); reads++;
    return {status: "ok", text: "Weekly limit\\n12% used"};
  };
  assert.equal(reads, 0);
  await h.channel.command("quota"); await until(() => h.channel.state().quota?.status === "ok");
  const first = h.channel.state().quota;
  assert.equal(first.value.text, "Weekly limit\\n12% used");
  assert.ok(Date.parse(first.value.observedAt)); assert.ok(h.closedTab); assert.equal(h.background, true);
  assert.equal(h.web.ui.clicks, 0); assert.equal(h.focus, undefined); assert.equal(h.pages.size, 0);
  h.usageStep = async () => ({status: "login"});
  await h.channel.command("quota"); await until(() => h.channel.state().quota.status === "login");
  assert.deepEqual(h.channel.state().quota.value, first.value);
  assert.equal(h.channel.saved.url, url);
  await h.channel.command("attend"); await until(() => h.focus === h.tabId);
});

test("web project takeover looks up the original job, rejects new dispatch during the query, then releases the project", async t => {
  const {Storage, atomicJSON} = await import("../../src/backend/storage.mjs");
  const {ProjectRegistry} = await import("../../src/backend/project-registry.mjs");
  const {ProjectRelay} = await import("../../src/backend/project-relay.mjs");
  const h = await setup(t, {realStore: async dir => {
    const store = new Storage(dir);
    await new ProjectRegistry(dir).register({id: "ray", rootDir:dir});
    await atomicJSON(path.join(dir,"service-jobs.json"), {jobs:[{jobId:"cuda-17",projectId:"ray",source:"agy",status:"running",goal:"验证功率上界"}]});
    const pending = await new ProjectRelay(store).capture("ray","gemini");
    await store.updateSettings({activeController:"gemini", projectRelay:pending});
    return store;
  }});
  const id = "turn-" + crypto.randomUUID();
  await h.channel.command("send", {selection:url, project:"ray", request_id:id, draft:"接手", text:"would dispatch instead"});
  await until(() => h.web.ui.clicks === 1);
  const turn = h.turn();
  assert.match(turn.prompt,/cuda-17/); assert.match(turn.prompt,/get_task_status/);
  assert.doesNotMatch(turn.prompt, /@ACBridge Web/);
  assert.doesNotMatch(turn.prompt,/would dispatch/); assert.equal(turn.dispatchKey, undefined);
  await assert.rejects(ProjectRelay.allowNewWebJob(h.dir, "ray", "another"), /原 job_id/);
  h.web.node("user-query",turn.prompt); h.web.node("model-response","running").finished = true;
  await h.tick(); await until(() => h.turn().status === "completed");
  await h.channel.queue;
  assert.equal((await h.channel.store.settings()).projectRelay, null);
  await ProjectRelay.allowNewWebJob(h.dir, "ray", "another");
  await assert.rejects(ProjectRelay.allowNewWebJob(h.dir, "ray", id), /原 job_id/);
});

test("task handoff clicks once, consumes a temporary round only after the right user bubble, and preserves plain text",async t=>{
  const {Storage}=await import("../../src/backend/storage.mjs");
  const {contextAction,webSessionKey}=await import("../../src/backend/task-context.mjs");
  const {configureHarness}=await import("../../src/backend/harness-profile.mjs");
  const {WebAuthStore}=await import("../../src/backend/web-auth.mjs");
  const h=await setup(t,{realStore:async dir=>{
    const store=new Storage(dir);
    await store.updateSettings({activeController:"gemini"});
    return store;
  }});
  const channel=h.channel,service=channel.reviewService();
  await service.projects.register({id:"pilot",rootDir:h.dir});
  const relay=new (await import("../../src/backend/project-relay.mjs")).ProjectRelay(service.store);
  await relay.save("pilot",{revision:0,goal:"old project card",decisions:"",next:""});
  await service.store.updateSettings({projectRelay:await relay.capture("pilot","gemini")});
  await configureHarness(h.dir,"pilot",{enabled:true,shareRelay:true,callers:["alice"],read:["notes.md"]});
  await new WebAuthStore(h.dir).issueToken({callerId:"alice",allowedProjects:["pilot"]});
  const act=a=>contextAction(service,"pilot",a);
  const {registration}=await act({op:"list"});
  const {id}=await act({op:"save",registration,expected:0,fields:{purpose:"writing",targets:["gemini"],
    goal:"review paper",next:"verify",jobs:[],notes:[],constraints:"accuracy",decisions:""}});
  const scope={registration,task:id,session:webSessionKey(channel.saved.profile,url),target:"gemini"};
  const preview=()=>act({...scope,op:"preview",prompt:"请复核",caller:"alice"});
  await act({...scope,op:"temporary",rounds:2,text:"use English"});
  const p=await preview();
  const send={selection:url,project:"pilot",taskContext:true,request_id:p.ticket,text:p.prompt};
  h.afterClick=()=>{h.afterClick=null;h.disconnect();};
  await channel.command("send",send);
  await until(()=>h.turn().status==="review");
  assert.ok(h.turn().clickIntentAt && !h.turn().confirmedAt);
  await h.reconnect();
  await channel.command("send",send);
  assert.ok((await act({op:"list"})).tasks[0].pending);
  assert.equal(h.turn().prompt,p.prompt);
  assert.doesNotMatch(h.turn().prompt,/old project card/);
  assert.ok((await service.store.settings()).projectRelay);
  assert.equal(h.web.ui.clicks,1);
  h.web.node("user-query",p.prompt);h.web.node("model-response","reviewed").finished=true;
  await h.tick();await until(()=>h.turn().status==="completed");await channel.queue;
  assert.equal((await preview()).remaining,1);
  assert.equal((await service.store.settings()).projectRelay,null);
  await channel.command("send",send);
  assert.equal(h.web.ui.clicks,1);
  const q=await preview();
  h.afterClick=()=>{h.afterClick=null;h.disconnect();};
  await channel.command("send",{...send,request_id:q.ticket,text:q.prompt});
  await until(()=>h.turn().status==="review");
  await h.reconnect(true);
  const restored=a=>contextAction(h.channel.reviewService(),"pilot",a);
  assert.equal((await restored({op:"list"})).tasks[0].pending.request,q.ticket);
  h.web.node("user-query",q.prompt);h.web.node("model-response","second review").finished=true;
  await h.tick();await until(()=>h.turn().status==="completed");await h.channel.queue;
  assert.equal((await restored({op:"list"})).tasks[0].pending,undefined);
  assert.equal((await restored({...scope,op:"preview",prompt:"再次复核",caller:"alice"})).remaining,0);
  assert.equal(h.web.ui.clicks,2);
  await h.channel.command("send",{selection:url,request_id:"turn-"+crypto.randomUUID(),text:"hello"});
  await until(()=>h.web.ui.clicks===3);
  assert.equal(h.turn().prompt,"hello");
});

test("SQLite imports v1 once, enforces exclusive ownership and retains old request IDs", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-sqlite-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await fs.writeFile(path.join(dir, "gemini-web-turns.json"), JSON.stringify([{ request_id: "old", status: "unknown", conversation: url }]));
  const first = await openGeminiDB(dir);
  assert.equal(first.get("old").status, "review");
  assert.equal(first.get("old").manualOnly, true);
  await assert.rejects(openGeminiDB(dir), /locked/);
  first.save({ request_id: "old", status: "closed" });
  first.close();
  const db = await openGeminiDB(dir);
  try {
    assert.equal(db.get("old").status, "closed");
    db.save({request_id:"long-running", status:"generating"});
    for (let i = 0; i < 10; i++) db.save({ request_id: "n" + i, status: "completed" });
    assert.equal(db.recent().length, 8); assert.equal(db.get("old").status, "closed");
    assert.deepEqual(db.tracked().map(t => t.request_id), ["long-running", ...db.recent().map(t => t.request_id)]);
  } finally { db.close(); }
});
