import {execFileSync} from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {JobService} from "../../src/backend/job-service.mjs";
import {createAppService} from "../../src/backend/app-service.mjs";
import {startHub} from "../../src/backend/collaboration-hub.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";

export async function boardRepository(t,{testScript}={}) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-boardgit-"));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  Object.assign(env,{GIT_CONFIG_GLOBAL:path.join(temp,"no-global"),GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"file"});
  const run=(cwd,...args)=>execFileSync("git",args,{cwd,env,encoding:"utf8",windowsHide:true,stdio:"pipe"}).trim();
  const root=path.join(temp,"project with spaces"),remote=path.join(temp,"bare.git");
  let hub;
  const services=[];
  t.after(async()=>{
    await hub?.close();
    for(const s of services) await s.dispose();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:5});
  });
  run(temp,"init","-q","-b","main",root);
  const author=dir=>{
    run(dir,"config","user.name","fixture");
    run(dir,"config","user.email","test@example.invalid");
    run(dir,"config","core.autocrlf","false");
  };
  author(root);
  await fs.writeFile(path.join(root,"code.txt"),"base\n");
  await fs.writeFile(path.join(root,"other.txt"),"start\n");
  run(root,"add","code.txt","other.txt");
  if(testScript) {
    // Reproduce the same isolated test commit on Windows and Linux without
    // sharing the checkout or accepting executable input over the wire.
    env.GIT_AUTHOR_DATE=env.GIT_COMMITTER_DATE="2026-01-01T00:00:00Z";
    await fs.writeFile(path.join(root,"fixture.test.mjs"),testScript);
    run(root,"add","fixture.test.mjs");
  }
  run(root,"commit","-qm","base");
  run(temp,"clone","--bare","--no-hardlinks",root,remote);
  run(root,"remote","add","origin",remote);
  const client=async(id,folder)=>{
    const dir=path.join(temp,id+"-data");
    const service=new JobService(dir,{autoStart:false,env:{}});
    services.push(service);
    await service.projects.register({id,rootDir:folder,allowedSandboxes:["read-only","workspace-write"]});
    await service.store.updateSettings({sandbox:"workspace-write"});
    await configureHarness(dir,id,{enabled:true,read:["."],write:["code.txt","other.txt"]});
    const app=createAppService({store:service.store,jobService:service,desktop:true,engine:{},overseer:{}});
    const invoke=collaboration=>app.invokeAppTool("app_project_relay",{project_id:id,collaboration});
    const {registration}=await invoke({op:"list"});
    let binding;
    const act=(op,args={})=>invoke({op,registration,binding,...args});
    const result=await (async()=>{
      if(folder===root) return invoke({op:"create",registration,goal:"Test",device:"Device A",name:"Alice"});
      const {invitation}=await host.act("invite",{kind:["laptop","other-device"].includes(id)?"device":"member"});
      return invoke({op:"join",registration,origin,code:invitation.code,device:"Device "+id,name:id});
    })();
    binding=result.binding;
    const write=(op,args)=>act("write",{action:{request:randomUUID(),op,...args}}).then(r=>r.board);
    const code=(op,extra={})=>act("code",{card:card.id,action:{op,...extra}});
    const bind=async()=>{
      const s=await code("inspect");
      return code("associate",{confirm:s.confirm,request:randomUUID(),target:s.code?.target||"main"});
    };
    const git=(...args)=>run(folder,...args);
    return {service,dir,root:folder,id,app,act,write,registration,binding,board:result.board,code,bind,git};
  };
  const host=await client("pilot",root);
  const {cards:[card]}=await host.write("card",{title:"demo",criteria:"test"});
  hub=await startHub({dir:host.dir,room:host.board.room,port:0});
  const origin="http://127.0.0.1:"+hub.port;
  const join=async(id="peer")=>{
    const folder=path.join(temp,id);
    run(temp,"clone","--no-hardlinks","--origin","mirror",remote,folder);
    author(folder);
    return client(id,folder);
  };
  async function restart(action) {
    const port=hub.port;
    await hub.close();
    hub=null;
    try {await action();} finally {hub=await startHub({dir:host.dir,room:host.board.room,port});}
  }
  return {temp,host,remote,card,join,run,origin,restart};
}
