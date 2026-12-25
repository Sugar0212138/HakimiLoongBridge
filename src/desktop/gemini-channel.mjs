import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { JobService, readWebDispatchReceipts } from "../backend/job-service.mjs";
import { reserveReview, beginReview, finishReview } from "../backend/web-results.mjs";
import { isGeminiToolPrompt } from "../shared/gemini-prompt.mjs";
import {adapter} from "../backend/adapter-access.mjs";
import { ProjectRelay } from "../backend/project-relay.mjs";
import { openGeminiDB } from "./gemini-db.mjs";
import { frame, onFrames } from "./gemini-wire.mjs";
import { openGeminiSocket } from "./gemini-unix.mjs";

const nativeExe = fileURLToPath(new URL("../../dist/gemini-native/GeminiPipe.exe", import.meta.url));
const active = t => t && !["closed", "completed", "rejected", "interrupted"].includes(t.status);
const conversation = s => typeof s === "string" && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)$/.test(s);
const uuid = s => typeof s === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s);
const short = s => typeof s === "string" && s.length <= 512;
const provisional = s => typeof s === "string" && s.startsWith("new:") && uuid(s.slice(4));
const validBookmark = (b, fresh) => b && Number.isSafeInteger(b.count) && (fresh ? b.count === 0 : b.count > 0) && /^[0-9a-f]{64}$/.test(b.digest) &&
  uuid(b.document) && uuid(b.node) && short(b.lastId);
const sameBinding = (a, b) => a && b && a.profile === b.profile && a.url === b.url;
const accountPath = url => url?.match(/^https:\/\/gemini\.google\.com(\/u\/\d+)\//)?.[1] || "";
const hash = s => createHash("sha256").update(s).digest("hex");
const pendingFirstMessage = "发送状态待核对，请在原页面确认首条消息";
const closedFirstMessage = "首轮已结束。请接续原网页对话后再发下一条消息。";
const savedUnsentMessage = "网页发送未获授权，已保留原草稿。";

// Gemini can write a permission choice as another user-query. Only cross that
// boundary for a known permission sheet followed by an exact action label.
function permissionAnswer(turn, rows) {
  if (!turn.anchor?.id || !turn.anchor.displayDigest || !turn.confirmedAt || !(turn.dispatchKey || turn.webReview?.jobId)) return;
  const at = index => rows.filter(r=>r.index===index);
  let row = rows.find(r=>r.id===turn.anchor.id);
  if (!row || row.index!==turn.anchor.index || hash(row.query)!==turn.anchor.displayDigest ||
      rows.filter(r=>r.id===row.id).length!==1 || at(row.index).length!==1) return;
  const ids=[];
  while (isGeminiToolPrompt(row.text)) {
    const next=at(row.index+1);
    row=next[0];
    if (next.length!==1 || !row.id || rows.filter(r=>r.id===row.id).length!==1 ||
        !/^(?:(?:你说|You said)[:：]?\s+)?(始终允许|允许一次|Allow once|Always allow)(?: \1)?$/i.test(row.query)) return;
    ids.push(row.id);
  }
  if (ids.length && !row.preview && !row.truncated) return {row,ids};
}

function preparationFailure(message, reason) {
  const version = /^\d+(?:\.\d+){1,3}$/.test(message.version) ? message.version : undefined;
  const result = {reason, version};
  const facts = message.mismatch;
  if (!facts || typeof facts.fields!=="string" || !/^[01-]{4}$/.test(facts.fields)) return result;
  const {first,fields,chips,markers,rendered,expected} = facts;
  if (![first,chips,markers,rendered,expected].every(n=>Number.isSafeInteger(n) && n>=0 && n<=1000000)) return result;
  return {...result,first,fields,chips,markers,rendered,expected,plain:facts.plain === true};
}

function endObservation(value) {
  if (!value || !["visible","hidden"].includes(value.visibility) || typeof value.tabActive !== "boolean" ||
      typeof value.version !== "string" || !/^\d+(?:\.\d+){1,3}$/.test(value.version)) return;
  const {visibility, tabActive, version, successors} = value;
  return {visibility, tabActive, version, ...(Number.isSafeInteger(successors) && successors > 0 && {successors})};
}

function ungrantedPreparation(turn) {
  if (turn?.status !== "review" || !turn.manualOnly || !turn.fingerprint ||
      turn.clickIntentAt || turn.clickedAt || turn.permit || turn.bookmark || turn.confirmedAt || turn.anchor) return false;
  // Older workers recorded these messages only when prepare failed before a click grant.
  return turn.failurePhase === "prepare" || turn.detail === "草稿或网页消息已变化" ||
    turn.detail === "网页草稿或消息已变化" || turn.detail?.endsWith("\nBridge 尚未授权点击发送，请核对原页记录。");
}

export class GeminiChannel {
  constructor(store, { notify = () => {}, exe = nativeExe, env = process.env } = {}) {
    this.store = store;
    this.relay = new ProjectRelay(store);
    this.notify = notify;
    this.exe = exe;
    this.env = env;
    this.turns = [];
    this.challenges = new Map();
    this.autoRefreshAttempts = new Set();
    this.replyChecks = new Map();
    this.toolReads = new Map();
    this.nativeStatus = "starting";
    this.instance = randomUUID();
    this.revision = 0;
    this.queue = Promise.resolve();
    this.ready = this.enqueue(async () => {
      this.db = await openGeminiDB(store.dir);
      if (this.stopped) { this.db.close(); this.db = null; return; }
      this.saved = this.db.getBinding();
      this.detached = this.db.detachedScope();
      this.turns = this.db.tracked();
      await this.closeUnsentAfterSwitch();
      await this.disconnected();
      for (const t of this.turns) {
        if (t.contextIntent && t.confirmedAt) await this.confirmContext(t);
        if ((t.relayQuery || t.webReview) && !active(t)) await this.finishRelay(t);
      }
      if (process.platform === "win32") this.listen();
      else if (this.env.ACBRIDGE_UNIX_CHANNEL==="1") {
        this.unixServer=await openGeminiSocket(socket=>{
          if (this.stopped || this.child) return socket.destroy();
          const child={stdin:socket,stdout:socket,kill:()=>socket.destroy()};
          this.child=child;
          socket.once("close",()=>{
            if(this.child!==child || this.stopped) return;
            this.child=null;
            this.peer=null;
            void this.enqueue(()=>{if(!this.stopped) return this.disconnected();});
          });
          onFrames(socket,m=>{void this.enqueue(()=>this.receive(child,m)).catch(child.kill);},child.kill);
        });
        if (this.stopped) this.unixServer.close();
        this.nativeStatus="waiting";
      }
    }).catch(err => { this.error = err.message; this.notify(this.state()); });
  }
  quotaScope() {
    const profile = this.saved?.profile || this.peer || this.detached?.profile;
    const url = this.saved?.landing || this.saved?.url || (profile === this.detached?.profile && this.detached?.landing) || "";
    const account = url.match(/^https:\/\/gemini\.google\.com(\/u\/\d+)\//)?.[1] || "";
    return { key: (profile || "") + account, landing: "https://gemini.google.com" + account + "/app" };
  }
  finishQuota(status, text) {
    const pending = this.pendingQuota;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingQuota = null;
    const checkedAt = new Date().toISOString();
    const previous = this.db.quota(pending.key);
    this.db.saveQuota(pending.key, {status, checkedAt, value: status === "ok" ? {text, observedAt: checkedAt} : previous?.value});
    this.notify(this.state());
  }
  finishAttend(error = "") {
    if (!this.pendingAttend) return;
    clearTimeout(this.pendingAttend.timer);
    this.pendingAttend.resolve(error);
    this.pendingAttend = null;
  }
  last() { return this.turns.at(-1); }
  activeCount() { return this.turns.filter(active).length; }
  openTurn(binding = this.saved) {
    return this.turns.findLast(t => active(t) && t.profile === binding?.profile && t.conversation === binding?.url);
  }
  recoverableDraft() {
    if (!this.supportsDraft || !this.peer || this.saved?.profile !== this.peer || !provisional(this.saved.url)) return;
    const t = this.db.scoped(this.saved).at(-1);
    // Switching away automatically closes a pre-grant review. Never revive a user-ended turn.
    const parked = t?.status === "closed" && t.failurePhase === "prepare" &&
      (t.parkedBeforeClick === true || t.detail === savedUnsentMessage);
    if (!t || !ungrantedPreparation(parked ? {...t,status:"review"} : t) ||
        t.relayTicket || !t.project || !t.dispatchKey || typeof t.prompt !== "string" || hash(t.prompt) !== t.fingerprint) return;
    // Only project messages carrying both unique identifiers may be located after a restart.
    if (t.prompt.includes('"request_id":' + JSON.stringify(t.request_id)) &&
        t.prompt.includes('"dispatch_key":' + JSON.stringify(t.dispatchKey))) return t;
  }
  clearDraftCheck() {
    clearTimeout(this.draftTimer);
    this.draftCheck = null;
  }
  checkDraft() {
    const t = this.recoverableDraft();
    if (!t || this.draftCheck?.nonce) return;
    this.clearDraftCheck();
    const check = this.draftCheck = {nonce:randomUUID(), request_id:t.request_id};
    this.draftTimer = setTimeout(() => {
      if (this.draftCheck !== check || !check.nonce) return;
      delete check.nonce;
      check.error = "原页核对超时，未发送。可在 Bridge 重试。";
      this.notify(this.state());
    },12000).unref();
    this.send({type:"check_draft",nonce:check.nonce,request_id:t.request_id,url:t.conversation,landing:t.landing,text:t.prompt});
    this.notify(this.state());
  }
  firstForRecovery(id) {
    if (!id || !this.saved || this.saved.profile !== this.peer) return;
    const turn = this.db.get(id);
    const open = this.openTurn();
    if (turn?.profile !== this.peer || turn.conversation !== this.saved.url || (open && open.request_id !== id) || !turn.clickedAt || turn.confirmedAt) return;
    if (provisional(turn.conversation) && turn.bookmark?.count === 0 && ["review","closed"].includes(turn.status)) return turn;
    if (this.supportsSuccessor && conversation(turn.conversation) && turn.bookmark?.lastId && turn.status === "review") return turn;
  }
  checkWebQuestion(turn, expected) {
    const nonce = randomUUID();
    const check = this.firstCheck = {nonce, request_id:turn.request_id, sourceStatus:turn.status, confirming:!!expected, candidate:expected || null};
    clearTimeout(this.firstTimer);
    this.firstTimer = setTimeout(() => {
      if (this.firstCheck !== check || check.nonce !== nonce) return;
      delete check.nonce; delete check.candidate;
      check.error = "原网页未响应，请刷新后重试。";
      this.notify(this.state());
    }, 12000).unref();
    this.send({type:"check_first", nonce, request_id:turn.request_id, url:turn.conversation, landing:turn.landing, text:turn.prompt, closed:turn.status === "closed",
      ...(!provisional(turn.conversation) && {predecessorId:turn.bookmark.lastId}), ...(expected && {expected})});
  }
  catalogForSelection() {
    if (!this.catalog || this.catalog.profile !== this.peer || (this.saved && this.saved.profile !== this.peer)) return;
    const selected = this.saved?.landing || this.saved?.url || (this.detached?.profile === this.peer && this.detached.landing);
    if (selected && this.catalog.landing && accountPath(selected) !== accountPath(this.catalog.landing)) return;
    return this.catalog;
  }
  async rememberHistory(url, {history,historyBefore,historyEdge,historyNotice}, earlier = false) {
    if (!conversation(url) || !sameBinding({profile:this.peer,url}, this.saved) || !Array.isArray(history)) return;
    const rows = history.slice(-8).flatMap(h =>
      short(h?.id) && typeof h.query === "string" && typeof h.text === "string" && h.text.trim()
        ? [{id:h.id, index:Number.isSafeInteger(h.index) ? h.index : undefined, query:h.query.slice(0,2500),
          text:h.text.slice(0,12000), preview:h.preview === true, truncated:h.truncated === true}] : []);
    const edge = Number.isSafeInteger(historyBefore) && historyBefore > 0 && short(historyEdge?.id) &&
      typeof historyEdge?.query === "string" ? {before:historyBefore,id:historyEdge.id,query:historyEdge.query.slice(0,2500),
        document:uuid(historyEdge.document) ? historyEdge.document : undefined,node:uuid(historyEdge.node) ? historyEdge.node : undefined} : null;
    this.historyError = !rows.length && short(historyNotice) ? historyNotice : "";
    if (!earlier && this.historyError && sameBinding(this.history,this.saved) && this.history.rows.length) return;
    if (earlier) {
      if (!sameBinding(this.history,this.saved) || !this.history.edge || historyBefore >= this.history.edge.before) return;
      this.history = {...this.saved, edge, rows:[...rows,...this.history.rows]};
    } else {
      this.history = {...this.saved, edge, rows};
      if (this.db.known(this.peer,url)) this.db.saveHistory(this.saved,{rows,edge});
      // Older versions saved an inline permission sheet as a completed answer.
      // Reinspect the confirmed pair on opening/refreshing, never copy history text into it.
      for (const turn of this.db.scoped(this.saved)) {
        if (turn.status==="tool_confirmation" || (turn.status==="completed" && isGeminiToolPrompt(turn.reply))) {
          if (!await this.checkPermissionAnswer(turn,rows) && turn.status==="completed") this.checkLateReply(turn,null,true);
        }
      }
    }
  }
  state() {
    const rows = new Map();
    const profile = this.saved?.profile || this.peer || this.detached?.profile;
    const catalog = this.catalogForSelection();
    const conversations = profile && this.db && !this.stopped ? this.db.list(profile) : [];
    const linked = new Set(conversations.map(c => c.url));
    const scoped = this.saved && this.db && !this.stopped ? this.db.scoped(this.saved) : [];
    for (const t of scoped) rows.set(t.request_id, t);
    for (const t of this.turns) rows.set(t.request_id, t);
    if (!sameBinding(this.history,this.saved) && conversation(this.saved?.url) && this.db && !this.stopped)
      this.history = {...this.saved, rows:[], ...this.db.history(this.saved)};
    return { instance: this.instance, revision: ++this.revision, catalogProfile: profile, projectFolders: this.projectFolders,
      canReadWebChats: !!this.peer && this.peer === profile && this.supportsCatalog === true,
      canRefreshPage: !!this.saved && this.saved.profile === this.peer && this.supportsPageRefresh === true,
      refreshingPage: !!this.pageRefreshTimer,
      autoRefreshingPage: !!this.pageRefreshTimer && this.automaticRefresh,
      canCheckFirst: !!this.peer && this.peer === profile && this.supportsFirst === true,
      draftCheck: this.draftCheck && {request_id:this.draftCheck.request_id,loading:!!this.draftCheck.nonce,
        token:this.draftCheck.token,error:this.draftCheck.error},
      checkSuccessorId: this.supportsSuccessor && conversation(this.saved?.url) && scoped.find(t =>
        t.clickedAt && !t.confirmedAt && t.bookmark?.lastId && t.status === "review")?.request_id || undefined,
      firstCheck: this.firstCheck && {request_id:this.firstCheck.request_id, loading:!!this.firstCheck.nonce,
        error:this.firstCheck.error, canonical:this.firstCheck.candidate?.canonical, title:this.firstCheck.candidate?.title,
        token:this.firstCheck.token},
      canReadHistory: !!this.supportsHistory && this.saved?.profile === this.peer && conversation(this.saved?.url),
      historyError:this.historyError, readingHistory:!!this.historyNonce,
      hasEarlierHistory:!!(sameBinding(this.history,this.saved) && this.history.edge),
      webHistory: sameBinding(this.history, this.saved) ? this.history.rows : [],
      webChats: catalog && {loading:!!catalog.nonce, error:catalog.error,
        chats:catalog.chats.filter(c => !linked.has(c.url))},
      drafts: profile && this.db && !this.stopped ? this.db.drafts(profile) : [],
      quota: this.db && !this.stopped ? this.db.quota(this.quotaScope().key) : null,
      refreshingQuota: !!this.pendingQuota, attention: this.attention,
      bound: !!this.online, binding: this.saved, connected: !!this.peer, nativeStatus: this.peer ? "connected" : this.nativeStatus,
      error: this.error || this.selectionError,
      selectionNeedsReview: !this.error && [pendingFirstMessage, closedFirstMessage].includes(this.selectionError),
      conversations,
      turns: [...rows.values()].sort((a,b) => (a.createdAt || 0) - (b.createdAt || 0))
        .map(({ fingerprint, permit, bookmark, anchor, webReview, ...t }) => ({...t,
          ...(webReview && {reviewOf:webReview.jobId}), ...(anchor && {webAnchor:{id:anchor.id,index:anchor.index}})})) };
  }
  save(t, persisted = false) {
    if (!persisted) this.db.save(t); // Autocommit with synchronous=FULL has returned before any outbound grant.
    if (t.status!=="tool_confirmation") this.toolReads.delete(t.request_id);
    const check = this.replyChecks.get(t.request_id);
    if (check?.waiting) {
      clearTimeout(check.timer);
      this.replyChecks.delete(t.request_id);
    }
    const i = this.turns.findIndex(row => row.request_id === t.request_id);
    if (i < 0) this.turns.push(t);
    else this.turns[i] = t;
    this.turns = this.turns.filter((row, index, rows) => active(row) || row === t || index >= rows.length - 8);
    this.notify(this.state());
  }
  async closeUnsentAfterSwitch() {
    for (const t of this.turns) {
      if (!this.saved || !ungrantedPreparation(t) || t.profile !== this.saved.profile || t.conversation === this.saved.url) continue;
      const closed = {...t, status:"closed", failurePhase:"prepare", parkedBeforeClick:true, detail:savedUnsentMessage};
      this.save(closed);
      this.challenges.delete(t.request_id);
      if (this.peer === t.profile) this.send({type:"release", request_id:t.request_id, url:t.conversation});
      if (t.relayTicket || t.webReview) await this.finishRelay(closed);
    }
  }
  async disconnected() {
    this.contextEpoch=Symbol();
    this.finishResources(null);
    this.supportsResources=false;
    this.finishModels({error:"Chrome 已断开，请重新读取模型"});
    this.supportsModels=false;
    this.toolReads.clear();
    this.finishDeletion("Chrome 通道断开，删除状态未知，请核对原网页。");
    for (const check of this.replyChecks.values()) clearTimeout(check.timer);
    this.replyChecks.clear();
    this.supportsFinalCheck = false;
    this.clearDraftCheck();
    this.supportsDraft = false;
    clearTimeout(this.pageRefreshTimer);
    this.pageRefreshTimer = null;
    this.supportsPageRefresh = false;
    this.clearHistoryRead();
    this.supportsHistory = false;
    this.history = null;
    clearTimeout(this.firstTimer);
    this.firstCheck = null;
    this.supportsFirst = false;
    this.supportsSuccessor = false;
    this.supportsReview = false;
    clearTimeout(this.catalogTimer);
    this.catalog = null;
    this.supportsCatalog = false;
    this.online = null;
    this.challenges.clear();
    this.attention = null;
    this.selectionError = "";
    this.finishAttend("Chrome 扩展已断开，未确认打开原页面");
    this.finishQuota("disconnected");
    const cancelled=[];
    for (const t of this.turns) {
      if (t.status === "pending") {
        this.save({ ...t, status: "rejected", detail: "连接中断时尚未授权网页点击" });
        if (t.contextIntent && !t.clickIntentAt) cancelled.push(t);
      }
      else if (active(t) && !t.manualOnly) this.save({
        ...t, status: "review", detail: t.confirmedAt ? "已确认发送，等待重新核对原回答" : "点击结果待核对",
      });
    }
    this.notify(this.state());
    for (const t of cancelled) await this.confirmContext(t,true);
  }
  finishModels(result) {
    if (!this.pendingModels) return;
    clearTimeout(this.pendingModels.timer);
    this.pendingModels.resolve(result);
    this.pendingModels=null;
  }
  // Gemini can mark an acknowledgement complete before the tool even starts.
  // Read the original, confirmed pair again without re-opening the turn for sends.
  checkLateReply(turn, receipt, refresh = false) {
    if (!this.supportsFinalCheck || turn.status !== "completed" || !turn.confirmedAt || !turn.reply ||
        turn.profile !== this.peer || !conversation(turn.conversation)) return;
    const consent = isGeminiToolPrompt(turn.reply);
    if (!consent && !(receipt?.job_id && Date.parse(receipt.finished_at) > turn.completedAt)) return;
    const id = turn.request_id;
    const previous = this.replyChecks.get(id);
    if (previous && !refresh) return;
    const saved = this.db.get(id);
    if (!saved?.anchor?.id || !saved.bookmark || this.db.hidden(saved.profile,saved.conversation)) return;
    if (!saved.anchor.responseId && !(consent && saved.anchor.displayDigest)) return;
    clearTimeout(previous?.timer);
    const check = {attempt:0, nonce:null};
    this.replyChecks.set(id,check);
    const read = () => {
      if (this.stopped || this.replyChecks.get(id) !== check || this.peer !== saved.profile ||
          this.db.hidden(saved.profile,saved.conversation)) return;
      check.nonce = randomUUID();
      this.send({type:"check_final",nonce:check.nonce,request_id:id,url:saved.conversation,
        turn:{request_id:id,text:saved.prompt,anchor:saved.anchor,bookmark:saved.bookmark,sawGenerating:!!saved.sawGenerating}});
      // Retry a still-streaming answer, never infer completion from elapsed time.
      if (check.attempt < 2) check.timer = setTimeout(read,[8000,25000][check.attempt++]).unref();
    };
    read();
  }
  // A worker that reported "final" stopped its observer. Resume only the
  // original read, with a delay to avoid spinning on an unchanged permission card.
  followToolPrompt(turn) {
    const id = turn.request_id;
    if (this.replyChecks.has(id)) return;
    const check = {waiting:true};
    this.replyChecks.set(id,check);
    check.timer = setTimeout(() => {
      if (this.stopped || this.replyChecks.get(id) !== check) return;
      this.replyChecks.delete(id);
      if (turn.status !== "tool_confirmation" || !this.turns.includes(turn)) return;
      if ((turn.dispatchKey || turn.webReview?.jobId) && turn.anchor?.id && this.supportsHistory && conversation(turn.conversation)) {
        const nonce=randomUUID();
        this.toolReads.set(id,{nonce});
        this.send({type:"read_history",url:turn.conversation,nonce,toolTurn:id});
      }
      this.observe(turn,true);
    }, 2000).unref();
  }
  async checkPermissionAnswer(turn, rows) {
    if (!this.supportsFinalCheck || turn.profile!==this.peer || this.db.hidden(turn.profile,turn.conversation)) return false;
    const match=permissionAnswer(turn,rows);
    if (!match) return false;
    const {row,ids}=match;
    const id=turn.request_id;
    const receipt=turn.webReview ? {job_id:turn.webReview.jobId} :
      (await readWebDispatchReceipts(this.store.dir,[turn]).catch(()=>null))?.get(id);
    if (!receipt?.job_id || !row.text.includes(receipt.job_id) ||
        (receipt.codex_session_id && !row.text.includes(receipt.codex_session_id)) || this.stopped) return false;
    // History has no positive end marker. Ask the page to verify the exact
    // permission message and its completed answer before committing anything.
    const nonce=randomUUID();
    this.toolReads.set(id,{nonce,ids,row,origin:turn.anchor.id});
    this.send({type:"check_final",nonce,request_id:id,url:turn.conversation,
      turn:{request_id:id,text:row.query,anchor:{id:row.id,index:row.index,responseId:""},
        bookmark:{count:row.index},sawGenerating:false}});
    return true;
  }
  reviewService() {
    return this.reviewReader ??= new JobService(this.store.dir,{store:this.store,autoStart:false});
  }
  canReview(turn) {
    return !!(turn && !this.stopped && this.supportsReview && this.child && this.peer===turn.profile &&
      sameBinding(this.online,this.saved) && turn.conversation===this.saved.url && conversation(turn.conversation) &&
      !this.pendingDeletion && !this.pendingModels && !this.pageRefreshTimer && !this.db.hidden(turn.profile,turn.conversation));
  }
  async offerReview(ref) {
    const turn=this.db.get(ref.requestId);
    if (!this.canReview(turn) || this.turns.some(active) || turn.status!=="completed" || !turn.confirmedAt ||
        !turn.reply || !turn.endEvidence || isGeminiToolPrompt(turn.reply) || !turn.anchor?.id ||
        !turn.anchor.displayDigest || this.db.scoped(this.saved).at(-1)?.request_id!==ref.requestId ||
        this.db.dispatches(this.saved).some(d=>d.dispatchKey===turn.dispatchKey && (d.shared || d.request_id!==ref.requestId))) return;
    if(!await adapter(this.store.dir,"gemini").catch(()=>false))return;
    const review=await reserveReview(this.reviewService(),ref);
    if (!review || !this.canReview(turn)) return;
    const request_id=review.requestId, challenge=randomUUID();
    const prompt="@ACBridge Web 请只用 get_task_result 读取 job_id="+ref.jobId+
      " 的现有结果。如需核对检查项，仅用 get_task_evidence 读取同一任务（project_id="+ref.projectId+"）。"+
      "回复保留原 job_id，总结结论和证据缺口。不要派单、复验、轮询或查额度。";
    const predecessor={request_id:turn.request_id,id:turn.anchor.id,index:turn.anchor.index,displayDigest:turn.anchor.displayDigest,
      responseId:turn.anchor.responseId,answerDigest:hash(turn.reply),sawGenerating:!!turn.sawGenerating};
    this.save({request_id,profile:turn.profile,conversation:turn.conversation,landing:turn.landing,
      prompt,draft:prompt,status:"pending",createdAt:Date.now(),project:ref.projectId,fingerprint:hash(prompt),
      webReview:{...review,predecessor}});
    this.challenges.set(request_id,challenge);
    this.send({type:"prepare",request_id,url:turn.conversation,landing:turn.landing,text:prompt,challenge,predecessor});
    return true;
  }
  async withReceipts() {
    try {
      this.projectFolders = Object.fromEntries((await this.relay.projects.list()).map(p => [p.id, p.rootDir]));
    } catch { /* The local chat catalog remains usable while the project registry is unavailable. */ }
    const state = this.state();
    try {
      const reviewCandidates=[];
      const receipts = await readWebDispatchReceipts(this.store.dir, state.turns,{reviewCandidates});
      for (const ref of reviewCandidates) {
        if (await this.offerReview(ref)) return this.state();
      }
      for (const turn of state.turns) {
        const receipt = receipts.get(turn.request_id);
        if (receipt) {
          turn.receipt = receipt;
          this.checkLateReply(turn,receipt);
        }
      }
    } catch {
      state.receiptError = "暂时无法读取本地派单回执";
    }
    return state;
  }
  enqueue(fn) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }
  listen() {
    if (this.stopped || this.child) return;
    if (!fs.existsSync(this.exe)) {
      if (this.nativeStatus !== "missing") {
        this.nativeStatus = "missing";
        this.notify(this.state());
      }
      this.retry();
      return;
    }
    let child;
    try {
      child = spawn(this.exe, ["--worker-listen"], { windowsHide: true, env: this.env, stdio: "pipe" });
    } catch {
      this.nativeStatus = "failed";
      this.notify(this.state());
      this.retry();
      return;
    }
    this.child = child;
    let listening = false;
    createInterface({input: child.stderr}).on("line", line => {
      if (line !== "LISTENING" || this.child !== child || this.stopped) return;
      listening = true;
      this.nativeStatus = "waiting";
      this.notify(this.state());
    });
    const lost = () => {
      if (this.child !== child || this.stopped) return;
      this.child = null;
      this.peer = null;
      this.nativeStatus = listening ? "starting" : "failed";
      void this.enqueue(() => { if (!this.stopped) return this.disconnected(); });
      this.retry();
    };
    child.once("error", lost);
    child.once("close", lost);
    child.stdin.on("error", () => child.kill());
    onFrames(child.stdout, m => { void this.enqueue(() => this.receive(child, m)).catch(() => child.kill()); }, () => child.kill());
  }
  retry() { if (!this.stopped) this.timer = setTimeout(() => this.listen(), 1500).unref(); }
  send(m) { this.child?.stdin.write(frame({ ...m, profile: this.peer })); }
  protectedDraft(profile, url) {
    return provisional(url) && this.db.hasClickIntent(profile, url);
  }
  firstMessageStatus() {
    const open = this.openTurn();
    if (open?.status === "click_intent") return "已点击发送，正在等待 Gemini 确认首条提问和对话地址";
    if (!open && this.db.scoped(this.saved).some(t => t.status === "closed" && t.clickedAt)) return closedFirstMessage;
    return pendingFirstMessage;
  }
  needsOriginalTab(profile, url) {
    return provisional(url) && (this.openTurn({profile, url})?.manualOnly ||
      (sameBinding(this.saved,{profile,url}) && !!this.recoverableDraft()));
  }
  clearHistoryRead() {
    clearTimeout(this.historyTimer);
    this.historyNonce = null;
    this.readingEarlier = false;
    this.historyError = "";
  }
  probe(ensure = false, activateDraft = false, refreshPage = false) {
    this.clearHistoryRead();
    clearTimeout(this.pageRefreshTimer);
    this.pageRefreshTimer = null;
    const observeOnly = this.protectedDraft(this.saved?.profile, this.saved?.url);
    this.online = null;
    this.attention = null;
    this.nonce = randomUUID();
    if (refreshPage) {
      this.automaticRefresh = refreshPage === "auto";
      const nonce = this.nonce;
      this.pageRefreshTimer = setTimeout(() => {
        if (this.nonce !== nonce) return;
        this.pageRefreshTimer = null;
        this.nonce = null;
        this.selectionError = "刷新 Gemini 页面超时，请重试。";
        this.notify(this.state());
      },26000).unref();
    }
    this.selectionError = observeOnly ? this.firstMessageStatus() : "";
    this.send({ type: "ping", nonce: this.nonce, ensure: ensure && !observeOnly && !this.needsOriginalTab(this.saved?.profile, this.saved?.url), observeOnly, activateDraft, refreshPage, landing: this.saved?.landing,
      url: this.saved?.profile === this.peer ? this.saved.url : "" });
    this.notify(this.state());
  }
  observe(t, readNow = false) {
    if (!t.clickIntentAt || t.manualOnly || t.status === "interrupted" || t.profile !== this.peer) return;
    let displayDigest = t.anchor?.displayDigest;
    if (!displayDigest && t.preview && t.anchor?.id && conversation(t.conversation)) {
      // Earlier versions kept the displayed prompt (including accessibility labels) in the transcript.
      const history = this.db.history({profile:t.profile,url:t.conversation});
      const rows = history?.rows?.filter(row => row.id === t.anchor.id);
      const row = rows?.length === 1 && rows[0];
      const expected = t.prompt.normalize("NFC").replace(/\s+/g," ").trim();
      if (row && !row.truncated && row.index === t.anchor.index && row.text === t.preview && row.query.endsWith(expected))
        displayDigest = hash(row.query);
    }
    this.send({ type: "recover", request_id: t.request_id, url: t.conversation, text: t.prompt, readNow,
      ...(t.anchor?.id && t.preview && {previewDigest:hash(t.preview),displayDigest}),
      landing: t.landing, bookmark: t.bookmark, anchor: t.anchor, sawGenerating: !!t.sawGenerating });
  }
  contextContinuity({profile,conversation:url,request_id:request}) {
    const epoch=this.contextEpoch;
    return next=>{
      if(!this.child || this.stopped || this.contextEpoch!==epoch || !sameBinding(this.online,{profile,url}) ||
         !sameBinding(this.saved,{profile,url})) return false;
      const previous=this.db.previousReceipt(this.saved,next);
      return previous?.request_id===request && !!previous.confirmedAt && previous.status==="completed";
    };
  }
  async confirmContext(t,unsent=false) {
    if (!t.contextIntent || (!t.confirmedAt && !unsent)) return;
    const {settleContext,webSessionKey}=await import("../backend/task-context.mjs");
    await settleContext(this.reviewService(),t.project,t.contextIntent,{
      session:webSessionKey(t.profile,t.conversation),unsent,continuity:this.contextContinuity(t)
    }).catch(()=>{this.error="上下文回执未同步，请在任务上下文中核对原轮";});
  }
  async finishRelay(t) {
    if (t.webReview) await finishReview(this.store.dir,t.webReview);
    if (t.relayQuery) await this.relay.markQuery(t.project, t.request_id, false,!!t.contextIntent);
    if (t.confirmedAt && t.relayTicket && !t.contextIntent) await this.relay.consume(t.relayTicket);
  }
  async forget(binding, detail) {
    if (sameBinding(binding,this.saved)) this.clearDraftCheck();
    if (sameBinding(this.history,binding)) this.history = null;
    if (sameBinding(this.importing, binding)) this.importing = null;
    if (this.catalog?.profile === binding.profile) this.catalog.chats = this.catalog.chats.filter(c => c.url !== binding.url);
    const last = this.openTurn(binding);
    const closed = last ? {...last, status:"closed", attention:undefined, detail} : null;
    this.db.forget(binding.profile, binding.url, closed);
    if (closed) {
      this.challenges.delete(closed.request_id);
      this.save(closed, true);
      if (this.peer === binding.profile) this.send({type:"release", url:binding.url, request_id:closed.request_id});
    }
    if (sameBinding(this.saved, binding)) {
      this.saved = null;
      this.detached = this.db.detachedScope();
      this.online = null;
      this.nonce = null;
      this.attention = null;
      this.selectionError = "";
      this.focusAt = 0;
      if (this.peer) this.probe();
    }
    this.notify(this.state());
    if (closed?.relayTicket || closed?.webReview) await this.finishRelay(closed);
  }
  removalInfo({profile,url}) {
    const current = this.saved?.profile || this.peer || this.detached?.profile;
    if (!profile || profile !== current || !conversation(url)) throw Error("原 Chrome 配置或对话已变化");
    const linked = this.db.list(profile).find(c=>c.url===url);
    const chat = linked || this.catalogForSelection()?.chats.find(c=>c.url===url);
    if (!chat) throw Error("原 Gemini 对话已变化，请刷新列表");
    if (this.openTurn({profile,url})) throw Error("这段 Gemini 对话还有未结束的轮次，请先核对");
    return {title:chat.title,linked:!!linked,dispatches:this.db.dispatches({profile,url}),
      canDelete:!!this.supportsDeletion && this.peer===profile};
  }
  finishDeletion(error) {
    if (!this.pendingDeletion) return;
    clearTimeout(this.pendingDeletion.timer);
    this.pendingDeletion.resolve(error);
    this.pendingDeletion = null;
  }
  finishResources(result) {
    if (!this.pendingResources) return;
    const {timer,resolve}=this.pendingResources;
    this.pendingResources=null;
    clearTimeout(timer);
    resolve(result);
  }
  async resources(action, idleMs) {
    await this.ready;
    if (!this.peer || this.stopped || !this.supportsResources) return null;
    if (this.pendingResources) {
      if (action==="auto") return null;
      await this.pendingResources.wait;
      if (this.pendingResources || !this.peer || this.stopped) return null;
    }
    const nonce=randomUUID();
    const protect = new Set(this.turns.filter(t=>t.profile===this.peer && active(t)).map(t=>t.conversation));
    for (const b of [this.saved,this.pendingDeletion,this.pendingModels,this.pendingAttend,this.importing])
      if (b?.url) protect.add(b.url);
    let resolve;
    const wait=new Promise(done=>{resolve=done;});
    const timer=setTimeout(()=>this.finishResources(null),4500).unref();
    this.pendingResources={nonce,timer,wait,resolve};
    this.send({type:"resources",action,nonce,idleMs,protect:[...protect]});
    return wait;
  }
  // Desktop-only. Never exposed as a Gemini command or as an MCP tool.
  async removeConversation(binding, original) {
    await this.ready;
    const result = await this.enqueue(async()=>{
      if (this.pendingDeletion) throw Error("正在核对上一项删除");
      const info = this.removalInfo(binding);
      if (!original) {
        if (!info.linked) throw Error("该聊天只有网页记录");
        await this.forget(binding,"已从 Bridge 移除，网页记录保留。");
        return {};
      }
      if (!info.canDelete) throw Error("请连接原 Chrome 配置并重新加载 ACBridge Gemini 扩展");
      const nonce = randomUUID();
      const wait = new Promise(resolve=>{
        const timer = setTimeout(()=>this.finishDeletion("未能确认删除结果，请核对原网页。"),20000);
        this.pendingDeletion = {...binding,nonce,resolve,timer};
      });
      this.send({type:"delete_chat",nonce,url:binding.url});
      return {wait};
    });
    const error = await result.wait;
    if (error) throw Error(error);
  }
  async receive(child, m) {
    if (this.stopped || this.child !== child || !m || typeof m !== "object") return;
    if (m.type === "hello") {
      await this.disconnected();
      this.peer = m.version === 5 && uuid(m.profile) ? m.profile : null;
      if (this.peer) {
        this.supportsCatalog = m.catalog === true;
        this.supportsModels = m.modelMenu === true;
        this.supportsResources = m.resources === true;
        this.supportsHistory = m.readHistory === true;
        this.supportsFirst = m.checkFirst === true;
        this.supportsDraft = m.checkDraft === true;
        this.supportsDeletion = m.deleteChat === true;
        this.supportsFinalCheck = m.checkFinal === true;
        this.supportsPageRefresh = m.refreshPage === true;
        this.supportsSuccessor = m.checkSuccessor === true;
        this.supportsReview = m.checkReview === true;
        const settings = await this.store.settings();
        this.probe(settings.activeController === "gemini" && !this.openTurn());
        if (settings.activeController === "gemini") this.checkDraft();
        for (const t of this.turns) if (active(t)) this.observe(t);
      } else this.selectionError = "请重新加载 ACBridge Gemini 扩展";
      this.notify(this.state());
      return;
    }
    if (!this.peer || m.profile !== this.peer) return;
    if (m.type==="resource_result") {
      if (!this.pendingResources || this.pendingResources.nonce!==m.nonce) return;
      const counts={managed:m.managed,sleeping:m.sleeping,released:m.released};
      this.finishResources(Object.values(counts).every(v=>Number.isSafeInteger(v) && v>=0) &&
        counts.sleeping<=counts.managed && counts.released<=counts.sleeping ? counts : null);
      return;
    }
    if (m.type==="model_result") {
      if (!this.pendingModels || m.nonce!==this.pendingModels.nonce || !sameBinding(m,this.pendingModels)) return;
      const list=v=>Array.isArray(v) && v.length<=32 && v.every(x=>short(x) && x.length<=80);
      const o=m.options;
      if (!sameBinding(m,this.online) || !o || !list(o.models) || !list(o.efforts) ||
          (o.model && !o.models.includes(o.model)) || (o.effort && !o.efforts.includes(o.effort)))
        this.finishModels({error:String(m.error || "无法确认网页模型，请重新读取").slice(0,240)});
      else this.finishModels({options:{model:o.model,effort:o.effort,models:o.models,efforts:o.efforts}});
      return;
    }
    if (m.type==="delete_result") {
      const pending=this.pendingDeletion;
      if (!pending || pending.nonce!==m.nonce || !sameBinding(m,pending)) return;
      if (m.deleted!==true) return this.finishDeletion(String(m.error || "网页未确认删除").slice(0,200));
      await this.forget({profile:m.profile,url:m.url},"Gemini 网页已确认删除原对话。");
      this.finishDeletion();
      return;
    }
    if (m.type === "history_result") {
      const pending=[...this.toolReads].find(([,read])=>read.nonce===m.nonce && !read.row);
      if (pending) {
        const turn=this.db.get(pending[0]);
        if (turn?.status==="tool_confirmation" && turn.conversation===m.url && Array.isArray(m.history)) {
          const rows=m.history.slice(-8).filter(r=>short(r?.id) && typeof r.query==="string" && typeof r.text==="string");
          await this.checkPermissionAnswer(turn,rows);
        }
        return;
      }
      if (!this.historyNonce || m.nonce !== this.historyNonce || !sameBinding(m,this.saved)) return;
      const earlier = this.readingEarlier;
      this.clearHistoryRead();
      if (Array.isArray(m.history)) await this.rememberHistory(m.url,m,earlier);
      else this.historyError = String(m.error || "未能读取网页对话").slice(0,300);
      this.notify(this.state());
      return;
    }
    if (m.type === "chat_title") {
      if (conversation(m.url) && short(m.title) && m.title.trim() && this.db.known(this.peer,m.url) && !this.db.hidden(this.peer,m.url)) {
        this.db.touch(this.peer,m.url,m.title.trim().slice(0,120),0);
        this.notify(this.state());
      }
      return;
    }
    if (m.type === "checked_final") {
      const proof=this.toolReads.get(m.request_id);
      if (proof?.row && proof.nonce===m.nonce) {
        this.toolReads.delete(m.request_id);
        const t=this.db.get(m.request_id);
        if (!t || !(t.status==="tool_confirmation" || (t.status==="completed" && isGeminiToolPrompt(t.reply))) ||
            t.profile!==this.peer || t.conversation!==m.url || this.db.hidden(t.profile,t.conversation) ||
            t.anchor?.id!==proof.origin || m.anchor?.id!==proof.row.id || m.anchor.index!==proof.row.index ||
            m.anchor.displayDigest!==hash(proof.row.query) || m.text!==proof.row.text ||
            !["response-complete","response-actions"].includes(m.endEvidence)) return;
        const done={...t,status:"completed",reply:m.text,toolMessageIds:proof.ids,detail:"",preview:undefined,
          completedAt:Date.now(),endEvidence:m.endEvidence,endObservation:endObservation(m.endObservation)};
        clearTimeout(this.replyChecks.get(t.request_id)?.timer);
        this.replyChecks.delete(t.request_id);
        this.save(done);
        if (active(t)) {
          this.send({type:"release",request_id:t.request_id,url:t.conversation});
          if (t.relayTicket || t.webReview) await this.finishRelay(done);
        }
        return;
      }
      const check = this.replyChecks.get(m.request_id);
      if (!check?.nonce || m.nonce !== check.nonce) return;
      check.nonce = null;
      const t = this.db.get(m.request_id);
      if (t?.status !== "completed" || t.profile !== this.peer || t.conversation !== m.url ||
          this.db.hidden(t.profile,t.conversation) || !m.anchor?.id || m.anchor.id !== t.anchor?.id ||
          m.anchor.index !== t.anchor.index || !short(m.anchor.responseId) ||
          (t.anchor.responseId ? m.anchor.responseId !== t.anchor.responseId :
            !t.anchor.displayDigest || m.anchor.displayDigest !== t.anchor.displayDigest) ||
          typeof m.text !== "string" || !m.text.trim() || isGeminiToolPrompt(m.text) || Buffer.byteLength(m.text)>700000 ||
          !(["response-complete","response-actions"].includes(m.endEvidence) ||
            (m.endEvidence === "generation-ended" && t.sawGenerating))) return;
      if (t.reply !== m.text) {
        clearTimeout(check.timer);
        this.save({...t,anchor:{...t.anchor,responseId:m.anchor.responseId},reply:m.text,completedAt:Date.now(),
          endEvidence:m.endEvidence,endObservation:endObservation(m.endObservation)});
      }
      return;
    }
    if (m.type === "draft_result") {
      const check = this.draftCheck;
      if (!check?.nonce || check.nonce !== m.nonce || check.request_id !== m.request_id ||
          this.recoverableDraft()?.request_id !== m.request_id) return;
      clearTimeout(this.draftTimer);
      delete check.nonce;
      if (uuid(m.ticket) && Number.isSafeInteger(m.tab) && m.tab > 0) {
        check.tab = m.tab;
        check.ticket = m.ticket;
        check.token = randomUUID();
      } else check.error = String(m.error || "无法核对原草稿，未发送。").slice(0,200);
      this.notify(this.state());
      return;
    }
    if (m.type === "first_result") {
      const check = this.firstCheck;
      if (!check?.nonce || check.nonce !== m.nonce || check.request_id !== m.request_id) return;
      clearTimeout(this.firstTimer);
      delete check.nonce;
      const t = this.firstForRecovery(m.request_id);
      if (!t || t.status !== check.sourceStatus) { this.firstCheck = null; this.notify(this.state()); return; }
      const p = m.proof;
      const draft = provisional(t.conversation);
      const valid = conversation(m.canonical) && (draft ? m.canonical.startsWith(t.landing + "/") && !this.db.known(t.profile,m.canonical) :
        m.canonical === t.conversation && !!p?.id) &&
        p && short(p.id) && uuid(p.document) && uuid(p.node) && Number.isSafeInteger(p.tab);
      if (!valid) check.error = String(m.error || "无法确认本轮提问的网页地址，请核对原页。").slice(0,180);
      else if (check.confirming) {
        const prev = check.candidate;
        if (prev.canonical !== m.canonical || ["id","document","node","tab","displayDigest"].some(k => prev.proof[k] !== p[k]))
          check.error = "网页或本轮提问在确认前已变化，请重新查找。";
        else {
          const closed = t.status === "closed";
          const proof = {document:p.document,node:p.node};
          const updated = {...t, ...(draft && {newKey:t.conversation}), conversation:m.canonical, manualOnly:closed, status:closed ? "closed" : "sent",
            confirmedAt:Date.now(), detail:closed ? "已接续原网页对话。" : "已核对网页提问，正在读取回答。",
            anchor:{id:p.id, index:t.bookmark.count,responseId:"", ...(draft ? {first:proof} : {userNode:proof}),
              ...(!draft && /^[a-f0-9]{64}$/.test(p.displayDigest) && {reviewedDisplayDigest:p.displayDigest})}};
          const binding = {profile:t.profile,url:m.canonical};
          if (draft) {
            this.db.promote(updated, binding, String(m.title || prev.title || "").slice(0,120));
            this.saved = binding;
          }
          this.firstCheck = null;
          this.online = null;
          this.save(updated,draft);
          if (updated.contextIntent) await this.confirmContext(updated);
          this.send({type:"release",url:t.conversation,request_id:t.request_id});
          if (!closed) this.observe(updated);
          this.probe();
          if (closed && (updated.relayTicket || updated.webReview)) await this.finishRelay(updated);
          return;
        }
      } else {
        check.candidate = {canonical:m.canonical, proof:p, title:String(m.title || "").slice(0,120)};
        check.token = randomUUID();
      }
      if (check.error) { delete check.candidate; delete check.token; }
      this.notify(this.state());
      return;
    }
    if (m.type === "catalog_result") {
      const catalog = this.catalog;
      if (!catalog?.nonce || catalog.nonce !== m.nonce || catalog.profile !== this.peer) return;
      clearTimeout(this.catalogTimer);
      delete catalog.nonce;
      const allowed = /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app$/.test(m.landing) && (!catalog.landing || m.landing === catalog.landing);
      if (m.error || !allowed || !Array.isArray(m.chats)) catalog.error = String(m.error || "网页账号已变化，请刷新对话列表。").slice(0, 180);
      else {
        catalog.landing = m.landing;
        const unique = new Map();
        for (const c of m.chats.slice(0, 200)) {
          if (!conversation(c?.url) || c.url.length > 512 || accountPath(c.url) !== accountPath(m.landing)) continue;
          const title = String(c.title || "").slice(0,120);
          if (title || !unique.has(c.url)) unique.set(c.url, {url:c.url, title});
        }
        catalog.chats = this.db.syncCatalog(this.peer,unique.values());
      }
      this.notify(this.state());
      return;
    }
    if (m.type === "chat_deleted" && conversation(m.url)) {
      if (this.catalog) this.catalog.chats = this.catalog.chats.filter(c => c.url !== m.url);
      if (sameBinding(this.importing, m) || (this.db.known(this.peer, m.url) && !this.db.hidden(this.peer, m.url)))
        await this.forget({profile:this.peer, url:m.url}, "Gemini 网页已确认删除原对话，已停止跟踪。");
      this.send({type:"deletion_seen", url:m.url});
      this.notify(this.state());
      return;
    }
    if (m.type === "attend_result" && this.pendingAttend && m.nonce === this.pendingAttend.nonce) {
      this.finishAttend(m.ok === true ? "" : "无法定位或打开原页面，请在原 Chrome 配置中核对本轮");
      return;
    }
    if (m.type === "quota_result" && this.pendingQuota && m.nonce === this.pendingQuota.nonce) {
      const ok = m.status === "ok" && typeof m.text === "string" && m.text.length <= 4000 && /\d/.test(m.text);
      this.finishQuota(ok ? "ok" : m.status === "login" ? "login" : "unavailable", ok ? m.text.trim() : undefined);
      return;
    }
    if (m.type === "page_updated" && this.saved && m.url === this.saved.url && m.profile === this.saved.profile) {
      if (this.pageRefreshTimer) return; // The explicit refresh checks the new document and returns its own nonce.
      this.probe(m.removed === true && !this.openTurn());
      return;
    }
    if (m.type === "bind" && conversation(m.url)) {
      const binding = { profile: this.peer, url: m.url };
      if (this.turns.some(t => t.profile === this.peer && active(t)) && !sameBinding(binding, this.saved)) {
        this.send({ type: "bind_error", reason: "请先核对并结束上一轮，再绑定其他对话" });
        return;
      }
      this.db.touch(this.peer, m.url, String(m.title || "").slice(0, 120));
      this.db.unhide(this.peer, m.url);
      this.db.bind(binding);
      this.importing = null;
      this.saved = binding;
      this.send({ type: "bound", url: m.url });
      this.probe();
      return;
    }
    if (m.type === "pong" && this.nonce && this.nonce === m.nonce) {
      const refreshed = !!this.pageRefreshTimer;
      clearTimeout(this.pageRefreshTimer);
      this.pageRefreshTimer = null;
      this.nonce = null;
      if (this.saved?.profile === this.peer && conversation(m.deletedUrl) && m.deletedUrl === this.saved.url) {
        await this.forget(this.saved, "Gemini 网页已确认删除原对话，已停止跟踪。");
        return;
      }
      const observeOnly = this.protectedDraft(this.saved?.profile, this.saved?.url);
      this.online = !observeOnly && sameBinding(m, this.saved) ? this.saved : null;
      const key = JSON.stringify([this.saved?.profile,this.saved?.url]);
      if (this.online) this.autoRefreshAttempts.delete(key);
      if (m.scriptUnavailable === true && !refreshed && !this.online && !observeOnly && this.saved?.profile === this.peer &&
          this.supportsPageRefresh && !this.openTurn() && !this.autoRefreshAttempts.has(key) &&
          (await this.store.settings()).activeController === "gemini") {
        this.autoRefreshAttempts.add(key);
        this.probe(false,false,"auto");
        return;
      }
      this.attention = !this.online && this.saved ? (m.attention === "login" ? "login" : "page") : null;
      this.selectionError = observeOnly ? (refreshed && m.reason ? String(m.reason).slice(0,300) : this.firstMessageStatus()) :
        this.online ? "" : String(m.reason || (this.saved ? "等待所选网页就绪，可在选择对话中重试" : "")).slice(0, 300);
      if (this.online && conversation(m.url)) {
        const imported = sameBinding(this.importing, this.saved) && this.importing;
        this.db.touch(this.peer, m.url, String(m.title || imported?.title || "").slice(0, 120), this.focusAt || 0);
        if (imported) { this.db.bind(this.saved); this.importing = null; }
      }
      await this.rememberHistory(m.historyUrl || m.url, m);
      const prior = this.openTurn();
      if (this.online && conversation(m.url) && prior?.status === "review" && !this.firstCheck &&
          this.supportsFirst && this.firstForRecovery(prior.request_id)) this.checkWebQuestion(prior);
      this.focusAt = 0;
      this.notify(this.state());
      return;
    }
    const t = this.turns.find(row => row.request_id === m.request_id);
    if (!active(t) || t.manualOnly || t.request_id !== m.request_id ||
        t.profile !== this.peer || (m.url !== t.conversation && !(t.newKey && m.url === t.newKey && m.canonical === t.conversation))) return;
    if (m.type === "click_intent" && t.status === "pending" && this.challenges.has(t.request_id) && this.challenges.get(t.request_id) === m.challenge && validBookmark(m.bookmark, provisional(t.conversation))) {
      this.challenges.delete(t.request_id);
      const permit = randomUUID();
      if (t.contextIntent) {
        try {
          const {recheckWebContext}=await import("../backend/task-context.mjs");
          await recheckWebContext(this.reviewService(),t.project,t.contextIntent,t.prompt);
        } catch {
          this.save({...t,status:"rejected",detail:"任务、接收方或授权已变化，未批准点击。请先核对网页草稿。"});
          await this.confirmContext(t,true);
          this.send({type:"release",url:t.conversation,request_id:t.request_id});
          return;
        }
      }
      if (t.webReview) {
        const review=t.webReview, prior=review.predecessor;
        try {
          if (!this.canReview(t) || m.bookmark.lastId!==prior.id || m.bookmark.count!==prior.index+1 ||
              this.db.scoped(this.saved).at(-2)?.request_id!==review.original ||
              this.turns.some(row=>row.request_id!==t.request_id && active(row))) throw Error("对话已变化");
          await beginReview(this.reviewService(),review);
          if (!this.canReview(t)) throw Error("原对话已断开");
        } catch {
          this.save({...t,status:"rejected",detail:"原轮或授权已变化，未批准自动复核，不会重发。"});
          this.send({type:"release",request_id:t.request_id,url:t.conversation});
          await this.finishRelay(t);
          return;
        }
      }
      if (provisional(t.conversation) && sameBinding(m, this.saved)) {
        this.online = null;
        this.selectionError = "正在确认首条消息所在的 Gemini 对话";
      }
      this.save({ ...t, status: "click_intent", clickIntentAt: Date.now(), permit, bookmark: m.bookmark });
      if (t.relayQuery) await this.relay.markQuery(t.project, t.request_id, true,!!t.contextIntent);
      this.send({ type: "click_granted", request_id: t.request_id, url: t.conversation, permit, challenge: m.challenge });
    } else if ((m.type === "rejected" || m.type === "review") && t.status === "pending") {
      this.challenges.delete(t.request_id);
      const detail = String(m.reason || "网页未准备好").slice(0, 300);
      this.save({ ...t, status: m.type, attention: ["login", "page"].includes(m.attention) ? m.attention : undefined,
        preparationFailure:preparationFailure(m,detail),
        failurePhase: "prepare", manualOnly: m.type === "review", detail: m.type === "review" ? detail + "\nBridge 尚未授权点击发送，请核对原页记录。" : detail });
      if (m.type === "rejected" && t.webReview) await this.finishRelay(t);
      if (m.type === "rejected" && t.contextIntent && !t.clickIntentAt) await this.confirmContext(t,true);
      if (m.type === "review" && t.conversation !== this.saved?.url) {
        await this.closeUnsentAfterSwitch();
        this.notify(this.state());
      } else if (m.type === "review") this.checkDraft();
    } else if (t.clickIntentAt && m.type === "clicked" && m.permit === t.permit && !t.clickedAt) {
      this.save({ ...t, clickedAt: Date.now() });
    } else if (t.clickIntentAt && (m.type === "review" || (m.type === "page_changed" && !m.anchor))) {
      this.save({ ...t, status: m.type, detail: String(m.reason || "请核对原对话").slice(0, 300),
        attention: m.attention === "login" ? "login" : undefined,
        manualOnly: m.ambiguous === true || m.type === "interrupted" });
    } else if (t.clickIntentAt && ["sent", "generating", "tool_confirmation", "interrupted", "page_changed", "final"].includes(m.type)) {
      const a = m.anchor;
      if (!a || !short(a.id) || !short(a.responseId) || !Number.isSafeInteger(a.index) || a.index !== t.bookmark.count) return;
      if (t.anchor && ((t.anchor.id && t.anchor.id !== a.id) ||
          (t.anchor.responseId && t.anchor.responseId !== a.responseId))) {
        this.save({ ...t, status: "review", manualOnly: true, detail: "网页消息标识发生变化，请核对原对话" });
        return;
      }
      let text = typeof m.text === "string" ? m.text : "";
      if (Buffer.byteLength(text) > 700000 || (m.type === "final" && !text.trim())) return;
      if (m.type === "final" && !(["response-complete","response-actions"].includes(m.endEvidence) || (m.endEvidence === "generation-ended" && t.sawGenerating))) return;
      const consent = isGeminiToolPrompt(text);
      const resumeRead = consent && m.type === "final";
      if (consent) text = "";
      if (resumeRead) {
        if (t.status === "tool_confirmation" && t.anchor?.id === a.id) return this.followToolPrompt(t);
        m = {...m,type:"tool_confirmation",reason:"请在 Gemini 网页核对 ACBridge Web 的工具请求，处理后会自动读取回答。"};
      }
      const fresh = provisional(t.conversation);
      if (fresh && (!conversation(m.canonical) || !m.canonical.startsWith(t.landing + "/") || this.db.known(t.profile, m.canonical))) {
        this.save({...t, status: "review", manualOnly: true, detail: "首条提问所在的新对话地址无法唯一确认，请核对网页"});
        return;
      }
      if (!fresh && (!t.confirmedAt || m.title)) this.db.touch(t.profile, t.conversation, String(m.title || "").slice(0, 120), t.confirmedAt ? 0 : Date.now());
      const userNode = a.userNode;
      const updated = { ...t, anchor: { ...t.anchor, id: a.id, responseId: a.responseId, index: a.index,
        ...(/^[a-f0-9]{64}$/.test(a.displayDigest) && {displayDigest:a.displayDigest}),
        ...(uuid(userNode?.document) && uuid(userNode?.node) && {userNode:{document:userNode.document,node:userNode.node}}) },
        attention: undefined, confirmedAt: t.confirmedAt || Date.now(), detail: String(m.reason || "").slice(0, 300),
        sawGenerating: !!t.sawGenerating || (m.type === "generating" && m.streamObserved === true),
        manualOnly: m.type === "interrupted", status: m.type === "final" ? "completed" : m.type,
        ...(m.type === "final" ? { reply: text, endEvidence: m.endEvidence, endObservation:endObservation(m.endObservation),
          completedAt:Date.now(), preview: undefined } : text ? { preview: text } : {}) };
      if (fresh) {
        updated.newKey = t.conversation;
        updated.conversation = m.canonical;
        const selection = sameBinding({profile: t.profile, url: t.conversation}, this.saved)
          ? {profile: t.profile, url: m.canonical} : null;
        this.db.promote(updated, selection, String(m.title || "").slice(0, 120));
        if (selection) { this.saved = selection; this.online = null; }
        this.save(updated, true);
        if (selection) this.probe();
      } else {
        this.save(updated);
        if (!active(updated) && !this.online && sameBinding({profile:t.profile,url:t.conversation}, this.saved)) this.probe();
      }
      if (resumeRead) this.followToolPrompt(updated);
      // A previously queued recovery can arrive after the page reports its final answer.
      // Release by request ID after the durable commit, before accepting the next send.
      if (!active(updated)) this.send({type:"release",request_id:t.request_id,url:t.conversation});
      if (updated.contextIntent && !t.confirmedAt) await this.confirmContext(updated);
      if ((t.relayTicket || t.webReview) && !active(updated)) await this.finishRelay(updated);
    }
  }
  async command(action, data = {}) {
    await this.ready;
    const result = await this.enqueue(async () => {
      if (action === "status") return this.withReceipts();
      if (action==="codex_result") {
        const t=this.db.get(data.request_id);
        if (!this.saved || !t || t.profile!==this.saved.profile || t.conversation!==this.saved.url ||
            this.db.hidden(t.profile,t.conversation) || !data.job_id) throw Error("请先选择原对话");
        const receipt=(await readWebDispatchReceipts(this.store.dir,[t],{expandedJob:data.job_id})).get(t.request_id);
        if (!receipt?.summary || receipt.job_id!==data.job_id) throw Error("原派单结果不可用");
        return {text:receipt.summary};
      }
      if (this.pendingModels && ["send","select","refresh_page","new","model_menu"].includes(action)) throw Error("正在核对网页模型，请稍候");
      if(["model_menu","quota","discover","new","continue_draft"].includes(action))
        await adapter(this.store.dir,"gemini");
      if (action==="model_menu") {
        if (!this.supportsModels) throw Error("请先重新加载 ACBridge Gemini 4.2.16 或更新版本");
        if (!sameBinding(this.online,data) || !sameBinding(this.saved,data) || this.peer!==data.profile ||
            this.pendingDeletion || this.openTurn() || (await this.store.settings()).activeController!=="gemini")
          throw Error("请先选中已就绪的 Gemini 对话，并等当前轮次结束");
        const change=data.change;
        if (change && (!["models","efforts"].includes(change.key) || !short(change.name) || !change.name))
          throw Error("无效的网页模型选项");
        const nonce=randomUUID();
        const result=new Promise(resolve=>{
          const timer=setTimeout(()=>this.finishModels({error:"网页模型未响应，请重新读取当前选择"}),9500).unref();
          this.pendingModels={...this.online,nonce,resolve,timer};
        });
        this.send({type:"model_menu",url:data.url,landing:this.saved.landing,nonce,change});
        return {result};
      }
      if (this.pendingDeletion && ((action==="send" && sameBinding(this.saved,this.pendingDeletion)) ||
          (["select","forget","refresh_page","set_folder"].includes(action) && data.url===this.pendingDeletion.url)))
        throw Error("正在核对这段对话的删除结果");
      if (this.error || this.stopped) throw Error(this.error || "Gemini 通道已关闭");
      const previous = this.openTurn();
      if (action === "check_draft" || action === "continue_draft") {
        const t = this.recoverableDraft();
        if (!t || t.request_id !== data.request_id || (await this.store.settings()).activeController !== "gemini")
          throw Error("所选主控或草稿已变化，请重新核对");
        if (action === "check_draft") { this.checkDraft(); return this.state(); }
        const check = this.draftCheck;
        if (!check?.token || check.request_id !== t.request_id || check.token !== data.token || !this.child)
          throw Error("原草稿尚未核实，请重新核对");
        if ((await readWebDispatchReceipts(this.store.dir,[t])).has(t.request_id))
          throw Error("这条草稿已有工具调用记录，请核对派单回执，未发送");
        if (this.draftCheck !== check || this.peer !== t.profile || !this.child) throw Error("原连接已变化，未发送");
        this.clearDraftCheck();
        const challenge = randomUUID();
        this.challenges.set(t.request_id,challenge);
        this.save({...t, status:"pending", manualOnly:false, parkedBeforeClick:undefined,
          failurePhase:undefined, attention:undefined, detail:"正在复核原网页草稿，尚未点击"});
        this.send({type:"prepare",request_id:t.request_id,url:t.conversation,landing:t.landing,text:t.prompt,
          challenge,draftTab:check.tab,draftTicket:check.ticket});
        return this.state();
      }
      if (action === "refresh_page") {
        if (!this.peer || !this.supportsPageRefresh || !sameBinding(data,this.saved) || this.peer !== this.saved?.profile)
          throw Error("请选择原对话并连接支持页面刷新的扩展。");
        if (previous?.status === "pending" || (previous?.status === "click_intent" && !previous.clickedAt))
          throw Error("本轮发送正在准备或点击，请稍后刷新。");
        if (!this.pageRefreshTimer) this.probe(false,false,true);
        return this.state();
      }
      if (action === "find_first" || action === "confirm_first") {
        const turn = this.firstForRecovery(data.request_id);
        if (!this.supportsFirst || !this.child || !turn)
          throw Error("请选择原来的待核对对话，并连接新版 Gemini 扩展。");
        const confirming = action === "confirm_first";
        const prior = this.firstCheck;
        if (confirming && (!prior?.token || prior.token !== data.token || prior.request_id !== turn.request_id || prior.sourceStatus !== turn.status || !prior.candidate))
          throw Error("候选网页已变化，请重新查找。");
        this.checkWebQuestion(turn, confirming ? prior.candidate : null);
        return this.state();
      }
      if (action === "refresh_history") {
        if (!this.supportsHistory || !sameBinding(data,this.saved) || this.peer !== data.profile || !conversation(data.url))
          throw Error("请先选中网页对话并连接新版扩展。");
        if (!this.historyNonce) {
          const edge = data.earlier && sameBinding(this.history,this.saved) && this.history.edge;
          if (data.earlier && !edge) return this.state();
          this.readingEarlier = !!edge;
          this.historyError = "";
          this.historyNonce = randomUUID();
          this.historyTimer = setTimeout(() => {
            this.historyNonce = null;
            this.historyError = "读取网页回复超时，请重新打开原网页后刷新。";
            this.notify(this.state());
          }, 12000).unref();
          this.send({type:"read_history", url:data.url, nonce:this.historyNonce, ...(edge && {before:edge.before,edge})});
          const turn = this.openTurn();
          if (!edge && turn?.confirmedAt) this.observe(turn, true);
          this.notify(this.state());
        }
        return this.state();
      }
      if (action === "discover") {
        if (!this.peer || !this.child || (this.saved && this.saved.profile !== this.peer)) throw Error("请连接原 Chrome 配置后读取网页对话。");
        if (!this.supportsCatalog) throw Error("请重新加载 ACBridge Gemini 4.2.0 或更高版本。");
        if (!this.catalogForSelection()?.nonce) {
          clearTimeout(this.catalogTimer);
          const nonce = randomUUID();
          const landing = this.saved || this.detached?.profile === this.peer ? this.quotaScope().landing : undefined;
          const catalog = this.catalog = {profile:this.peer, landing, nonce, chats:[]};
          this.catalogTimer = setTimeout(() => {
            if (catalog.nonce !== nonce) return;
            delete catalog.nonce;
            catalog.error = "读取网页对话超时，请刷新重试。";
            this.notify(this.state());
          }, 12000).unref();
          this.send({type:"catalog_read", nonce, landing, drafts:this.turns.filter(t => t.profile === this.peer && active(t) && provisional(t.conversation)).map(t => t.conversation)});
          this.notify(this.state());
        }
        return this.state();
      }
      if (action === "activate") {
        if (this.saved && this.peer === this.saved.profile) this.probe(!(active(previous) && previous.conversation === this.saved.url),true);
        return this.state();
      }
      if (action === "quota") {
        if (!this.peer || !this.child || (this.saved && this.saved.profile !== this.peer)) throw Error("请连接原 Chrome 配置后刷新额度");
        if (!this.pendingQuota) {
          const {key, landing} = this.quotaScope();
          const nonce = randomUUID();
          this.pendingQuota = {key, nonce, timer: setTimeout(() => this.finishQuota("timeout"), 16000).unref()};
          this.send({type: "quota_read", nonce, landing});
          this.notify(this.state());
        }
        return this.state();
      }
      if (action === "attend") {
        const t = data.request_id ? this.db.get(data.request_id) :
          active(previous) && sameBinding({profile: previous.profile, url: previous.conversation}, this.saved) ? previous : null;
        if (data.request_id && !t) throw Error("找不到原轮次");
        const profile = t?.profile || this.saved?.profile || this.peer;
        if (!this.peer || profile !== this.peer) throw Error("请连接原 Chrome 配置");
        if (this.pendingAttend) throw Error("正在打开 Gemini 页面");
        const url = t?.conversation || this.saved?.url || "";
        const nonce = randomUUID();
        const opened = new Promise(resolve => {
          this.pendingAttend = {nonce, resolve, timer: setTimeout(() =>
            this.finishAttend("Chrome 未确认打开页面，请在原配置中核对"), 7000).unref()};
        });
        this.send({type: "attend", nonce, url, landing: t?.landing || this.saved?.landing || this.quotaScope().landing,
          observeOnly: Boolean(t?.clickIntentAt) || this.protectedDraft(profile, url) || this.needsOriginalTab(profile, url)});
        return {opened};
      }
      if (action === "set_folder") {
        if (!sameBinding(data, this.saved)) throw Error("所选对话已经变化，请重新选择目录。");
        if (typeof data.folder !== "string" || !path.isAbsolute(data.folder) || data.folder.includes("\0"))
          throw Error("请选择本地项目目录");
        this.db.assignFolder(data.profile, data.url, path.normalize(data.folder));
        this.notify(this.state());
        return this.state();
      }
      if (action === "select") {
        const profile = this.saved?.profile || this.peer || this.detached?.profile;
        if (!profile || (this.peer && this.peer !== profile)) throw Error("请连接原 Chrome 配置");
        if (data.url === "new" && sameBinding(data.emptyDraft, this.saved) && provisional(this.saved.url) &&
            (this.online || this.nonce) && !this.db.hasDraftActivity(profile, this.saved.url)) return this.withReceipts();
        const url = data.url === "new" ? "new:" + randomUUID() : data.url;
        const imported = data.importProfile === this.peer && this.peer === profile && conversation(url) && !this.db.known(profile, url)
          && this.catalogForSelection()?.chats.find(c => c.url === url);
        const retryImport = sameBinding(this.importing, {profile,url}) && this.peer === profile && !this.db.known(profile,url);
        if (!(provisional(url) && (data.url === "new" || this.db.landing(profile, url))) &&
            !imported && !retryImport && !(conversation(url) && this.db.known(profile, url) && !this.db.hidden(profile, url))) throw Error("对话未关联到此 Chrome 配置");
        const lastPage = this.saved?.landing || this.saved?.url;
        const landing = conversation(lastPage) ? lastPage.slice(0, lastPage.lastIndexOf("/")) :
          this.saved?.landing || this.quotaScope().landing;
        const binding = {profile, url, ...(provisional(url) && {landing: this.db.landing(profile, url) || landing})};
        if (!sameBinding(binding,this.saved)) { this.firstCheck = null; this.clearDraftCheck(); }
        if (binding.landing) this.db.keepDraft(profile, url, binding.landing);
        this.importing = imported ? {...binding, title:imported.title} : retryImport ? this.importing : null;
        if (!this.importing) this.db.bind(binding);
        this.saved = binding;
        await this.closeUnsentAfterSwitch();
        this.focusAt = Date.now();
        this.probe(true,true);
        this.checkDraft();
        return this.withReceipts();
      }
      if (action === "forget" || action === "forget_draft") {
        if (action === "forget_draft") {
          const profile = this.saved?.profile || this.peer || this.detached?.profile;
          if (!profile || profile !== data.profile || !provisional(data.url) || !this.db.landing(profile, data.url))
            throw Error("草稿已经变化，请重新选择。");
          const turn = this.db.scoped(data).at(-1);
          if ((turn?.request_id || null) !== data.request_id) throw Error("草稿轮次已经变化，请重新核对。");
          if (active(turn)) throw Error("请先在原对话核对这一轮。");
        } else if (!sameBinding(this.saved, data)) throw Error("所选对话已经变化，请重新选择。");
        if (active(previous) && previous.profile === data.profile && previous.conversation === data.url &&
            (previous.request_id !== data.request_id || !["review","page_changed","interrupted","tool_confirmation"].includes(previous.status)))
          throw Error("本轮仍在处理，请先核对轮次状态。");
        await this.forget({profile:data.profile, url:data.url}, "已从 Bridge 移除对话并停止跟踪。");
        return this.withReceipts();
      }
      if (action === "open") {
        const t = this.db.get(data.request_id);
        if (!t?.profile || !this.peer || t.profile !== this.peer || !this.child || !conversation(t.conversation))
          throw Error("请在原 Chrome 配置中打开此对话：" + (t?.conversation || ""));
        this.send({ type: "open_conversation", url: t.conversation });
        return this.state();
      }
      if (action === "release") {
        const turn = data.request_id && this.db.get(data.request_id);
        if (!turn || turn.profile !== this.saved?.profile || turn.conversation !== this.saved?.url)
          throw Error("请先选择发出本轮提问的对话");
        if (!active(turn)) return this.state();
        if (!["review", "interrupted", "page_changed", "tool_confirmation"].includes(turn.status))
          throw Error("请等待本轮结束，或先核对网页状态");
        if (this.firstCheck?.request_id === turn.request_id) this.firstCheck = null;
        if (this.draftCheck?.request_id === turn.request_id) this.clearDraftCheck();
        if (turn.clickedAt && provisional(turn.conversation)) this.selectionError = closedFirstMessage;
        this.save({ ...turn, status: "closed" });
        if (turn.relayTicket || turn.webReview) await this.finishRelay(turn);
        this.send({ type: "release", request_id: turn.request_id, url: turn.conversation });
        return this.state();
      }
      if (action !== "send" || !/^turn-[\da-f-]{36}$/i.test(data.request_id) ||
          typeof data.text !== "string" || !data.text.trim() || data.text.length > 32000) throw Error("无效的 Gemini 消息");
      const settings = await this.store.settings();
      if (settings.activeController !== "gemini") throw Error("请先切换到 Gemini 网页主控");
      const fingerprint = hash(data.text);
      const old = this.db.get(data.request_id);
      if (old) {
        if (old.profile !== this.saved?.profile || (old.conversation !== data.selection && old.newKey !== data.selection) || old.fingerprint !== fingerprint) throw Error("同一轮消息内容已变化");
        return this.state();
      }
      if (active(previous)) throw Error("请先核对上一轮 Gemini 回复或发送状态");
      if (!this.saved) throw Error("请先选择 Gemini 对话");
      if (data.selection !== this.saved.url || (data.profile && data.profile !== this.saved.profile)) throw Error("选中的 Gemini 对话已变化，草稿已保留");
      const adapterVersion=await adapter(this.store.dir,"gemini");
      if (data.taskContext) {
        if (!this.online || !this.child || !sameBinding(this.online,this.saved)) throw Error("请先连接并核对原对话");
        const {claimContext,webSessionKey}=await import("../backend/task-context.mjs");
        const {intent,prompt}=await claimContext(this.reviewService(),data.project,data.request_id,"gemini",
          webSessionKey(this.saved.profile,this.saved.url),data.text);
        this.save({request_id:data.request_id,profile:this.saved.profile,conversation:this.saved.url,landing:this.saved.landing,
          prompt,draft:prompt,adapterVersion,project:data.project,contextIntent:intent,relayQuery:true,relayTicket:intent.request,
          status:"pending",createdAt:Date.now(),fingerprint});
        const challenge=randomUUID();
        this.challenges.set(data.request_id,challenge);
        this.send({type:"prepare",request_id:data.request_id,url:this.online.url,landing:this.saved.landing,text:prompt,challenge});
        return this.state();
      }
      const transfer = await this.relay.prepare(settings, data.project, "gemini");
      if (transfer && this.turns.some(t => active(t) && t.relayTicket === transfer.ticket))
        throw Error("这个项目的接力卡正在另一轮处理中，请等待原轮完成。");
      if (data.relay_ticket && transfer?.ticket !== data.relay_ticket) throw Error("接力卡已处理，请刷新项目");
      const draft = typeof data.draft === "string" && data.draft.length <= 32000 ? data.draft : data.text;
      const {plan:prompt}=await adapter(this.store.dir,"gemini",{text:data.text,draft,requestId:data.request_id,transfer});
      const dispatch = !transfer?.hasJobs && typeof data.dispatchKey === "string" && /^exec-[a-f0-9-]{36}$/i.test(data.dispatchKey) &&
        typeof data.project === "string" && data.project.length <= 64 ? { dispatchKey: data.dispatchKey, project: data.project,
          ...(data.optionalDispatch === true && {optionalDispatch: true}) } : {};
      const connected = !!this.online && !!this.child;
      const project = typeof data.project === "string" && data.project.length <= 64 ? data.project : "";
      this.save({ request_id: data.request_id, profile: this.saved.profile, conversation: this.saved.url, landing: this.saved.landing, prompt, draft, ...(project && {project}), ...(transfer && {relayTicket: transfer.ticket, relayQuery: transfer.hasJobs}),
        status: connected ? "pending" : "rejected", createdAt: Date.now(), fingerprint, adapterVersion, ...dispatch,
        ...(!connected && { detail: "原配置或对话未连接，草稿已保存，未授权点击" }) });
      if (!connected) return this.state();
      const challenge = randomUUID();
      this.challenges.set(data.request_id, challenge);
      this.send({ type: "prepare", request_id: data.request_id, url: this.online.url, landing: this.saved.landing, text: prompt, challenge });
      return this.state();
    });
    if (action==="model_menu") {
      const menu=await result.result;
      if (menu.error) throw Error(menu.error);
      return menu.options;
    }
    if (action !== "attend") return result;
    // Native replies use the same serialized queue as commands. Wait outside it.
    const error = await result.opened;
    if (error) throw Error(error);
    return this.state();
  }
  close() {
    this.finishResources(null);
    this.toolReads.clear();
    this.finishModels({error:"Bridge 已关闭"});
    this.finishDeletion("Bridge 已退出，请核对原网页是否已删除。");
    if (this.stopped) return;
    this.clearDraftCheck();
    for (const check of this.replyChecks.values()) clearTimeout(check.timer);
    this.replyChecks.clear();
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.catalogTimer);
    clearTimeout(this.firstTimer);
    clearTimeout(this.pageRefreshTimer);
    clearTimeout(this.pendingQuota?.timer);
    this.finishAttend("Gemini 通道已关闭");
    this.child?.kill();
    this.unixServer?.close();
    this.db?.close();
  }
}
