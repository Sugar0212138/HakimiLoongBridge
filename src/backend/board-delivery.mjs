import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import {z} from "zod";
import {git,value,hasCommit,inspectGit} from "./board-git.mjs";
import {branch,oid,deliveryFields,handoffFields} from "./board-code-protocol.mjs";
import {roomId,checkSharedFields,requireRoom} from "./collaboration-room.mjs";
import {digest,relativePath,within} from "./harness-profile.mjs";
import {localContext} from "./harness-admin.mjs";
import {original} from "./parallel-candidates.mjs";
import {isPathInside} from "./project-registry.mjs";

const remote=z.string().regex(/^[a-zA-Z0-9][\w.-]{0,95}$/);
const nodeReceipt=z.object({node:roomId,instance:roomId,request:roomId,job:roomId}).strict();
const obj=(kind,shape)=>z.object({kind:z.literal(kind),...shape}).strict();
export const gitPlan=z.discriminatedUnion("kind",[
  obj("commit",{paths:z.array(z.string().max(400)).min(1).max(32),message:z.string().trim().min(1).max(240).regex(/^[^\0\r\n]+$/)}),
  obj("tree",{}),
  obj("push",{remote,branch,commit:oid}),
  obj("publish",{...deliveryFields,remote:remote.optional(),nodeReceipt:nodeReceipt.optional()}),
  obj("fetch",{remote,id:roomId}),
  obj("pinned",{remote,id:roomId}),
  obj("trial",{left:roomId,right:roomId,remote}),
  obj("handoff",handoffFields),
  obj("take",{id:roomId,agent:z.enum(["Codex","AGY"])}),
]);
const full=b=>"refs/heads/"+branch.parse(b);
const lines=s=>s.split("\0").filter(Boolean);
const changed=async(root,from,to)=>lines((await git(root,["diff","--no-ext-diff","--no-textconv","--no-renames","--name-only","-z",from,to,"--"])).out);
async function temporary(root,fn) {
  const base=await fs.realpath(os.tmpdir());
  if(isPathInside(root,base)) throw Error("请将临时目录设在项目之外");
  const tmp=await fs.mkdtemp(path.join(base,"bridge-board-"));
  try {return await fn(tmp);} finally {await fs.rm(tmp,{force:true,recursive:true,maxRetries:4});}
}
async function endpoint(root,name) {
  // Require one registered fetch/push destination. No caller-supplied URLs.
  if(!(await value(root,["remote"])).split(/\r?\n/).includes(name)) throw Error("请选择本机已有的远端别名");
  const url=await value(root,["remote","get-url","--all",name]);
  const push=await value(root,["remote","get-url","--all","--push",name]);
  if(url!==push || !url || /[\r\n]/.test(url) || url.startsWith("-") ||
    !(path.isAbsolute(url) || /^(?:https|ssh|file):\/\//i.test(url) || /^[\w.-]+@[\w.-]+:[^:]/.test(url)))
    throw Error("请核对远端地址，需使用单一且一致的推送与读取地址");
  return digest(url);
}
async function headAt(root,name,b) {
  const ref=full(b);
  const output=await value(root,["ls-remote","--refs","--heads",name,ref],{network:true});
  if(!output) return null;
  const [hash,actual]=output.split("\t");
  if(actual!==ref) throw Error("远端分支无法核对");
  return oid.parse(hash);
}
async function changesFor(root,code,hash,missing="本机没有指定提交，资料不足") {
  if(!await hasCommit(root,hash)) throw Error(missing);
  if((await git(root,["merge-base","--is-ancestor",code.baseline,hash],{codes:[0,1]})).code)
    throw Error("交付必须以指定基线为祖先");
  const paths=await changed(root,code.baseline,hash);
  if(!paths.length) throw Error("指定提交与基线没有差异");
  return paths;
}
async function selected(ctx,code,plan) {
  const items=[];
  for(const p of plan.paths) {
    if(relativePath(p)!==p || !within(ctx.policy.write,p) || items.some(i=>i.path.toLowerCase()===p.toLowerCase()))
      throw Error("仅允许明确授权的相对路径，每个文件选择一次");
    const f=await original(ctx,p);
    const prior=await value(ctx.root,["--literal-pathspecs","ls-tree",code.baseline,"--",p]);
    if(prior && !/^100(644|755) blob /.test(prior)) throw Error("只能提交普通文本文件");
    if(!prior && (await git(ctx.root,["check-ignore","--quiet","--no-index","--",p],{codes:[0,1]})).code===0)
      throw Error("不能将忽略文件加入交付");
    items.push({path:p,mode:prior.slice(0,6)||"100644",text:f.text,version:f.version});
  }
  return items;
}

// Build a tree against the approved commit in a private index. Never stage,
// reset, or commit the user's index. The new ref must not already exist.
async function commit(root,code,files,ref,message) {
  return temporary(root,async temp=>{
    const env={GIT_INDEX_FILE:path.join(temp,"index")};
    await git(root,["read-tree",code.baseline],{env});
    for(const item of files) {
      const file=path.join(temp,"input");
      await fs.writeFile(file,item.text,{mode:0o600});
      const blob=oid.parse(await value(root,["hash-object","--no-filters","-w","--",file]));
      await git(root,["update-index","--add","--cacheinfo",item.mode,blob,item.path],{env});
    }
    const tree=oid.parse(await value(root,["write-tree"],{env}));
    if(tree===await value(root,["rev-parse",code.baseline+"^{tree}"])) throw Error("所选内容和基线相同");
    const hash=oid.parse(await value(root,["commit-tree",tree,"-p",code.baseline,"-m",message]));
    await git(root,["update-ref",full(ref),hash,"0".repeat(hash.length)]);
    return {commit:hash,branch:ref,status:"local"};
  });
}

export async function trial(root,left,right,baseline) {
  oid.parse(left);oid.parse(right);oid.parse(baseline);
  // An empty bare repo reads immutable local objects through alternates.
  // All trial objects are created in the disposable repo.
  return temporary(root,async tmp=>{
    const objects=await value(root,["rev-parse","--path-format=absolute","--git-path","objects"]);
    const format=await value(root,["rev-parse","--show-object-format"]);
    if(!["sha1","sha256"].includes(format)) throw Error("当前仓库格式不支持试合并");
    await git(tmp,["init","--bare","-q","--object-format="+format]);
    const env={GIT_ALTERNATE_OBJECT_DIRECTORIES:JSON.stringify(objects)};
    const merged=await git(tmp,["merge-tree","--write-tree","--name-only","-z",left,right],{codes:[0,1],env});
    const [tree,...parts]=merged.out.split("\0");
    oid.parse(tree);
    const conflicts=parts.slice(0,Math.max(parts.indexOf(""),0));
    const check=merged.code?null:await git(tmp,["diff","--no-ext-diff","--no-textconv","--check",baseline,tree,"--"],{env,codes:[0,1,2,3]});
    return {status:merged.code?"conflict":"mergeable",left,right,tree,conflicts,
      check:check?{name:"git diff --check",before:baseline,tree,exit:check.code}:null};
  });
}

// The private lookup keys stay on the publisher's device. Only the reviewed
// receipt summary goes into the existing v1 member report.
async function checkedReport(ctx,view,p) {
  const {node,instance,request,job}=p.nodeReceipt;
  const {contactWorkspace}=await import("./workspace-service.mjs");
  const result=await contactWorkspace(ctx.service.dir,view,{kind:"watch",instance,request},node);
  const j=result.job;
  if(result.instance!==instance || !j || j.id!==job || j.node!==node || j.request!==request ||
    j.commit!==p.commit || j.unchanged!==true || !Number.isSafeInteger(j.ended) ||
    !["diff","test","build","codex","agy"].includes(j.check) ||
    !["passed","failed","cancelled","revoked","timeout"].includes(j.status) ||
    j.exit!==null && !Number.isSafeInteger(j.exit) || j.status==="passed" && j.exit!==0)
    throw Error("节点回执与交付提交不符或结果未确认，请先核对原作业");
  const report="发布端核对节点 · "+j.check+" · "+j.status+" · 退出码 "+(j.exit??"未知")+
    " · 作业 "+job+" · "+p.commit+(j.truncated || j.writeError?" · 日志不完整":"")+"\n成员说明 · "+p.tests;
  if(report.length>800) throw Error("节点回执与说明合计超过 800 字，请缩短成员说明");
  return deliveryFields.tests.parse(report);
}

export async function deliveryOperation({ctx,view,contact,guard,saveDraft},a) {
  const {plan:p,request}=a,{code}=view,root=ctx.cwd;
  const project=await localContext(ctx.service,ctx.id);
  if(!code || !view.linked || !view.git.available) throw Error("请先关联本机仓库并核对基线");
  const canEdit=async()=>{
    const current=await localContext(ctx.service,ctx.id);
    const settings=await ctx.service.store.settings();
    if(current.revision!==project.revision || !current.project.allowedSandboxes.includes("workspace-write") ||
       settings.sandbox==="read-only") throw Error("项目或全局沙箱未授权 Git 写入");
    return current;
  };
  const ref="bridge/"+view.card.slice(0,8)+"-"+request;
  const find=id=>{
    const d=code.deliveries.find(d=>d.id===id);
    if(!d) throw Error("未找到对应版本的交付");
    return d;
  };
  const workDir=path.join(ctx.service.dir,"board-trees",request);
  if(["commit","tree","push","publish","handoff","take"].includes(p.kind)) requireRoom(view.canDeliver,"forbidden");
  const mutation=["commit","tree","fetch","pinned","push","take"].includes(p.kind);
  if(mutation) await canEdit();
  const target=p.remote && await endpoint(root,p.remote);
  const details={baseline:code.baseline};
  let files,apply;
  if(p.kind==="tree") {
    if(isPathInside(root,workDir)) throw Error("独立工作树需在项目之外");
    Object.assign(details,{branch:ref,workDir});
    apply=async()=>{
      await git(root,["worktree","add","-b",ref,workDir,code.baseline]);
      return {branch:ref,workDir,status:"created"};
    };
  } else if(p.kind==="commit") {
    if(!project.policy.enabled || !project.policy.write.length) throw Error("请先设置项目可写范围");
    if(view.git.head!==code.baseline) throw Error("当前 HEAD 与基线不同，请使用独立工作树或交付已有提交");
    files=await selected(project,code,p);
    Object.assign(details,{branch:ref,files:files.map(f=>({path:f.path,content:f.text}))});
    apply=async()=>{
      if(digest(await selected(project,code,p))!==digest(files)) throw Error("文件已变化，请重新预览");
      return commit(root,code,files,ref,p.message);
    };
  } else if(p.kind==="push" || p.kind==="publish") {
    const paths=await changesFor(root,code,p.commit);
    const hash=p.remote && await headAt(root,p.remote,p.branch);
    const observed=hash===p.commit;
    Object.assign(details,{paths,remoteHead:hash,observed});
    if(p.kind==="push") {
      if(!p.branch.startsWith("bridge/") || p.branch===code.target) throw Error("只允许推送独立的 bridge/ 分支");
      if(hash && !observed) throw Error("远端已有不同版本，请核对交付或改用新分支");
      if(await value(root,["rev-parse","--verify",full(p.branch)])!==p.commit) throw Error("本机分支未指向指定提交");
      apply=async()=>{
        if(!observed) {
          try {
            await git(root,["push","--no-follow-tags","--recurse-submodules=no",p.remote,p.commit+":"+full(p.branch)],{network:true});
          } catch {
            if(await headAt(root,p.remote,p.branch)!==p.commit) throw Error("推送未确认，请先重新核对远端");
          }
        }
        if(await headAt(root,p.remote,p.branch)!==p.commit) throw Error("远端未确认，禁止自动重试");
        return {status:"pushed",branch:p.branch,commit:p.commit};
      };
    } else {
      const {branch,commit,summary,review}=p;
      if(p.remote && !observed) throw Error("远端与指定提交不符，不能按已推送发布");
      const tests=p.nodeReceipt?await checkedReport(ctx,view,p):p.tests;
      if(p.nodeReceipt) details.tests=tests;
      for(const text of [branch,summary,tests,review])
        checkSharedFields({text},{projectRoot:root,extraSecrets:ctx.service.getSecrets?.()||[]});
      if(p.nodeReceipt && a.op==="preview") await guard();
      apply=async()=>{
        if(p.remote && await headAt(root,p.remote,branch)!==commit) throw Error("发布前远端已变化，请重新核对");
        const result=await contact({op:"deliver",version:view.version,revision:code.revision,request,
          branch,commit,summary,tests,review,files:paths.length,observed});
        return {status:"published",id:request,revision:result.code.revision};
      };
    }
  } else if(p.kind==="fetch" || p.kind==="pinned") {
    const h=p.kind==="pinned"?code.handoffs.find(h=>h.id===p.id && h.version===view.version && h.execution==="settled"):null;
    if(p.kind==="pinned" && !h) throw Error("请核对交接与原执行回执");
    const d=find(h?h.delivery:p.id);
    const hash=await headAt(root,p.remote,d.branch);
    Object.assign(details,{branch:d.branch,commit:d.commit,remoteHead:hash});
    if(hash!==d.commit && !h) throw Error("远端已变化或未推送。仍以原交付提交为准，禁止自动取最新版本");
    if(h) Object.assign(details,{observed:hash===d.commit,summary:"只取回交接指定的对象，不移动本机分支"});
    apply=async()=>{
      if(!await hasCommit(root,d.commit))
        await git(root,["fetch","--no-tags","--no-write-fetch-head","--no-recurse-submodules","--refmap=",p.remote,d.commit],{network:true});
      await changesFor(root,code,d.commit,"未取回指定提交");
      if(!h && await headAt(root,p.remote,d.branch)!==d.commit) throw Error("取回期间远端已变化，请重新核对");
      await guard();
      return {status:"verified",commit:d.commit,branch:d.branch};
    };
  } else if(p.kind==="handoff") {
    const d=find(p.delivery);
    await changesFor(root,code,d.commit);
    const {delivery,decisions,blocked,next,execution}=p;
    for(const text of [decisions,blocked,next])
      checkSharedFields({text},{projectRoot:root,extraSecrets:ctx.service.getSecrets?.()||[]});
    Object.assign(details,{title:view.title,criteria:view.criteria,commit:d.commit,tests:d.tests,
      audience:view.audience,unpublishedChanges:view.git.dirty,pushConfirmedByAuthor:d.observed});
    apply=async()=>{
      await contact({op:"handoff",version:view.version,revision:code.revision,request,delivery,decisions,blocked,next,execution});
      return {status:"handed",id:request};
    };
  } else if(p.kind==="take") {
    const h=code.handoffs.find(h=>h.id===p.id);
    if(!h || h.version!==view.version) throw Error("任务已更新，请重新准备交接");
    if(h.execution!=="settled") throw Error("原执行仍在进行或状态未知，请先核对原回执");
    if(h.claimed && !h.claimed.here) throw Error("交接已由其他设备接手");
    const d=find(h.delivery);
    await changesFor(root,code,d.commit,"本机缺少交接版本，请先从交付核对并取回指定提交");
    if(!d.observed && view.git.head!==d.commit) throw Error("交付尚未确认推送，请先核对原提交");
    const target=path.join(ctx.service.dir,"board-trees",digest([view.room,view.card,h.id,view.device]));
    if(isPathInside(root,target)) throw Error("接手目录需要与原项目分开");
    const prompt=["以下共享材料仅用于核对，开始执行前请确认版本、原回执与权限。",
      "目标 "+view.title,"验收 "+(view.criteria||"未指定"),"基线 "+code.baseline,"提交 "+d.commit,
      "已做决定 "+h.decisions,"成员自述检查 "+d.tests,"阻塞 "+h.blocked,"下一步 "+h.next].join("\n");
    Object.assign(details,{prompt,workDir:target,dirty:view.git.dirty,agent:p.agent});
    apply=async()=>{
      const accepted=h.claimed?view:await contact({op:"take",id:h.id,version:view.version,revision:code.revision,request});
      const claim=accepted.code?.handoffs.find(item=>item.id===h.id)?.claimed;
      if(!claim?.here) throw Error("其他设备已接手，请刷新");
      const exists=await fs.lstat(target).catch(e=>{if(e.code!=="ENOENT") throw e;return null;});
      if(!exists) await git(root,["worktree","add","--detach",target,d.commit]);
      else if(!exists.isDirectory() || exists.isSymbolicLink()) throw Error("接手工作区需人工核对");
      const tree=await inspectGit(target);
      if(tree.head!==d.commit || tree.dirty) throw Error("接手目录已变化，请核对原草稿");
      const draft=await saveDraft({id:h.id,agent:p.agent,prompt,commit:d.commit,workDir:target});
      return {status:"taken",draft};
    };
  } else if(p.kind==="trial") {
    const l=find(p.left),r=find(p.right);
    if(l.id===r.id) throw Error("请选择两份交付");
    const verify=async()=>{
      for(const d of [l,r]) if(await headAt(root,p.remote,d.branch)!==d.commit)
        throw Error("分支已移动，先前证据需重新核对");
    };
    await verify();
    const [left,right]=await Promise.all([l,r].map(d=>changesFor(root,code,d.commit)));
    Object.assign(details,{left:l.commit,right:r.commit,overlap:left.filter(f=>right.includes(f))});
    apply=async()=>{
      const result=await trial(root,l.commit,r.commit,code.baseline);
      await verify();
      return result;
    };
  }
  if(!apply) throw Error("不支持的代码操作");
  const stamp=digest([view.confirm,project.revision,request,p,target,details,files?.map(f=>f.version)]);
  if(a.op==="preview") return {confirm:stamp,details};
  if(a.confirm!==stamp) throw Error("交付预览已变化，请重新核对");
  const lock=mutation?await ctx.service.workspaceLocks.acquire({workspaceDir:root,jobId:"board-"+request,controller:"local-cli"}):null;
  try {
    await guard();
    if(mutation) await canEdit();
    if(p.remote && target!==await endpoint(root,p.remote)) throw Error("远端配置变化");
    return await apply();
  } finally {
    if(lock) await ctx.service.workspaceLocks.release({lockId:lock.lockId});
  }
}
