import {element,field,row,entry,hint,pane,when,select,type TaskUI} from "./board-view.js";

type Ref={branch:string;commit:string};
export type NodeReceipt={node:string;instance:string;job:string;request:string};
type Space=Ref & {id:string;status:string;bytes:number;at:number;deliveryBranch?:string;delivered?:string};
type Job={id:string;status:string;epoch:number;here:boolean;space:string;commit:string;check:string;exit?:number;
  totalBytes?:number;writeError?:boolean;request?:string;
  seconds:number;bytes:number;cancel?:number;truncated?:boolean;unchanged?:boolean};
type Detail={space:string;head:string;files:string;edits:string;dirty:boolean;unpublished:boolean;confirm:string;over:boolean;bytes:number};
type Result={node:string;alias:string;os:string;at:number;rights:string[];maxBytes:number;maxSeconds:number;runsLeft:number;
  tools:string[];actions:string[];free:number;gpu?:{id:string;reserved:boolean};
  baseline:string;spaces:Space[];jobs:Job[];detail?:Detail;instance?:string;features?:string[]};
type LogPage={job:Job;log:string;next:number;length:number;instance?:string;incomplete?:boolean};
const names:Record<string,string>={reserved:"已登记",running:"执行中",unknown:"待核对",passed:"通过",failed:"未通过",
  cancelled:"已取消",changed:"版本有变化",timeout:"超时",revoked:"权限已撤销"};

const positionKey="bridge.workspace.logPositions.v1";
function positions():Map<string,number> {
  try {return new Map(JSON.parse(localStorage.getItem(positionKey)||"[]").slice(-64));}
  catch {return new Map();}
}
function remember(key:string,offset:number) {
  const saved=positions();
  saved.delete(key);
  saved.set(key,offset);
  try {localStorage.setItem(positionKey,JSON.stringify([...saved].slice(-64)));} catch {}
}
// A page can split a UTF-8 character. Leave its bytes for the next read so
// closing the panel does not discard decoder state.
function completePrefix(data:Uint8Array) {
  let i=data.length-1;
  while(i>=0 && i>=data.length-4 && (data[i]&0xc0)===0x80) i--;
  const lead=data[i];
  const width=lead>=0xf0 && lead<=0xf4?4:lead>=0xe0 && lead<0xf0?3:lead>=0xc2 && lead<0xe0?2:1;
  return i>=0 && data.length-i<width?i:data.length;
}
function logInfo(j:Job) {
  const missing=j.totalBytes===undefined?"":Math.max(0,j.totalBytes-j.bytes)+" B";
  return j.writeError?"日志写入失败，请核对原节点":j.truncated?"日志已截断，未保存 "+(missing||"部分输出"):"";
}

export function boardNode(ui:TaskUI,card:string,refs:Ref[],canDeliver:boolean,
  publish:(ref:Ref,evidence:string,receipt?:NodeReceipt)=>void) {
  const {action}=ui;
  const where=select("执行位置",{local:"本机",server:"服务器"});
  const output=element("div"),panel=element("div");
  let expected:string|undefined;
  const call=(action:Record<string,unknown>)=>ui.api<Result>("code",{card,action:{op:"node",action,expected}});
  const send=async(action:Record<string,unknown>)=>render(await call(action));
  const refresh=action("核对服务器",()=>send({kind:"status"}));
  const open=()=>{
    expected=undefined;
    output.replaceChildren();
    refresh.hidden=where.value!=="server";
    if(!refresh.hidden) output.append(hint("服务器独立授权。未登记的模型请在本机使用，再通过 Git 交付。"),
      hint("设备 "+ui.board.device+" · 成员 "+ui.board.me+" · 看板 "+ui.board.room+" · 任务 "+card));
  };
  where.addEventListener("change",open);
  panel.append(row(field("执行位置",where),refresh),output);
  open();
  function render(r:Result) {
    if(where.value!=="server") return;
    expected=r.node;
    const may=(right:string)=>r.rights.includes(right);
    output.replaceChildren(hint(r.alias+" · "+r.os+" · "+when(r.at)+" · 剩余 "+r.runsLeft+" 次检查"),
      hint("节点 "+r.node+" · 单副本上限 "+r.maxBytes+" B · 基线 "+r.baseline),
      hint("空闲 "+r.free+" · "+r.actions.join(" / ")+" · "+r.tools.join(" / ")+
        (r.gpu?" · GPU "+r.gpu.id+(r.gpu.reserved?" 已预留":" 未预留"):"")));
    if(canDeliver && may("create")) {
      const source=select("服务器分支",Object.fromEntries(refs.map((ref,i)=>[String(i),ref.branch+" · "+ref.commit.slice(0,12)])));
      const request=crypto.randomUUID();
      output.append(row(source,action("同步到独立副本",()=>send({kind:"create",request,...refs[Number(source.value)]}))));
    }
    for(const s of r.spaces.filter(s=>s.status!=="archived")) {
      const space=s.id;
      const block=pane("副本 "+s.branch+" · "+when(s.at),hint(space+" · "+s.commit));
      output.append(block);
      if(s.status!=="ready") {
        block.append(hint("创建未确认。请管理员先核对并备份原目录，再用 recover-creation 关闭中断登记。不要重复创建。"));
        continue;
      }
      if(s.delivered && s.deliveryBranch) block.append(hint("已交付到节点裸仓 "+s.deliveryBranch+" · "+s.delivered));
      block.append(action("核对差异与占用",()=>send({kind:"inspect",space})));
      const d=r.detail;
      if(!d || d.space!==space) continue;
      block.append(element("pre",d.head+"\n"+(d.files+"\n"+d.edits).trim()),hint(d.bytes+" B"+(d.over?" · 超配额，请核对节点文件":"")));
      if(d.dirty) {block.append(hint("请先在节点核对未提交和忽略的文件。"));continue;}
      const confirm=d.confirm;
      if(may("archive") && !d.unpublished) block.append(action("移入节点保留区",()=>send({kind:"archive",space,confirm})));
      if(!canDeliver || d.over) continue;
      if(may("deliver") && d.unpublished) {
        const branch=entry("bridge/…",160,"bridge/"+space);
        block.append(row(branch,action("交付到节点新分支",()=>send({kind:"deliver",branch:branch.value,space,confirm}))));
      }
      if(may("run")) {
        const check=select("固定检查",{diff:"Git 空白检查",test:"经管理员授权的 Node 测试"});
        const seconds=entry("时间上限（秒）",5,String(r.maxSeconds),"number");
        const request=crypto.randomUUID();
        block.append(row(check,field("秒",seconds),action("在节点启动",()=>send({kind:"run",space,request,
          commit:d.head,check:check.value,seconds:Number(seconds.value)}))));
      }
    }
    const saved=positions();
    for(const j of [...r.jobs].reverse()) {
      const block=pane((names[j.status]||j.status)+" · "+j.check+" · "+j.seconds+" 秒上限",hint("作业 "+j.id+" · "+j.commit+
        " · 退出码 "+(j.exit??"未知")));
      const key=[ui.board.device,card,r.node,r.instance||"v1",j.id].join("/");
      const resume=saved.get(key)??0;
      let offset=Number.isSafeInteger(resume) && resume>=0 && resume<=1048576?resume:0;
      const log=element("pre"),notice=hint(logInfo(j)),progress=hint("已读至 "+offset+" B · 上次核对已保存 "+j.bytes+" B");
      const instance=r.features?.includes("jobWatch")?r.instance:undefined;
      const read=async(start:number)=>{
        const request={kind:"read",job:j.id,offset:start,...(instance?{instance}:{})};
        const out=await ui.api<LogPage>("code",{card,action:{op:"node",action:request,expected:r.node}});
        if(!block.isConnected) return;
        const bytes=Uint8Array.from(atob(out.log),c=>c.charCodeAt(0));
        if(out.job.id!==j.id || out.job.commit!==j.commit || instance && out.instance!==instance ||
          out.next!==start+bytes.length || out.next>out.length) throw Error("日志位置或节点已变化，请重新核对");
        const streaming=["reserved","running","unknown"].includes(out.job.status);
        const n=out.next<out.length || streaming?completePrefix(bytes):bytes.length;
        const text=(start?log.textContent||"":"")+new TextDecoder().decode(bytes.subarray(0,n));
        log.textContent=text.length>65536?"…\n"+text.slice(-65536):text;
        offset=start+n;
        remember(key,offset);
        progress.textContent="已读至 "+offset+" / "+out.length+" B · "+(names[out.job.status]||out.job.status);
        notice.textContent=out.incomplete?"日志文件与回执不符，请核对原节点":logInfo(out.job);
      };
      block.append(row(action("读取后续日志",()=>read(offset)),action("从头读取日志",()=>read(0))),progress,notice,log);
      if(may("run") && ["running","reserved"].includes(j.status) && !j.cancel)
        block.append(action(j.here?"请求取消":"在本机接管",()=>send({kind:j.here?"cancel":"take",job:j.id,epoch:j.epoch})));
      if(j.cancel && j.status==="running") block.append(hint("取消待进程确认"));
      const s=r.spaces.find(s=>s.id===j.space);
      const branch=s?.delivered===j.commit?s.deliveryBranch:s?.commit===j.commit?s.branch:null;
      if(canDeliver && branch && j.commit!==r.baseline && j.unchanged && !["reserved","running","unknown"].includes(j.status))
        block.append(action("填入交付预览",()=>publish({branch,commit:j.commit},
          "节点 "+r.alias+" · "+j.check+" · "+(names[j.status]||j.status)+" · 退出码 "+(j.exit??"未知")+
          " · 作业 "+j.id+" · "+j.commit+(logInfo(j)?" · "+logInfo(j):""),
          instance && j.request?{node:r.node,instance,job:j.id,request:j.request}:undefined)));
      output.append(block);
    }
  }
  return panel;
}
