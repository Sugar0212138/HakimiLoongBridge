import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile,stat,writeFile,mkdir} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {configurePackage} from "../../src/desktop/packaged.mjs";
import {resolveDesktopDataDir} from "../../src/desktop/window-state.mjs";
import {resolveNodeExecutable} from "../../src/desktop/desktop-security.mjs";
import {installChromeHost,openGeminiSocket} from "../../src/desktop/gemini-unix.mjs";
import {frame,onFrames} from "../../src/desktop/gemini-wire.mjs";

const unix=process.platform!=="win32";
async function temp(t) {
  const home=await mkdtemp(path.join(os.tmpdir(),"acb-"));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  return home;
}

test("installed data stays outside the application and respects explicit overrides",()=>{
  const dir=resolveDesktopDataDir({argv:[],env:{}});
  assert.equal(dir,path.join(os.homedir(),".gemini","antigravity","plugin_data","agy-codex-bridge"));
  assert.equal(resolveDesktopDataDir({argv:["--data-dir","testing"],env:{PLUGIN_DATA:"other"}}),path.resolve("testing"));
  assert.throws(()=>configurePackage(path.join(os.tmpdir(),"missing-bridge-bin"),{}));
});

test("packaged desktop uses a standalone Node runtime even if the app is renamed",{skip:!unix},()=>{
  const env={PATH:"/bin:.:/usr/bin"};
  configurePackage(path.dirname(path.dirname(process.execPath)),env);
  assert.equal(resolveNodeExecutable({env,execPath:"/opt/Bridge"}),process.execPath);
  assert.equal(env.PATH.split(":")[0],path.dirname(process.execPath));
  assert.ok(!env.PATH.split(":").includes("."));
});

test("only the shipped extension can start the user-level Gemini host and exchange frames",
  {skip:!unix,timeout:15000},async t=>{
    const home=await temp(t);
    const opts={home,node:process.execPath,repoRoot:process.cwd(),env:{}};
    const extension=await installChromeHost(opts);
    await installChromeHost(opts);
    const manifest=JSON.parse(await readFile(path.join(home,process.platform==="darwin" ?
      "Library/Application Support/Google/Chrome":".config/google-chrome","NativeMessagingHosts/com.acbridge.gemini.json"),"utf8"));
    const {key}=JSON.parse(await readFile(path.join(extension,"manifest.json"),"utf8"));
    const id=createHash("sha256").update(Buffer.from(key,"base64")).digest("hex").slice(0,32)
      .replace(/./g,c=>String.fromCharCode(97+parseInt(c,16)));
    const origin="chrome-extension://"+id+"/";
    assert.deepEqual(manifest.allowed_origins,[origin]);
    assert.equal((await stat(path.dirname(manifest.path))).mode&0o077,0);
    const run=arg=>spawn(manifest.path,[arg],{env:{HOME:home,PATH:"/usr/bin:/bin"}});
    const denied=run("chrome-extension://other/");
    assert.equal((await once(denied,"exit"))[0],2);
    const server=await openGeminiSocket(socket=>{
      onFrames(socket,m=>socket.write(frame({type:"pong",nonce:m.nonce})),()=>socket.destroy());
    },home);
    const host=run(origin);
    t.after(()=>{host.kill();server.close();});
    const response=new Promise((resolve,reject)=>{
      host.once("error",reject);
      host.once("exit",code=>reject(Error("host exited "+code)));
      onFrames(host.stdout,resolve,reject);
    });
    host.stdin.write(frame({type:"ping",nonce:"isolated"}));
    assert.deepEqual(await response,{type:"pong",nonce:"isolated"});
    host.stdin.end();
    await once(host,"exit");
    server.close();
  });

test("Unix transport does not replace a regular file or use an insecure socket directory",{skip:!unix},async t=>{
  const home=await temp(t),dir=path.join(home,".acbridge-gemini");
  await mkdir(dir,{mode:0o700});
  const file=path.join(dir,"channel.sock");
  await writeFile(file,"preserve");
  await assert.rejects(openGeminiSocket(()=>{},home),/已占用/);
  assert.equal(await readFile(file,"utf8"),"preserve");
});
