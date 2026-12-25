import {mkdtemp,mkdir,rm,readFile,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn,execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {createAppService} from "../../src/backend/app-service.mjs";
import {JobService} from "../../src/backend/job-service.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";

export async function parallelProject(t,{check=false}={}) {
  const temp=await mkdtemp(path.join(os.tmpdir(),"bridge-parallel-"));
  let cleanup;
  t.after(async()=>{await cleanup?.();await rm(temp,{recursive:true,force:true,maxRetries:5});});
  const root=path.join(temp,"project"),dir=path.join(temp,"data");
  await mkdir(path.join(root,"src"),{recursive:true});
  const write=(p,s)=>writeFile(path.join(root,p),s);
  const read=p=>readFile(path.join(root,p),"utf8");
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  const git=(...args)=>execFileSync("git",args,{cwd:root,windowsHide:true,env:{...env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:path.join(temp,"no-config")}});
  git("init","-q");
  await write("src/a.mjs","export const a=0;\n");
  await write("src/b.mjs","export const b=1;\n");
  await write("src/test.mjs",'import test from "node:test";import assert from "node:assert/strict";import {a} from "./a.mjs";test("value",()=>assert.equal(a,2));');
  git("add","src");git("-c","user.name=test","-c","user.email=test@example.org","commit","-qm","baseline");
  await write("src/a.mjs","export const a=1;\n"); // Existing unpublished change.
  await write("outside.txt","not included");
  const service=new JobService(dir,{autoStart:false,env:{}});
  await service.projects.register({id:"pilot",rootDir:root,allowedSandboxes:["read-only","workspace-write"]});
  await service.store.updateSettings({sandbox:"workspace-write"});
  await configureHarness(dir,"pilot",{enabled:true,read:["src"],write:["src"],checks:check?[{
    id:"values",label:"value",format:"node-test",executable:process.execPath,args:["--test","src/test.mjs"],inputs:["src/test.mjs"],
  }]:[]});
  const cli=path.join(temp,"fake.mjs");
  await writeFile(cli,`import fs from "node:fs";import {randomUUID} from "node:crypto";
    const emit=v=>console.log(JSON.stringify(v));
    const args=process.argv.slice(2);
    emit({type:"thread.started",thread_id:randomUUID()});
    let s="";for await(const part of process.stdin) s+=part;
    const data=JSON.parse(s.trim().split("\\n").at(-1));
    if(fs.existsSync("outside.txt") || fs.existsSync(".git")) process.exit(42);
    let reply="完成";
    if(data.options) {
      if(args[args.indexOf("--sandbox")+1]!=="read-only") process.exit(7);
      reply=JSON.stringify({summary:"复核",decisions:data.options.map(o=>({id:o.id,verdict:data.goal==="reject"?"fail":"pass",note:"已核对"}))});
    } else {
      if(args[args.indexOf("--sandbox")+1]!=="workspace-write") process.exit(8);
      if(data.assignment==="extra")fs.writeFileSync("extra.md","unexpected");
      if(data.assignment==="wait")await new Promise(r=>setTimeout(r,20000));
      if(data.assignment==="slow")await new Promise(r=>setTimeout(r,950));
      if(data.assignment==="fail")process.exit(3);
      const p=data.write[0],src=fs.readFileSync(p,"utf8");
      fs.writeFileSync(p,src.replace(/=(\\d+)/,(_,v)=>"="+(Number(v)+(data.assignment==="alt"?2:1))));
    }
    emit({type:"item.completed",item:{type:"agent_message",text:reply}});
    emit({type:"turn.completed",usage:{input_tokens:8,output_tokens:4}});
  `);
  const calls=[];
  const launch=async (_cap,args,{cwd})=>{
    const child=spawn(process.execPath,[cli,...args],{cwd,stdio:"pipe",windowsHide:true});
    const event={cwd,pid:child.pid,at:Date.now(),args};calls.push(event);
    child.on("exit",()=>{event.end=Date.now();});
    return child;
  };
  const engine={options:{env:{}},async cap(){return {found:true,flags:Object.fromEntries(
    ["--skip-git-repo-check","--ignore-user-config","--ephemeral","--sandbox","--json","-o","--config","--cd"].map(f=>["exec "+f,true]))};}};
  const app=createAppService({store:service.store,jobService:service,desktop:true,engine,overseer:engine,parallelOptions:{launch}});
  cleanup=async()=>{await app.closeParallel(true);await service.dispose();};
  const {registration}=await app.invokeAppTool("app_project_relay",{project_id:"pilot",collaboration:{op:"list"}});
  const call=(op,extra={})=>app.invokeAppTool("app_project_relay",{project_id:"pilot",parallel:{op,registration,...extra}});
  const prepare=async(mode="split",change={})=>{
    const id=randomUUID(),plan={goal:"improve",criteria:"correct",mode,minutes:30,read:[],
      a:{goal:"slow",write:["src/a.mjs"]},b:{goal:mode==="race"?"alt":"update",write:[mode==="split"?"src/b.mjs":"src/a.mjs"]},...change};
    const {confirm}=await call("preview",{id,plan});
    return {id,plan,confirm};
  };
  const wait=async(id,until=v=>!["running","cancelling"].includes(v.state))=>{
    const end=Date.now()+25000;
    while(Date.now()<end) {
      const result=await call("status",{id});
      if(until(result)) return result;
      await delay(75);
    }
    assert.fail("parallel job timed out");
  };
  return {app,service,root,dir,call,prepare,wait,calls,read,write,registration};
}
