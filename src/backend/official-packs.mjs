import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";

// Release lock. Only exact reviewed JSON values have a reader in this build.
// No trust roots, file paths or executable code are accepted from a package.
const releases=new Set([
  "1a41299435e10072e72c50585804e3839e4b908314eabd600ace11845d0a0c12", // bridge.materials 1.1.0
  "bb0b8f231c24bbaedca6da84acfc41416187a0dc89426b269372668dc099e4e3", // bridge.materials 1.2.0
  "e44e6e2c9ed6850441ba49243e0d38305198e2916ad18641d29f1c41cf9b3fc8", // bridge.placement 1.1.0
  "8952d4e624130a50f510bc0117063785ddcc04cca02d9271a6c49dd473121796", // bridge.placement 1.2.0
]);
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp=z.number().int().nonnegative().safe();
const flags={
  minimal:[],development:["agy","codex"],research:["agy","gemini","codex","pdf","evidence","materials"],
  hpc:["agy","codex","observation","placement"],team:["agy","gemini","codex","observation","placement","feedback"],
  full:null,
};
const operation=z.discriminatedUnion("action",[
  z.object({action:z.literal("import"),text:z.string().min(1).max(16384)}).strict(),
  z.object({action:z.literal("remove"),id:z.string().max(96)}).strict(),
  z.object({action:z.literal("rollback"),id:z.string().max(96)}).strict(),
  z.object({action:z.literal("preset"),name:z.enum(Object.keys(flags))}).strict(),
]);
export const packRequest=z.object({op:z.literal("package"),expected:stamp,request:operation,
  confirm:z.string().regex(/^[a-f0-9]{64}$/).optional(),details:z.boolean().optional()}).strict();

function validate(data,meta,platform,arch) {
  if(!meta||!data||data.id!==meta.id||data.format!=="bridge.official/1"||
      data.coreApi!==meta.coreApi||data.dataVersion!==meta.dataVersion||
      !meta.platforms.includes(platform)||!Array.isArray(data.platforms)||!data.platforms.includes(platform+"-"+arch))
    throw Error("扩展包与当前平台、版本或内核不兼容");
  if(JSON.stringify(meta.permissions)!==JSON.stringify(data.permissions)||JSON.stringify(meta.requires)!==JSON.stringify(data.requires))
    throw Error("扩展包的权限或依赖已变化，请使用已审核的兼容版本");
  if(!releases.has(hash(data)))throw Error("内容损坏或来源未获此版本认可，已保留原设置");
  return data;
}

export function effectivePack(meta,stored,platform,arch) {
  if(stored===undefined)return {};
  const read=value=>{
    try {return validate(value,meta,platform,arch);} catch {return null;}
  };
  const current=read(stored?.current),previous=read(stored?.previous);
  const active=current||previous;
  return {active,pack:{title:active?.title,version:active?.version,recovered:!current,
    rollback:current&&previous?previous.version:undefined}};
}

function set(data,id,enabled) {
  const choice=data.choices[id];
  data.choices[id]={enabled,generation:randomUUID(),denied:choice?.denied??[]};
}

// Mutate only the isolated candidate. The caller checks the plan again under
// the same lock as toggles and publishes settings and both slots together.
export function preparePack(modules,data,request,platform,arch) {
  const changes=[];
  const {action}=request;
  if(action==="preset") {
    const selected=flags[request.name];
    for(const [id,{meta}] of modules) {
      const enabled=(!selected||selected.includes(id.slice(7)))&&meta.platforms.includes(platform);
      if(enabled===(data.choices[id]?.enabled??true))continue;
      set(data,id,enabled);
      changes.push({id,title:meta.title,enabled,impact:meta.impact,permissions:meta.permissions});
    }
  } else {
    let value;
    if(action==="import") {
      if(Buffer.byteLength(request.text)>16384)throw Error("离线扩展包超过 16 KiB");
      try {value=JSON.parse(request.text);} catch {throw Error("离线扩展包格式不正确");}
    }
    const id=action==="import"?value?.id:request.id;
    const meta=modules.get(id)?.meta;
    if(!meta)throw Error("当前版本不支持此扩展包");
    const stored=data.packs?.[id];
    const {active,pack}=effectivePack(meta,stored,platform,arch);
    if(action==="remove") {
      if(stored===undefined)throw Error("没有已装的独立扩展包");
      delete data.packs[id];
      if(!Object.keys(data.packs).length)delete data.packs;
    } else {
      if(action==="rollback") {
        if(!pack?.rollback)throw Error("没有可回滚的兼容版本");
        value=stored.previous;
      }
      validate(value,meta,platform,arch);
      if(action==="import"&&active&&value.version.localeCompare(active.version,"en",{numeric:true})<=0)
        throw Error("只能导入较新版本。恢复上一版请使用回滚");
      (data.packs??={})[id]={current:value,...(active&&{previous:active})};
    }
    const enabled=data.choices[id]?.enabled??true;
    set(data,id,enabled);
    changes.push({id,title:meta.title,enabled,permissions:meta.permissions,impact:meta.impact,
      from:active?.version??meta.version,to:value?.version??meta.version,packTitle:value?.title,
      bytes:data.packs?.[id]?Buffer.byteLength(JSON.stringify(data.packs[id])):0,requires:Object.keys(meta.requires)});
  }
  return {changes,confirm:hash([platform,arch,data.revision,request,changes,data.packs])};
}
