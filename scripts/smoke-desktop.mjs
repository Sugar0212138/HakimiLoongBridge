import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,readFile,access,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {setTimeout as pause} from "node:timers/promises";
import assert from "node:assert/strict";

// Only launch a disposable CI installation. No user profile, accounts, projects
// or model credentials are inherited by the installed program.
assert.equal(process.env.GITHUB_ACTIONS,"true");
const exe=path.resolve(process.argv[2]);
const home=await mkdtemp(path.join(os.tmpdir(),"bridge-ci-"));
const profile=path.join(home,"profile");
const env={HOME:home,PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8",XDG_CONFIG_HOME:path.join(home,".config")};
for (const key of ["DISPLAY","XAUTHORITY","TMPDIR","XDG_RUNTIME_DIR"]) if(process.env[key]) env[key]=process.env[key];
const child=spawn(exe,["--user-data-dir="+profile,"--remote-debugging-address=127.0.0.1","--remote-debugging-port=0"],{
  env,cwd:home,stdio:["ignore","inherit","inherit"],
});
const exited=once(child,"exit");
let socket;
const deadline=Date.now()+45000;
async function until(fn) {
  while(Date.now()<deadline && child.exitCode===null && child.signalCode===null) {
    const value=await fn();
    if(value) return value;
    await pause(150);
  }
  throw Error("Desktop smoke failed at "+fn.name+", exit "+child.exitCode);
}
try {
  const port=await until(async function debuggerPort(){
    return Number((await readFile(path.join(profile,"DevToolsActivePort"),"utf8").catch(()=>"")).split("\n")[0]);
  });
  const page=await until(async function monitor(){
    const tabs=await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json());
    return tabs.find(t=>t.type==="page" && t.url==="bridge-app://monitor/index.html");
  });
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await once(socket,"open",{signal:AbortSignal.timeout(5000)});
  let id=0;
  const evaluate=expression=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("No renderer response")),12000);
    const request=++id;
    socket.onmessage=e=>{
      const msg=JSON.parse(e.data);
      if(msg.id!==request) return;
      clearTimeout(timer);
      if(msg.error || msg.result.exceptionDetails) reject(Error(JSON.stringify(msg.error || msg.result.exceptionDetails)));
      else resolve(msg.result.result.value);
    };
    socket.send(JSON.stringify({id:request,method:"Runtime.evaluate",params:{expression,awaitPromise:true,returnByValue:true}}));
  });
  await until(function desktopReady(){
    return evaluate('document.documentElement.dataset.desktop==="true" && !!document.querySelector("[data-collaboration-open]")');
  });
  assert.ok(await evaluate("window.codexBridgeDesktop.getDesktopSummary().then(s=>!!s)"));
  const extensions=await evaluate('window.codexBridgeDesktop.extensions({op:"list"}).then(s=>s.items.map(i=>i.id))');
  for(const id of ["bridge.checklists","bridge.pdf","bridge.evidence","bridge.materials","bridge.placement"])
    assert.ok(extensions.includes(id),"Missing packaged extension "+id);
  const status=await evaluate('window.codexBridgeDesktop.geminiWeb("status").then(s=>s.nativeStatus)');
  assert.equal(status,"waiting");
  await access(path.join(home,".gemini/antigravity/plugin_data/agy-codex-bridge/gemini-web.sqlite"));
  console.log("Packaged desktop ready. Renderer, preload, worker, extensions, SQLite and local Gemini socket verified.");
  await evaluate('setTimeout(()=>window.codexBridgeDesktop.quitApp(),100);true');
  const [code]=await Promise.race([exited,pause(12000,null,{ref:false}).then(()=>{throw Error("Quit timeout");})]);
  assert.equal(code,0);
} finally {
  socket?.close();
  if(child.exitCode===null && child.signalCode===null) {child.kill();await exited;}
  await rm(home,{recursive:true,force:true,maxRetries:3});
}
