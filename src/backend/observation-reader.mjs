// Node-local sampling. No external command, model call or always-on log tail.
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {roomId} from "./collaboration-room.mjs";
import {digest} from "./harness-profile.mjs";
import {redactText} from "./redactor.mjs";

const counters=()=>os.cpus().reduce(([total,idle],c)=>[total+Object.values(c.times).reduce((s,v)=>s+v,0),idle+c.times.idle],[0,0]);
async function machineMetrics(gpu=false) {
  const [all,idle]=counters();
  await delay(80);
  const [end,rest]=counters();
  const cpu=end>all?Math.min(100,Math.max(0,Math.round(100*(1-(rest-idle)/(end-all))))):null;
  return {kind:"metrics",at:Date.now(),cpu,total:os.totalmem(),free:os.freemem(),gpu:!!gpu,utilization:null};
}

const size=16384;
const changed=()=>{throw Error("日志文件已变化，请核对原作业");};
async function logWindow(dir,job,{cursor,tail}) {
  const file=path.join(dir,roomId.parse(job.id)+".log");
  const stat=await fs.lstat(file).catch(e=>{if(e.code!=="ENOENT")throw e;});
  if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024))changed();
  const handle=stat?await fs.open(file,"r"):null;
  try {
    const identity=stat?[stat.dev,stat.ino,stat.birthtimeMs]:[];
    const length=stat?.size||0;
    const read=async(offset,n)=>{
      if(!n)return Buffer.alloc(0);
      const buf=Buffer.alloc(n);
      if((await handle.read(buf,0,n,offset)).bytesRead!==n)changed();
      return buf;
    };
    const revision=async n=>digest([job.id,identity,n,(await read(Math.max(0,n-64),Math.min(64,n))).toString("base64")]);
    const rotated=!!cursor&&(cursor.offset>length||cursor.revision!==await revision(cursor.offset));
    const start=rotated?0:cursor?.offset??(tail?Math.max(0,length-size):0);
    const buf=await read(start,Math.min(length-start,size));
    let skip=0;
    if(start&&(await read(start-1,1))[0]!==10) {
      const newline=buf.indexOf(10);
      skip=newline<0?buf.length:newline+1;
    }
    const active=["running","reserved","unknown"].includes(job.status);
    let n=buf.length,gap=!!skip||rotated||!!job.writeError||!!job.truncated||!active&&length!==job.bytes;
    // Redact whole lines only. Hold an unfinished line, and explicitly report
    // an omitted oversize line instead of leaking the second half of a token.
    if(n===size||active) {
      const end=buf.lastIndexOf(10)+1;
      if(end)n=end;
      else if(n===size){gap=true;skip=n;}
      else n=0;
    }
    let body="";
    try {body=new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(skip,n));}
    catch {gap=true;}
    if(/-----\s*(?:BEGIN|END) .*PRIVATE KEY|^[A-Za-z0-9+/]{48,}={0,2}\r?$/m.test(body)) {
      body="[已隐藏可能的密钥材料]";gap=true;
    }
    body=redactText(body,{projectRoot:dir,maxChars:32768});
    const next=start+n;
    const result={kind:"logs",job:job.id,body,start,length,rotated,incomplete:gap,
      pending:active&&next<length&&n===0,cursor:{offset:next,revision:await revision(next)}};
    if(handle) {
      const after=await handle.stat();
      if(after.dev!==stat.dev||after.ino!==stat.ino||after.size<length)changed();
    }
    return result;
  } finally {await handle?.close();}
}

export async function observe(input,{remote,dir,job,gpu},ctx) {
  await ctx.check();
  if(remote)return remote();
  if(input.kind==="metrics")return machineMetrics(gpu);
  if(!job||input.job!==job.id)throw Error("无法核对原作业");
  return logWindow(dir,job,input);
}
