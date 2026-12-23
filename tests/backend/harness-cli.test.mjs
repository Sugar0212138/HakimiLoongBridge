import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDirectory } from "../../src/backend/storage.mjs";
import { ProjectRegistry } from "../../src/backend/project-registry.mjs";
import { configureHarness, readPolicy, projectFolder } from "../../src/backend/harness-profile.mjs";

const run = promisify(execFile);
const cwd = fileURLToPath(new URL("../..",import.meta.url));

async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(),"bridge-harness-cli-"));
  t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:5}));
  const root = path.join(base,"test project");
  const dir = path.join(base,"selected data");
  const other = path.join(base,"wrong data");
  await fs.mkdir(root);
  const projects = new ProjectRegistry(dir);
  const command = async (script,...args) => {
    const {stdout} = await run(process.execPath,["scripts/"+script+".mjs",...args],{
      cwd,windowsHide:true,env:{...process.env,PLUGIN_DATA:other},
    });
    return JSON.parse(stdout);
  };
  return {base,root,dir,other,projects,command};
}

test("both data directory syntaxes select the explicit project, including for CLI timing and memory",async t=>{
  const {base,root,dir,other,projects,command} = await setup(t);
  assert.throws(()=>dataDirectory(["--data-dir="]),/path/);
  assert.throws(()=>dataDirectory(["--data-dir","--project","x"]),/path/);
  assert.throws(()=>dataDirectory(["--data-dir="+dir,"--data-dir",other]),/once/);
  const cli=(op,...args)=>command("harness",op,"--project","smoke","--data-dir="+dir,...args);
  const registered=await command("bridge-service","register-project","--id","smoke","--root",root,"--data-dir="+dir);
  assert.deepEqual(registered.project.allowedSandboxes,["read-only"]);
  assert.equal((await cli("status")).policy.enabled,false);
  const file=path.join(base,"local.json");
  await fs.writeFile(file,'\uFEFF'+JSON.stringify({enabled:true,callers:["local"],read:["src"]}));
  assert.deepEqual((await cli("configure","--file",file)).callers,["local"]);
  const status=await cli("timing","--expected","240","--hard","none");
  assert.deepEqual(status.timing,{expectedMinutes:240,hardLimitMinutes:null});
  assert.deepEqual((await projects.get("smoke")).longTask,status.timing);
  await assert.rejects(cli("timing","--expected","240","--hard","120"));
  assert.deepEqual((await projects.get("smoke")).longTask,status.timing);
  const cleared=await command("harness","timing","--project","smoke","--data-dir",dir,"--expected","off");
  assert.equal(cleared.timing,null);
  await fs.writeFile(file,JSON.stringify({kind:"decision",title:"test",body:"本机记录",source:"CLI"}));
  const saved=await cli("save","--file",file);
  await fs.writeFile(file,JSON.stringify({action:"browse"}));
  const workspace=await cli("workspace","--file",file);
  assert.deepEqual(workspace.projects,["smoke"]);
  assert.equal(workspace.enabled,false);
  assert.equal(workspace.knowledge[0].id,saved.id);
  const listed=await cli("memory","--query","本机");
  assert.equal(listed.records[0].id,saved.id);
  await assert.rejects(cli("delete","--id",saved.id,"--revision","999"));
  assert.equal((await cli("delete","--id",saved.id,"--revision",String(saved.revision))).deleted,true);
  assert.deepEqual((await cli("memory")).records,[]);
  await assert.rejects(fs.access(other),{code:"ENOENT"});
});

test("local workspace-write opt-in preserves caller restrictions, marker and project timing",async t=>{
  const {root,dir,projects,command}=await setup(t);
  const file=path.join(root,"identity.txt");
  await fs.writeFile(file,"smoke fixture");
  const first=await projects.register({id:"smoke",rootDir:root,description:"my project",
    allowedCallers:["local"],markerFile:"identity.txt",expectedMarkerText:"fixture",allowCrossEntryRead:false});
  await projects.setLongTask("smoke",{expectedMinutes:20,hardLimitMinutes:60});
  const cli=(...args)=>command("bridge-service","register-project","--id","smoke","--root",root,"--data-dir",dir,...args);
  await assert.rejects(cli("--allow-workspace-write","--read-only"),/Choose either/);
  await cli("--allow-workspace-write");
  const {project}=await cli();
  assert.equal(project.registrationId,first.registrationId);
  assert.equal(project.markerFile,first.markerFile);
  assert.equal(project.expectedMarkerText,first.expectedMarkerText);
  assert.deepEqual(project.allowedCallers,["local"]);
  assert.equal(project.allowCrossEntryRead,false);
  assert.equal(project.longTask.expectedMinutes,20);
  assert.equal(project.description,"my project");
  await projects.resolve("smoke",{callerId:"local",requiredSandbox:"workspace-write"});
  await assert.rejects(projects.resolve("smoke",{callerId:"other"}),/authorized/);
  await cli("--read-only");
  await assert.rejects(projects.resolve("smoke",{callerId:"local",requiredSandbox:"workspace-write"}),/not permitted/);
  await fs.writeFile(file,"different project");
  await assert.rejects(cli("--allow-workspace-write"),/identity/);
  assert.deepEqual((await projects.get("smoke")).allowedSandboxes,["read-only"]);
});

test("a root replacement followed by a return does not recover previous policy, even with equal timestamps",async t=>{
  const {base,root,dir,projects}=await setup(t);
  const id="smoke";
  const first=await projects.register({id,rootDir:root,allowedCallers:["local"],allowedSandboxes:["read-only","workspace-write"]});
  await configureHarness(dir,id,{enabled:true,callers:["local"],read:["src"],write:["src"]});
  const alternate=path.join(base,"other");
  await fs.mkdir(alternate);
  const next=await projects.register({id,rootDir:alternate});
  assert.deepEqual(next.allowedCallers,["local"]);
  assert.deepEqual(next.allowedSandboxes,["read-only"]);
  const current=await projects.register({id,rootDir:root});
  assert.notEqual(current.registrationId,first.registrationId);
  assert.notEqual(projectFolder(dir,first),projectFolder(dir,{...current,createdAt:first.createdAt}));
  assert.equal((await readPolicy(dir,current)).enabled,false);
  const legacy={...current};
  delete legacy.registrationId;
  assert.equal(projectFolder(dir,legacy),projectFolder(dir,{...legacy,registrationId:undefined}));
  await fs.writeFile(projects.file,JSON.stringify({projects:[legacy]}));
  await configureHarness(dir,id,{enabled:true,callers:["local"],read:["src"]});
  const update=await projects.register({id,rootDir:root,description:"updated"});
  assert.equal((await readPolicy(dir,update)).enabled,true);
});
