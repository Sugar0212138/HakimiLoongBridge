import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp,realpath,rm,readFile,writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";

const chrome=[process.env.BRIDGE_TEST_CHROME,"C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p=>p && existsSync(p));
export const canInspect=!!(chrome && globalThis.WebSocket);
// Only for local fixture pages on hosts that cannot start a separate GPU
// process. Keep the normal multi-process browser as the default.
export const inProcessBrowser=process.env.BRIDGE_TEST_CHROME_IN_PROCESS==="1";

// Only this fresh browser profile sees the test binding. Actual commands run
// in the isolated project fixture, never via an Electron profile or live daemon.
async function openPage(t,{width,height,invoke}) {
  const root=await realpath(tmpdir());
  const dir=await mkdtemp(path.join(root,"bridge-board-browser-"));
  const child=spawn(chrome,["--headless","--user-data-dir="+dir,"--no-first-run","--no-default-browser-check",
    "--disable-sync","--disable-background-networking","--disable-component-update","--disable-extensions",
    "--host-resolver-rules=MAP * ~NOTFOUND",...(inProcessBrowser?["--in-process-gpu","--single-process"]:["--disable-gpu"]),
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0","about:blank"],{windowsHide:true,stdio:"ignore"});
  const exited=once(child,"exit");
  let socket;
  t.after(async()=>{
    if(socket?.readyState===1) socket.send(JSON.stringify({id:999999,method:"Browser.close"}));
    const kill=setTimeout(()=>child.kill(),3000);
    await exited;
    clearTimeout(kill);socket?.close();
    const target=await realpath(dir);
    assert.ok(path.dirname(target)===root && path.basename(target).startsWith("bridge-board-browser-"));
    await rm(target,{recursive:true,force:true,maxRetries:5});
  });
  async function until(read) {
    const end=Date.now()+12000;
    while(Date.now()<end) {
      const result=await read();
      if(result) return result;
      await delay(50);
    }
    throw Error("browser fixture timed out");
  }
  const port=await until(async()=>Number((await readFile(path.join(dir,"DevToolsActivePort"),"utf8").catch(()=>"")).split("\n")[0]));
  const page=await until(async()=> (await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json()))
    .find(p=>p.type==="page" && p.url==="about:blank"));
  socket=new WebSocket(page.webSocketDebuggerUrl);
  let id=0;
  const pending=new Map();
  const disconnected=()=>{
    for(const handler of pending.values()) handler.reject(Error("fixture browser disconnected"));
    pending.clear();
  };
  socket.onclose=disconnected;
  child.once("exit",disconnected);
  const command=(method,params={})=>new Promise((resolve,reject)=>{
    pending.set(++id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const {result,exceptionDetails}=await command("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
    if(exceptionDetails) throw Error(result.description || exceptionDetails.text);
    return result.value;
  };
  socket.onmessage=async event=>{
    const msg=JSON.parse(event.data);
    if(msg.id && pending.has(msg.id)) {
      const entry=pending.get(msg.id);
      pending.delete(msg.id);
      if(msg.error) entry.reject(Error(msg.error.message));
      else entry.resolve(msg.result);
    } else if(invoke && msg.method==="Runtime.bindingCalled") {
      const {id,name,args}=JSON.parse(msg.params.payload);
      let reply;
      try {reply={value:await invoke(name,args)};} catch(e) {reply={error:e.message};}
      if(socket.readyState===1) await evaluate("boardAnswer("+id+","+JSON.stringify(reply)+")");
    }
  };
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  return {command,evaluate,until,dir};
}

// Load only a local test document. The page supplies its own mock and
// writes a JSON receipt to <output id="result"> when the scenario finishes.
export async function inspectHtml(t,html,width=1200,height=810) {
  const {command,evaluate,until,dir}=await openPage(t,{width,height});
  const file=path.join(dir,"fixture.html");
  await writeFile(file,html);
  await command("Page.navigate",{url:pathToFileURL(file).href});
  const result=await until(async()=>{
    const value=await evaluate('document.querySelector("output#result")?.textContent');
    return value && value!=="WAIT" && value;
  });
  assert.ok(result.startsWith("{"),result);
  return JSON.parse(result);
}

export async function openBrowser(t,{mode,width,height,invoke,snapshot,pickPath=null,center=false}) {
  const {command,evaluate,until}=await openPage(t,{width,height,invoke});
  await command("Runtime.addBinding",{name:"boardInvoke"});
  const bootstrap=(mode,snapshot,pickPath,center)=>{
    window.testErrors=[];
    window.snapshotCalls=0;
    window.addEventListener("error",e=>window.testErrors.push(e.message));
    window.addEventListener("unhandledrejection",e=>window.testErrors.push(String(e.reason)));
    localStorage.setItem("bridge-frontend",mode);
    const pending=new Map();
    let id=0;
    window.boardAnswer=(id,reply)=>{
      const p=pending.get(id);
      pending.delete(id);
      if(reply.error) p.reject(Error(reply.error));
      else p.resolve(reply.value);
    };
    window.codexBridgeDesktop={
      platform:"desktop",onSummaryChange(){},onWindowStateChange(cb){window.windowState=cb;},onNavigateTab(cb){window.navigateTab=cb;},
      ...(center&&{projectCenter:args=>window.codexBridgeDesktop.invokeTool("fixture_center",args)}),
      ...(snapshot.settings.activeController==="gemini" && {
        onGeminiWeb(cb){window.geminiUpdate=cb;},
        geminiWeb:(action,payload)=>window.codexBridgeDesktop.invokeTool("fixture_gemini",{action,payload}),
      }),
      getWindowState:async()=>({visible:true,collapsed:false}),
      pickDirectory:async()=>({path:pickPath,canceled:!pickPath}),
      invokeTool:async(name,args)=>{
        if(name==="app_get_snapshot") {window.snapshotCalls++;return structuredClone(snapshot);}
        return new Promise((resolve,reject)=>{
          pending.set(++id,{resolve,reject});
          window.boardInvoke(JSON.stringify({id,name,args}));
        });
      },
    };
    window.findButton=label=>[...document.querySelectorAll("#bridge-board button")].find(b=>b.textContent===label);
    window.q=s=>document.querySelector("#bridge-board "+s);
    window.setValue=(input,value)=>{
      if(typeof input==="string") input=window.q(input);
      input.value=value;
      input.dispatchEvent(new Event("input",{bubbles:true}));
      input.dispatchEvent(new Event("change",{bubbles:true}));
    };
  };
  await command("Page.addScriptToEvaluateOnNewDocument",{source:"("+bootstrap.toString()+")("+JSON.stringify(mode)+","+JSON.stringify(snapshot)+","+JSON.stringify(pickPath)+","+JSON.stringify(center)+")"});
  await command("Page.navigate",{url:pathToFileURL(path.resolve("dist/monitor.html")).href});
  const wait=async expr=>{
    try {await until(()=>evaluate("!!("+expr+")"));}
    catch(e) {
      const status=await evaluate('JSON.stringify([document.readyState,typeof window.boardInvoke,typeof window.codexBridgeDesktop,window.testErrors?.slice(-3),document.querySelector("#bridge-board .harness-message")?.textContent])');
      throw Error(expr+" · "+e.message+" · "+status);
    }
  };
  await wait('document.documentElement?.dataset.desktop==="true" && document.readyState==="complete" && document.querySelector("[data-collaboration-open]")');
  return {evaluate,wait,command};
}
