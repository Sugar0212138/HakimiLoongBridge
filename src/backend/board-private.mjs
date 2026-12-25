import path from "node:path";
import fs from "node:fs/promises";
import {z} from "zod";
import {CompactEncrypt,CompactSign,compactDecrypt,compactVerify,generateKeyPair,exportPKCS8,exportSPKI,
  importPKCS8,importSPKI} from "jose";
import {roomId,requireRoom} from "./collaboration-room.mjs";
import {mailAction} from "./board-mail.mjs";
import {contactMail} from "./collaboration-hub.mjs";
import {atomicJSON,readJSON,withLock} from "./storage.mjs";
import {digest,relativePath,within} from "./harness-profile.mjs";
import {localContext} from "./harness-admin.mjs";
import {clean,original} from "./parallel-candidates.mjs";
import {git,value} from "./board-git.mjs";
import {isPathInside} from "./project-registry.mjs";

const op=(kind,fields={})=>z.object({kind:z.literal(kind),...fields}).strict();
const fp=z.string().regex(/^[0-9a-f]{24}$/);
const mode=z.enum(["summary","excerpt","transcript"]);
const hash=z.string().regex(/^[0-9a-f]{64}$/);
const text=z.string().trim().min(1).max(60000);
const file=z.string().max(400).refine(p=>relativePath(p)===p && !/\.pdf$/i.test(p));
const summary={mode,text,source:z.enum(["Codex","AGY","Gemini","other"])};
const draft={to:roomId,id:roomId,expires:z.number().int().safe(),fingerprint:fp,
  ...summary,paths:z.array(file).max(8)};
const payload=z.object({...summary,files:z.array(z.object({path:file,base:hash,text:z.string().max(64000)}).strict()).max(8)}).strict();
const operation=z.discriminatedUnion("kind",[
  op("enable"),op("list"),op("preview",draft),op("send",{...draft,confirm:hash}),
  op("receive",{id:roomId,fingerprint:fp}),op("revoke",{id:roomId}),
  op("history",{id:roomId}),op("trial",{id:roomId}),
]);
const finger=d=>digest([d.id,d.encrypt,d.verify]).slice(0,24);
const sign="ES256",wrap="ECDH-ES+A256KW",enc="A256GCM";
async function makeIdentity() {
  const options={extractable:true,crv:"P-256"};
  const box=await generateKeyPair(wrap,options);
  const signer=await generateKeyPair(sign,options);
  return {encrypt:await exportSPKI(box.publicKey),decrypt:await exportPKCS8(box.privateKey),
    verify:await exportSPKI(signer.publicKey),sign:await exportPKCS8(signer.privateKey)};
}
async function seal(me,peer,body) {
  const signed=await new CompactSign(Buffer.from(JSON.stringify(body))).setProtectedHeader({alg:sign})
    .sign(await importPKCS8(me.sign,sign));
  return new CompactEncrypt(Buffer.from(signed)).setProtectedHeader({alg:wrap,enc}).encrypt(await importSPKI(peer.encrypt,wrap));
}
async function unseal(me,peer,sealed,scope) {
  try {
    const {plaintext}=await compactDecrypt(sealed,await importPKCS8(me.decrypt,wrap),
      {keyManagementAlgorithms:[wrap],contentEncryptionAlgorithms:[enc]});
    const result=await compactVerify(plaintext,await importSPKI(peer.verify,sign),{algorithms:[sign]});
    const body=JSON.parse(Buffer.from(result.payload).toString("utf8"));
    if(body.scope!==scope) throw Error();
    return payload.parse(body.content);
  } catch {throw Error("私件签名、内容或来源不符，已停止接收");}
}
async function source(project,baseline,p) {
  if(!project.policy.enabled) throw Error("请先授权项目读取");
  const {text,version}=await original(project,p);
  const object=await value(project.root,["--literal-pathspecs","ls-tree",baseline,"--",p]);
  if(!/^100(644|755) blob /.test(object)) throw Error("仅接受基线中已有的普通文本文件");
  const before=(await git(project.root,["cat-file","blob",baseline+":"+p])).out;
  if(before.length>64000 || /[\0\ufffd]/.test(text+before) || before!==clean(project,before,0))
    throw Error("不支持的文本或基线包含需遮盖内容");
  return {text,version,before,base:digest(before)};
}
async function allowTrial(project,dir) {
  if(!project.project.allowedSandboxes.includes("workspace-write") ||
     (await project.service.store.settings()).sandbox==="read-only" || isPathInside(project.root,dir))
    throw Error("未授权在项目之外预演修改");
}
async function trial(project,dir,view,content,guard,recheck) {
  if(view.git.head!==view.code.baseline) throw Error("当前提交与原基线不符，先核对独立副本");
  if(!content.files.length) throw Error("没有附带文件");
  await allowTrial(project,dir);
  const inputs=[];
  for(const item of content.files) {
    if(!within(project.policy.write,item.path) || clean(project,item.text,0)!==item.text || item.text.includes("\0"))
      throw Error("文件敏感或路径未获授权");
    const local=await source(project,view.code.baseline,item.path);
    if(item.base!==local.base) throw Error("原基线内容不符");
    inputs.push({...item,local,conflict:local.text!==local.before && local.text!==item.text});
  }
  await guard();
  const workDir=await fs.mkdtemp(path.join(dir,"trial-"));
  const write=async(part,p,data)=>{
    const file=path.join(workDir,part,p);
    await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
    await fs.writeFile(file,data,{flag:"wx",mode:0o600});
  };
  const diff=async(part,p)=>(await git(workDir,["diff","--no-index","--no-ext-diff","--no-textconv","--",
    "base/"+p,part+"/"+p],{codes:[0,1]})).out;
  try {
    const files=[];
    for(const f of inputs) {
      await write("base",f.path,f.local.before);
      await write("draft",f.path,f.text);
      const result={path:f.path,conflict:f.conflict,diff:await diff("draft",f.path)};
      if(f.conflict) {
        // Never pass a live checkout path to Git or retain a third copy.
        await write("local",f.path,f.local.text);
        result.localDiff=await diff("local",f.path);
      }
      files.push(result);
    }
    await fs.rm(path.join(workDir,"local"),{force:true,recursive:true,maxRetries:3});
    await recheck();
    const fresh=await localContext(project.service,project.project.id);
    if(fresh.revision!==project.revision) throw Error("预演期间项目授权变化，请重新核对");
    await allowTrial(fresh,dir);
    for(const f of inputs) {
      const current=await original(fresh,f.path);
      if(current.version!==f.local.version || current.text!==f.local.text)
        throw Error("预演期间本机文件已变化，请重新核对");
    }
    return {workDir,files};
  } catch(error) {
    await fs.rm(workDir,{recursive:true,force:true,maxRetries:3});
    throw error;
  }
}

export async function privateAction(ctx,link,view,input,guard,recheck) {
  const p=operation.parse(input);
  const {card,device,room,me,code}=view;
  const dir=path.join(ctx.service.dir,"private-handoffs",link.id,card);
  const file=path.join(dir,"device.json");
  const rpc=async action=>{
    await guard();
    const packet={card,protocol:1,...action};
    const result=link.origin?await contactMail(link,packet):await mailAction(ctx.service.dir,room,link.key,packet);
    requireRoom(device===result.device && result.card===card && result.room===room,"denied");
    return result;
  };
  return withLock(file,async()=>{
    const scope=digest([room,card,me,code.repository,code.baseline]);
    let keys=await readJSON(file,null);
    if(!keys && p.kind==="enable") {
      keys={...await makeIdentity(),scope,device,received:[]};
      await atomicJSON(file,keys);
    }
    if(!keys || keys.scope!==scope || device!==keys.device) throw Error("请先在本人设备启用私有接续");
    const own=finger({...keys,id:device});
    const packet=await rpc(p.kind==="enable"?{op:"enable",encrypt:keys.encrypt,verify:keys.verify}:
      p.kind==="revoke"?{op:"revoke",id:p.id}:{op:"list"});
    const peer=id=>packet.peers.find(d=>d.id===id);
    if(!peer(device) || finger(peer(device))!==own) throw Error("本机设备指纹已发生变化");
    const received=keys.received.find(r=>r.id===p.id);
    if(["list","enable","revoke"].includes(p.kind))
      return {fingerprint:own,peers:packet.peers.filter(d=>d.id!==device).map(d=>d.id),received:keys.received,
        items:packet.items.filter(d=>!keys.received.some(r=>r.id===d.id))};
    const store=path.join(dir,p.id+".json");
    const project=await localContext(ctx.service,ctx.id);
    if(["history","trial"].includes(p.kind)) {
      requireRoom(received,"forbidden");
      const content=payload.parse(await readJSON(store));
      return p.kind==="trial"?trial(project,dir,view,content,guard,recheck):{...received,content};
    }
    if(received) throw Error("此私件已接收，禁止重复接收");
    const item=packet.items.find(m=>m.id===p.id);
    const receiving=p.kind==="receive";
    if(receiving) requireRoom(item && item.to===device,"expired");
    const address=receiving?item:{id:p.id,from:device,to:p.to,expires:p.expires};
    const other=peer(receiving?address.from:p.to);
    if(!other || other.id===device || finger(other)!==p.fingerprint) throw Error("请在对方设备核对指纹");
    const binding=digest([scope,address.id,address.from,address.to,address.expires]);
    if(receiving) {
      const {sealed}=await rpc({op:"get",id:p.id});
      const content=await unseal(keys,other,sealed,binding);
      await guard();
      requireRoom(address.expires>Date.now(),"expired");
      await atomicJSON(store,content);
      keys.received.push({...address,at:Date.now(),source:content.source,mode:content.mode});
      await atomicJSON(file,keys);
      return {content};
    }
    if(item) throw Error("此私件编号已投递，请先刷新核对");
    if(p.expires<=Date.now() || p.expires>Date.now()+86400000) throw Error("有效期应在 24 小时内");
    if(p.paths.length && view.git.head!==code.baseline) throw Error("请在原基线上选择草稿");
    const files=[];
    for(const path of p.paths) {
      if(files.some(f=>f.path.toLowerCase()===path.toLowerCase())) throw Error("文件重复");
      const {text,before,base}=await source(project,code.baseline,path);
      if(before===text) throw Error("仅可选择有修改的文本文件");
      files.push({path,text,base});
    }
    const content=payload.parse({text:clean(project,p.text,0),mode:p.mode,source:p.source,files});
    const bytes=Buffer.byteLength(JSON.stringify(content));
    if(bytes>200000) throw Error("请缩减到 200000 字节内");
    const confirm=digest([binding,project.revision,view.confirm,p.fingerprint,content]);
    if(p.kind==="preview") return {confirm,bytes,content,redacted:p.text!==content.text};
    if(p.confirm!==confirm) throw Error("预览内容、项目或权限变化，请重新确认");
    await rpc({op:"send",...address,sealed:await seal(keys,other,{scope:binding,content})});
    return {id:p.id};
  });
}
