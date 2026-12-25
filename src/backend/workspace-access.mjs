// Keep registry and grant checks usable without loading the scheduler,
// collaboration transport, model adapters or workflow UI.
import path from "node:path";
import {denied,digest,projectScope,readPolicy} from "./harness-profile.mjs";
import {readJSON} from "./storage.mjs";

export async function localContext(service,id,owner) {
  const {project,cwd:root}=await service.projects.resolve(id);
  const policy=await readPolicy(service.dir,project);
  return {service,project,root,policy,...await projectScope(service,project,policy),principal:{id:owner || "local"},local:true};
}

export const workspaceEnabled=ctx=>!!(ctx.policy.enabled && ctx.policy.workspace);
export const unavailable=()=>denied("共享不可用或来源已变化，请重新核对授权、任务和有效期");

export async function workspacePermission(ctx) {
  if(!workspaceEnabled(ctx)) throw unavailable();
  const epoch=await readJSON(path.join(ctx.folder,"workspace-epoch.json"),null);
  if(!epoch) throw unavailable();
  return digest([path.basename(ctx.folder),ctx.revision,epoch]);
}

export async function permitted(service,id) {
  const ctx=await localContext(service,id);
  const grant=await workspacePermission(ctx);
  ctx.recheck=async()=>{
    if(await workspacePermission(await localContext(service,id))!==grant) throw Error("项目登记或授权已变化");
  };
  return {ctx,grant};
}
