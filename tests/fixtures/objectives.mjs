import fs from "node:fs/promises";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {boardRepository} from "./board-repository.mjs";
import {configureHarness} from "../../src/backend/harness-profile.mjs";

export async function objectives(t,purpose="career",repository) {
  const f=await boardRepository(t,repository);
  const {host,temp,run}=f;
  const {dir,service,registration}=host;
  const add=async(id,folder)=>{
    await service.projects.register({id,rootDir:folder,allowedSandboxes:["read-only","workspace-write"]});
    await configureHarness(dir,id,{enabled:true,workspace:true,read:["."],write:["code.txt","paper.md"]});
  };
  const paper=path.join(temp,"papers"),other=path.join(temp,"alternate",path.basename(host.root));
  await fs.mkdir(paper);
  await fs.mkdir(path.dirname(other));
  await fs.writeFile(path.join(paper,"paper.md"),"GPU simulated 42\nmaterial\n");
  run(temp,"init","-q","-b","main",other);
  await fs.writeFile(path.join(other,"code.txt"),"delivery tests\n");
  run(other,"add","code.txt");
  run(other,"-c","user.name=fixture","-c","user.email=test@example.invalid","commit","-qm","init");
  await add("paper",paper);
  await add("bridge",other);
  await configureHarness(dir,host.id,{workspace:true});
  const call=action=>host.app.invokeAppTool("app_project_relay",{project_id:host.id,
    collaboration:{op:"objective",registration,action}});
  const input={kind:"new",purpose,id:randomUUID(),goal:"test objective",requirements:["CUDA","delivery","distributed"]};
  const goal=await call(input);
  const act=(kind,fields={})=>call({kind,id:goal.id,revision:goal.revision,...fields});
  const attach=async(project,alias,more={})=>{
    const spec={project,alias,location:"local",input:project==="paper"?"files":"git",
      paths:[project==="paper"?"paper.md":"code.txt"],...more};
    const {confirm}=await act("preview",spec);
    return act("bind",{...spec,confirm});
  };
  const citation=(s,overrides={})=>({source:s.id,path:s.paths[0],requirement:"CUDA",question:"performance?",start:1,
    claim:"simulation",limit:"not measured",type:s.project==="paper"?"paper":"test",experiment:"fixture.run",experimentVersion:"v1",
    value:"42",expires:Date.now()+600000,shareQuote:false,...overrides});
  async function approve(spec) {
    const preview=await act("offer",spec);
    const {reference}=await act("approve",{...spec,confirm:preview.confirm});
    return {reference,preview};
  }
  return {...f,paper,other,act,add,goal,call,input,attach,approve,citation};
}
