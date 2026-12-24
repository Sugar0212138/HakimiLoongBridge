import { existsSync, mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { parseAgyModelsOutput } from "../../src/backend/overseer-manager.mjs";
import { inProcessBrowser,inspectHtml } from "../fixtures/board-browser.mjs";

const chrome=[process.env.BRIDGE_TEST_CHROME,"C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p=>p && existsSync(p));

function inspect(dir,mode,html) {
  const file=join(dir,mode+".html");
  writeFileSync(file,html);
  const args=["--headless","--user-data-dir="+join(dir,mode),"--no-first-run","--no-default-browser-check",
    "--disable-sync","--disable-background-networking","--disable-component-update","--disable-extensions","--disable-gpu",
    "--host-resolver-rules=MAP * ~NOTFOUND","--virtual-time-budget=2400","--dump-dom",pathToFileURL(file).href];
  const r=spawnSync(chrome,args,{encoding:"utf8",windowsHide:true,timeout:30000,maxBuffer:10000000});
  assert.equal(r.status,0,r.error?.message || r.stderr?.slice(-400));
  const result=r.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
  assert.ok(result?.startsWith("{"),result || "missing browser receipt");
  return JSON.parse(result);
}

function mountedPicker(mode,snap,catalog) {
  const head=`<output id="result">WAIT</output><script>
  const out=document.querySelector("#result");
  onerror=msg=>out.textContent="ERROR "+msg;
  localStorage.setItem("bridge-frontend","${mode}");
  let snap=${JSON.stringify(snap)}, count=0,sel="",unexpected=[];
  window.codexBridgeDesktop={platform:"desktop",onSummaryChange(){},onWindowStateChange(){},onNavigateTab(){},
    getWindowState:async()=>({visible:true,collapsed:false}),
    invokeTool:async(name,args)=>{
      if(name==="app_get_snapshot" && args.refresh_models){
        const previous=structuredClone(snap);
        snap.overseerModels=${JSON.stringify(catalog)};
        // Drop exactly one catalog delivery in the desktop test double.
        if(++count===1) return previous;
      } else if(name==="app_update_settings" && args.overseerModel) sel=snap.settings.overseerModel=args.overseerModel;
      else if(name!=="app_get_snapshot") unexpected.push(name);
      return structuredClone(snap);
    }};
  window.addEventListener("load",()=>setTimeout(async()=>{
    try{
      const q=s=>document.querySelector(s), studio="${mode}"==="studio";
      const input=q(studio?"#st-new-input":"#ov-new-prompt");
      input.value="test draft";
      if(studio) q("#st-new-ov-cfg").click();
      const family=q(studio?"#st-pop-ov-family":"#sel-ov-new-family");
      const tier=q(studio?"#st-pop-ov-tier":"#sel-ov-new-model");
      const prev=tier.value;
      const settle=()=>new Promise(r=>setTimeout(r,100));
      const refresh=async()=>{
        q(studio?".st-popover [data-refresh-agy-models]":"[data-refresh-agy-models]").click();
        await settle();
        return {backend:snap.overseerModels.map(m=>m.id),rows:Array.from(family.options,o=>o.value)};
      };
      const before=await refresh(), after=await refresh();
      family.value="Gemini Helium";family.dispatchEvent(new Event("change",{bubbles:true}));
      await settle();
      out.textContent=JSON.stringify({before,after,prev,tier:tier.value,count,sel,unexpected,
        draft:input.isConnected && family.isConnected && tier.isConnected && input.value});
    } catch(e){out.textContent="error "+e.stack.slice(0,320)}
  },220));
  </script>`;
  const page=readFileSync("dist/monitor.html","utf8");
  return page.replace('<script type="module">',()=>head+'<script type="module">');
}

test("open AGY selectors detect a lost catalog update and recover on Studio and Classic",
  {skip:!chrome && "BRIDGE_TEST_CHROME is required for browser verification"},async t=>{
    const tmp=realpathSync(tmpdir()), dir=mkdtempSync(join(tmp,"bridge-picker-check-"));
    t.after(()=>{
      const target=realpathSync(dir);
      assert.ok(dirname(target)===tmp && basename(target).startsWith("bridge-picker-check-"));
      rmSync(target,{recursive:true,force:true,maxRetries:5});
    });
    const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
    const sandbox=vm.createContext({});
    vm.runInContext(bundle.outputFiles[0].text,sandbox);
    const snap=sandbox.data.MOCK_SNAPSHOT;
    snap.overseerThreads=[];
    snap.settings.overseerModel="gemini-4-neon-high";
    const old="gemini-4-neon-high\tGemini Neon (High)\n";
    snap.overseerModels=parseAgyModelsOutput(old);
    const catalog=parseAgyModelsOutput(old+"gemini-helium-high\tGemini Helium (High)\n");
    const check=receipt=>assert.ok(receipt.rows.includes("Gemini Helium"),"stale open model selector");
    for(const mode of ["studio","classic"]){
      const html=mountedPicker(mode,snap,catalog);
      const r=inProcessBrowser ? await inspectHtml(t,html) : inspect(dir,mode,html);
      assert.equal(r.count,2);
      assert.equal(r.prev,"gemini-4-neon-high");
      assert.deepEqual(r.before.backend,["gemini-4-neon-high","gemini-helium-high"]);
      assert.deepEqual(r.before.backend,r.after.backend);
      assert.deepEqual(r.before.rows,["","Gemini Neon"]);
      assert.throws(()=>check(r.before),{code:"ERR_ASSERTION",message:"stale open model selector"});
      check(r.after);
      assert.equal(r.tier,"gemini-helium-high");
      if(mode==="studio") assert.equal(r.sel,r.tier);
      assert.equal(r.draft,"test draft");
      assert.deepEqual(r.unexpected,[]);
      t.diagnostic(JSON.stringify({mode,...r}));
    }
  });
