import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const origin="chrome-extension://ijkpkjedecjhhlcgmaghlmfkfoekchpa/";
const name="com.acbridge.gemini";

async function privateDirectory(dir) {
  await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST") throw e;});
  const st=await fs.lstat(dir);
  if(!st.isDirectory() || st.uid!==process.getuid() || (st.mode&0o077)) throw Error("Gemini 连接目录必须由当前用户独占");
  return dir;
}

export async function openGeminiSocket(accept,home=os.homedir()) {
  const root=await privateDirectory(path.join(home,".acbridge-gemini"));
  const file=path.join(root,"channel.sock");
  if(Buffer.byteLength(file)>103) throw Error("Gemini 连接路径过长");
  const previous=await fs.lstat(file).catch(e=>{if(e.code!=="ENOENT") throw e;});
  if(previous) {
    if(!previous.isSocket() || previous.uid!==process.getuid()) throw Error("Gemini 连接路径已占用");
    const stale=await new Promise(resolve=>{
      const probe=net.connect(file);
      probe.once("connect",()=>{probe.destroy();resolve(false);});
      probe.once("error",e=>resolve(e.code==="ECONNREFUSED"));
      probe.setTimeout(1000,()=>{probe.destroy();resolve(false);});
    });
    if(!stale || (await fs.lstat(file)).ino!==previous.ino) throw Error("已有 Bridge 正在连接 Gemini");
    await fs.unlink(file);
  }
  const server=net.createServer(socket=>{
    socket.on("error",()=>socket.destroy());
    accept(socket);
  });
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(file,resolve);
  });
  return server;
}

async function replace(file,write) {
  const tmp=file+"."+randomUUID();
  try {await write(tmp);await fs.rename(tmp,file);}
  finally {await fs.unlink(tmp).catch(()=>{});}
}

// Only called from a user-confirmed tray action. Store the extension outside
// the read-only app directory so that AppImage remounts keep a stable path.
export async function installChromeHost({node,repoRoot,home=os.homedir(),platform=process.platform,env=process.env}) {
  const root=await privateDirectory(path.join(home,".acbridge-gemini"));
  const ext=await privateDirectory(path.join(root,"extension"));
  const config=platform==="darwin" ? path.join(home,"Library/Application Support/Google/Chrome")
    : path.join(env.XDG_CONFIG_HOME || path.join(home,".config"),"google-chrome");
  if(!path.isAbsolute(config)) throw Error("Chrome 配置目录必须是绝对路径");
  const dir=path.join(config,"NativeMessagingHosts");
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const manifest=path.join(dir,name+".json");
  const host=path.join(root,"host");
  const prior=await fs.readFile(manifest,"utf8").catch(e=>{if(e.code!=="ENOENT") throw e;});
  if(prior!==undefined && JSON.parse(prior).path!==host) throw Error("Chrome 已登记其他同名连接，请先核对本机配置");
  const copy=(src,dest)=>replace(dest,tmp=>fs.copyFile(src,tmp));
  for(const file of ["manifest.json","deletions.js","page.js","usage.js","worker.js","popup.js","popup.html"])
    await copy(path.join(repoRoot,"chrome/gemini",file),path.join(ext,file));
  await copy(path.join(repoRoot,"src/desktop/gemini-host.mjs"),path.join(root,"host.mjs"));
  const binary=path.join(root,"node");
  if(env.APPIMAGE) {
    await copy(node,binary);
    await copy(path.join(path.dirname(node),"LICENSE"),path.join(root,"LICENSE"));
  } else await replace(binary,tmp=>fs.symlink(node,tmp));
  await replace(host,tmp=>fs.writeFile(tmp,'#!/bin/sh\nexec "$HOME/.acbridge-gemini/node" "$HOME/.acbridge-gemini/host.mjs" "$@"\n',{mode:0o700}));
  await replace(manifest,tmp=>fs.writeFile(tmp,JSON.stringify({name,description:"ACBridge Gemini conversation",
    path:host,type:"stdio",allowed_origins:[origin]},null,2),{mode:0o600}));
  return ext;
}
