// Only Bridge-owned definitions enter this registry. Neither project files
// nor saved preferences supply an executable path, handler or permission.
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {effectivePack,packRequest,preparePack} from "./official-packs.mjs";

const key=z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/).max(96);
const version=z.number().int().positive().safe();
const registration=z.string().regex(/^[\w-]{1,160}$/);
const manifest=z.object({
  id:key,title:z.string().min(1).max(80),version:z.string().regex(/^\d+\.\d+\.\d+$/),
  coreApi:z.literal(1),dataVersion:version,activation:z.literal("on-demand"),
  platforms:z.array(z.enum(["win32","linux","darwin"])).nonempty(),
  provides:z.record(key,version).refine(v=>Object.keys(v).length>0),
  requires:z.record(key,version),permissions:z.array(key).max(32),
  impact:z.string().min(1).max(240),projectScoped:z.boolean().default(false),
}).strict();
const choice=z.object({enabled:z.boolean(),generation:z.string().uuid(),
  denied:z.array(registration).max(10000)}).strict();
const preferences=z.object({schema:z.literal(1),revision:z.number().int().nonnegative().safe(),
  choices:z.record(key,choice),packs:z.record(key,z.unknown()).optional()}).strict();
const change=z.object({id:key,expected:preferences.shape.revision,enabled:z.boolean(),
  registration:registration.optional()}).strict();
const error=(code,message)=>Object.assign(Error(message),{code});
const unavailable=()=>error("PLUGIN_OFF","扩展已关闭或依赖不可用，请检查扩展管理");
const stale=()=>error("PLUGIN_STALE","扩展状态已变化，请刷新后重试");
const revoked=()=>error("PLUGIN_DENIED","当前操作未获授权或权限已撤销");
const empty=()=>({schema:1,revision:0,choices:{}});

export function officialPlugin(id,title,capability,permission,impact,input,output,activate,requires={},projectScoped=false) {
  return {manifest:{id,title,version:"1.0.0",activation:"on-demand",coreApi:1,dataVersion:1,
    platforms:["win32","darwin","linux"],requires,provides:{[capability]:1},permissions:[permission],impact,
    projectScoped},
    contracts:{[capability]:{input,output}},activate};
}

// Compile once, without evaluating a single implementation. Dependencies
// name versioned capabilities, not files or another provider's storage.
export function compilePlugins(definitions) {
  const modules=new Map(),providers=new Map(),order=[];
  for(const {manifest:raw,activate,contracts} of definitions) {
    const meta=manifest.parse(raw);
    if(modules.has(meta.id))throw Error("重复扩展 ID "+meta.id);
    if(typeof activate!=="function")throw Error("缺少固定加载入口 "+meta.id);
    const entry={meta,activate,contracts,dependencies:[]};
    modules.set(meta.id,entry);
    for(const name of Object.keys(meta.provides)) {
      if(providers.has(name))throw Error("能力冲突 "+name);
      const contract=contracts?.[name];
      if(!contract?.input?.safeParse||!contract?.output?.safeParse)throw Error("缺少输入或结果契约 "+name);
      providers.set(name,entry);
    }
  }
  const done=new Set(),visiting=new Set();
  function visit(entry) {
    if(done.has(entry))return;
    if(visiting.has(entry))throw Error("扩展循环依赖 "+entry.meta.id);
    visiting.add(entry);
    for(const [name,v] of Object.entries(entry.meta.requires)) {
      const other=providers.get(name);
      if(!other||other.meta.provides[name]!==v)throw Error("缺少兼容依赖 "+name);
      visit(other);
      if(!entry.dependencies.includes(other))entry.dependencies.push(other);
    }
    visiting.delete(entry);
    done.add(entry);
    order.push(entry);
  }
  for(const entry of modules.values())visit(entry);
  return {modules,providers,order};
}

export function createPluginHost({dir,definitions,authorize,platform=process.platform,arch=process.arch,continuation,
  coreOnly=process.env.BRIDGE_CORE_ONLY==="1"}) {
  const {modules,providers,order}=compilePlugins(definitions);
  const file=path.join(dir,"bridge-plugins-v1.json");
  const live=new Map(),lastUse=new Map(),faults=new Set();
  let closed=false,revision=-1,epoch=0;
  const read=async()=>{
    if(coreOnly)return empty();
    const parsed=preferences.safeParse(await readJSON(file,empty()).catch(()=>null));
    if(!parsed.success)throw error("PLUGIN_SETTINGS","扩展配置损坏，保留原文件并暂停可选操作");
    if(parsed.data.revision<revision)throw stale();
    revision=parsed.data.revision;
    return parsed.data;
  };
  function state(entry,settings,project,memo=new Map()) {
    if(memo.has(entry))return memo.get(entry);
    const {meta}=entry,selection=settings.choices[meta.id];
    // A running job may hold a version selected at admission. Only the
    // service's persisted job supplies this binding, never a tool argument.
    const pinned=continuation?.[meta.id];
    const enabled=pinned===meta.version||(selection?.enabled??true);
    const deps=entry.dependencies.map(d=>state(d,settings,project,memo));
    const reason=coreOnly?"safe":!meta.platforms.includes(platform)||continuation&&pinned!==meta.version?"incompatible":
      !enabled?"disabled":project&&selection?.denied.includes(project)?"restricted":
      deps.some(d=>d.reason)||entry.dependencies.some(d=>faults.has(d.meta.id))?"dependency":null;
    const {active,pack}=effectivePack(meta,settings.packs?.[meta.id],platform,arch);
    const own=(pinned??selection?.generation??"initial")+(active?"@"+active.version:"");
    const generation=deps.length?createHash("sha256").update([own,...deps.map(d=>d.generation)].join("/")).digest("hex"):own;
    const result={enabled,reason,generation,active,pack};
    memo.set(entry,result);
    return result;
  }
  function dispose(slot) {
    if(slot.pending||!slot.retired)return;
    return slot.releasing??=Promise.resolve().then(()=>slot.instance?.dispose?.()).catch(()=>{
      faults.add(slot.id);
    }).finally(()=>{if(live.get(slot.id)===slot)live.delete(slot.id);});
  }
  function retire(slot,abort) {
    slot.retired=true;
    if(abort)for(const cancel of slot.calls)cancel();
    return dispose(slot);
  }
  async function sync(settings) {
    const releases=[],memo=new Map();
    for(const slot of live.values()) {
      const current=state(slot.entry,settings,undefined,memo);
      if(current.reason||current.generation!==slot.generation)releases.push(retire(slot,false));
    }
    await Promise.all(releases);
  }
  async function describe(project) {
    if(project!==undefined)registration.parse(project);
    const settings=await read();
    await sync(settings);
    const memo=new Map();
    return {revision:settings.revision,coreOnly,items:order.map(entry=>{
      const {meta}=entry,slot=live.get(meta.id);
      const {enabled,reason,pack}=state(entry,settings,project,memo);
      const status=slot?.retired?"draining":reason??(faults.has(meta.id)?"failed":
        slot?.instance?"active":slot?"loading":"ready");
      return {...structuredClone(meta),source:"builtin",enabled,status,...(pack&&{pack}),
        restricted:!!project&&!!settings.choices[meta.id]?.denied.includes(project),
        pending:slot?.pending??0,lastUsed:lastUse.get(meta.id)??null};
    })};
  }
  // Only the local management endpoint can call this. A project restriction
  // can be removed, but it cannot override an account-wide off switch.
  async function configure(input) {
    const a=change.parse(input);
    if(!modules.has(a.id)||coreOnly||closed)throw unavailable();
    if(a.registration&&!modules.get(a.id).meta.projectScoped)throw unavailable();
    const settings=await withLock(file,async()=>{
      const data=await read();
      if(a.expected!==data.revision||closed)throw stale();
      const old=data.choices[a.id],denied=new Set(old?.denied);
      if(a.registration) {
        if(a.enabled)denied.delete(a.registration);
        else denied.add(a.registration);
      }
      data.choices[a.id]=choice.parse({enabled:a.registration?(old?.enabled??true):a.enabled,
        generation:randomUUID(),denied:[...denied]});
      data.revision++;
      await atomicJSON(file,data);
      revision=data.revision;
      return data;
    });
    faults.delete(a.id);
    await sync(settings);
    return describe(a.registration);
  }
  async function packages(input) {
    const a=packRequest.parse(input);
    if(closed||coreOnly||continuation)throw unavailable();
    const prepare=async()=>{
      const data=await read();
      if(closed||data.revision!==a.expected)throw stale();
      const preview=preparePack(modules,data,a.request,platform,arch);
      return {data,preview};
    };
    if(!a.confirm)return (await prepare()).preview;
    const settings=await withLock(file,async()=>{
      const {data,preview}=await prepare();
      if(!preview.changes.length||a.confirm!==preview.confirm)throw stale();
      data.revision++;
      await atomicJSON(file,preferences.parse(data));
      revision=data.revision;
      return data;
    });
    await sync(settings);
    return describe();
  }
  function acquire(entry,generation,rules) {
    const {id}=entry.meta;
    let slot=live.get(id);
    if(slot?.retired||slot&&slot.generation!==generation)throw stale();
    if(!slot) {
      slot={id,entry,generation,pending:0,calls:new Set()};
      live.set(id,slot);
      slot.loading=Promise.resolve().then(()=>entry.activate(rules)).then(instance=>{
        if(typeof instance?.handle!=="function")throw Error("扩展入口无效");
        slot.instance=instance;
        return instance;
      }).catch(()=>{
        faults.add(id);
        retire(slot,false);
        throw error("PLUGIN_LOAD","扩展启动失败，请检查版本后重新启用");
      });
    }
    slot.pending++;
    lastUse.set(id,Date.now());
    return slot;
  }
  async function invoke(name,input,{version=1,scope={},timeoutMs=30000,signal}={}) {
    const entry=providers.get(name);
    if(closed||coreOnly||!entry)throw unavailable();
    const {meta}=entry;
    if(meta.provides[name]!==version)throw error("PLUGIN_VERSION","扩展接口版本不兼容");
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>900000)throw Error("请核对扩展超时设置");
    scope=Object.freeze(structuredClone(scope));
    const {registration:project}=scope;
    if(project!==undefined)registration.parse(project);
    const contract=entry.contracts[name];
    const parsed=contract.input.safeParse(input);
    if(!parsed.success)throw error("PLUGIN_INPUT","请核对扩展调用参数");
    const requestId=randomUUID(),controller=new AbortController(),startEpoch=epoch;
    const abort=()=>controller.abort(revoked());
    const timer=setTimeout(()=>controller.abort(error("PLUGIN_TIMEOUT","扩展调用超时，未自动重试")),timeoutMs);
    let slot,generation,rules,finished=false;
    const check=async phase=>{
      controller.signal.throwIfAborted();
      if(finished)throw stale();
      const settings=await read();
      await sync(settings);
      const current=state(entry,settings,project);
      if(current.reason)throw unavailable();
      if(generation!==undefined&&generation!==current.generation)throw stale();
      generation=current.generation;
      rules=current.active?.rules;
      if(faults.has(meta.id))throw error("PLUGIN_FAILED","扩展故障，请重新启用");
      if(!authorize||await authorize({id:meta.id,capability:name,permissions:[...meta.permissions],
        scope,requestId,phase})!==true)throw revoked();
      controller.signal.throwIfAborted();
      if(finished||closed||slot?.retired||epoch!==startEpoch||revision!==settings.revision)throw stale();
    };
    async function run() {
      try {
        await check("activate");
        slot=acquire(entry,generation,rules);
        slot.calls.add(abort);
        const implementation=await slot.loading;
        await check("invoke");
        const context=Object.freeze({requestId,signal:controller.signal,check:()=>check("operation"),
          async require(capability,value) {
            if(!Object.hasOwn(meta.requires,capability))throw revoked();
            await check("dependency");
            return invoke(capability,value,{version:meta.requires[capability],scope,signal:controller.signal,timeoutMs});
          }});
        let result;
        try {
          result=await implementation.handle(name,parsed.data,context);
        } catch(e) {
          // A rejected operation can be retried manually. Unexpected runtime
          // faults quarantine the instance, including for its dependents.
          if(e?.code?.startsWith?.("PLUGIN_")||e?.constructor===Error)throw e;
          faults.add(meta.id);
          retire(slot,false);
          throw error("PLUGIN_CRASH","扩展运行异常，请在扩展管理中检查");
        }
        await check("deliver");
        const output=contract.output.safeParse(result);
        if(!output.success) {
          faults.add(meta.id);
          retire(slot,false);
          throw error("PLUGIN_OUTPUT","扩展返回格式无效");
        }
        return output.data;
      } finally {
        finished=true;
        if(slot) {
          slot.calls.delete(abort);
          slot.pending--;
          await dispose(slot);
        }
      }
    }
    if(signal?.aborted)abort();
    else signal?.addEventListener("abort",abort,{once:true});
    try {
      controller.signal.throwIfAborted();
      const deadline=new Promise((_,reject)=>controller.signal.addEventListener("abort",()=>{
        if(slot&&controller.signal.reason.code==="PLUGIN_TIMEOUT") {
          faults.add(meta.id);
          retire(slot,false);
        }
        reject(controller.signal.reason);
      },{once:true}));
      return await Promise.race([deadline,run()]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort",abort);
    }
  }
  async function admission(name,scope={}) {
    const entry=providers.get(name);
    if(closed||coreOnly||!entry||continuation||!authorize)throw unavailable();
    if(scope.registration!==undefined)registration.parse(scope.registration);
    const settings=await read(),bindings={},memo=new Map();
    const selected=state(entry,settings,scope.registration,memo);
    if(selected.reason||faults.has(entry.meta.id))throw unavailable();
    for(const {meta} of memo.keys()) {
      if(await authorize({id:meta.id,permissions:[...meta.permissions],scope,phase:"admission"})!==true)throw revoked();
      bindings[meta.id]=meta.version;
    }
    if(closed||revision!==settings.revision)throw stale();
    return {bindings,generation:selected.generation};
  }
  async function revoke() {
    epoch++;
    await Promise.all([...live.values()].map(slot=>retire(slot,true)));
  }
  return {describe,configure,packages,invoke,admission,revoke,async close(){closed=true;await revoke();}};
}
