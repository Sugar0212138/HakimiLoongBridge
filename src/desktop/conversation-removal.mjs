import path from "node:path";
import { collect, discover } from "../backend/capabilities.mjs";
import { readJSON } from "../backend/storage.mjs";
import { localSessionCwd } from "../backend/local-sessions.mjs";

const uuid = id => typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const busy = row => ["running","queued","awaiting_approval"].includes(row.status) || !!row.worktreePath;

// This service is only wired to the desktop worker. No MCP endpoint accepts
// file names, CLI switches, deletion requests or confirmation tokens.
export function createConversationRemoval({store,workOrders,overseer,gemini,leases,
  sessionCwd=localSessionCwd, binary=discover, run=collect}) {
  let removing = false;
  async function inspect({kind,id,profile}) {
    if (!["gemini","overseer","agy","codex"].includes(kind) || typeof id!=="string" || !id)
      throw Error("无效的对话来源或 ID");
    const [jobs,orders,threads,service,locks] = await Promise.all([
      store.jobs(), workOrders.list({scope:"all"}), overseer.list(),
      readJSON(path.join(store.dir,"service-jobs.json"),{jobs:[]}), leases.listActive()
    ]);
    const web = Array.isArray(service) ? service : [...service.jobs,...Object.values(service.receipts || {})];
    const result={kind,id,title:id,local:false,original:"",blocked:"",linked:[]};
    const related = new Map();
    const add = (tid,belongs,active) => {
      if (!tid) return;
      const entry=related.get(tid) || {id:tid};
      if (belongs) entry.owned=true;
      else entry.shared=true;
      if (active) entry.busy=true;
      related.set(tid,entry);
    };
    let session,refs=[];
    if (kind==="gemini") {
      await gemini.ready;
      const info=gemini.removalInfo({profile,url:id});
      refs=info.dispatches;
      Object.assign(result,{profile,title:info.title || id,local:info.linked,original:id});
      if (!info.canDelete) result.blocked="请连接原 Chrome 配置并加载新版扩展";
    } else if (kind==="overseer") {
      const thread=threads.find(t=>t.id===id);
      if (!thread || busy(thread)) throw Error("主控正在运行或已变化");
      session=thread.sessionId;
      Object.assign(result,{title:thread.title,local:true,original:thread.conversationId || ""});
      if (!uuid(result.original) || threads.some(t=>t.id!==id && t.conversationId===result.original))
        result.blocked="原 AGY 对话不存在或由其他主控共用";
    } else if (kind==="agy") {
      const local=uuid(id) && overseer.getCachedConversations().find(c=>c.id===id);
      if (!local || threads.some(t=>t.conversationId===id)) throw Error("本机 AGY 会话已变化或已挂载，请刷新");
      Object.assign(result,{title:local.title,original:id});
    } else {
      if (!uuid(id) || !await sessionCwd(id)) throw Error("未找到可核对的本机 Codex 对话");
      result.original=id;
    }
    const ownedOrders = orders.filter(o=>session && o.sessionId===session);
    for (const j of jobs) {
      const own = session && (j.sessionId===session || ownedOrders.some(o=>o.id===j.workOrderId || (o.jobId && o.jobId===j.jobId)));
      add(j.threadId,own,busy(j));
      add(j.resumedFromLocalThreadId,own,busy(j));
    }
    for (const o of orders) {
      const own = session && o.sessionId===session;
      add(o.resumeLocalThreadId,own,false);
      if (o.jobId) add(jobs.find(j=>j.jobId===o.jobId)?.threadId,own,false);
    }
    for (const j of web) {
      const own = j.source==="gemini-web" && !!j.dispatchKey && refs.find(t=>t.project===j.projectId &&
        t.request_id===j.requestId && t.dispatchKey===j.dispatchKey);
      for (const tid of [j.codexSessionId,j.resumeSessionId]) {
        add(tid,own,busy(j));
        if (tid && own?.shared) related.get(tid).shared=true;
      }
    }
    const unavailable = tid => !uuid(tid) ? "无效的 Codex ID" :
      (related.get(tid)?.busy || locks.some(l=>l.threadId===tid)) ? "任务占用中或有未清理的工作树" : "";
    if (kind==="codex") {
      result.blocked=unavailable(id);
      result.referenced=related.has(id);
    }
    for (const item of related.values()) if (item.owned) {
      result.linked.push({id:item.id,blocked:unavailable(item.id) || (item.shared ? "其他对话也在使用" : "")});
    }
    return result;
  }
  async function execute(target,{original=false,codex=[]}) {
    if (removing) throw Error("请等待上一项删除完成");
    removing=true;
    const removed=[],reserved=[];
    try {
      const plan=await inspect(target);
      if (typeof original!=="boolean" || (!original && !plan.local) || (original &&
          (!plan.original || plan.blocked || plan.original!==target.original))) throw Error(plan.blocked || "原会话已变化，请重新核对");
      if (!Array.isArray(codex) || new Set(codex).size!==codex.length ||
          codex.some(tid=>!plan.linked.some(c=>!c.blocked && c.id===tid))) throw Error("关联 Codex 对话已变化、被占用或由其他对话共用");
      const ids=plan.kind==="codex" ? [plan.id] : codex;
      const cap=ids.length && await binary("codex");
      if (ids.length && !cap) throw Error("未找到 Codex CLI");
      // Reserve all selected threads before changing any source. A new resume
      // cannot race the desktop confirmation or a slow Gemini deletion.
      for (const tid of ids) {
        reserved.push(await leases.acquire({threadId:tid,kind:"bridge_job",label:"删除本机对话"}));
        if (!await sessionCwd(tid)) throw Error("无法确认本机 Codex 会话 " + tid);
      }
      if (plan.kind==="gemini") {
        await gemini.removeConversation({profile:plan.profile,url:plan.id},original);
        removed.push(original ? "Gemini 原对话" : "Bridge 关联");
      } else if (plan.kind!=="codex") {
        if (original) {
          const clean=await overseer.cleanLocalConversation(plan.original);
          if (!clean?.ok) throw Error("AGY 未确认删除，Bridge 记录已保留");
          removed.push("AGY 原对话");
        }
        if (plan.kind==="overseer") {
          await overseer.delete(plan.id);
          removed.push("Bridge 主控记录");
        }
      }
      for (const tid of ids) {
        await run(cap,["delete","--force",tid],{timeout:12000,cwd:store.dir});
        removed.push("Codex " + tid);
      }
      return {removed};
    } catch (e) {
      if (removed.length) throw Error("已处理 " + removed.join("、") + "。其余未完成，" + e.message);
      throw e;
    } finally {
      removing=false;
      await Promise.all(reserved.map(({leaseId})=>leases.release({leaseId})));
    }
  }
  return {inspect,execute};
}
