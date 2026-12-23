import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveDesktopDataDir } from "../src/desktop/window-state.mjs";
import { startHub } from "../src/backend/collaboration-hub.mjs";

const help=[
  "通过单独的端口共享一个已在桌面创建的看板。按 Ctrl+C 停止。",
  "npm.cmd run collaboration -- --room <看板 ID> [--data-dir <Bridge 数据目录>] [--port 8796]",
  "跨电脑直连需指定 --host <监听地址> --cert <证书链 PEM> --key <私钥 PEM>，客户端使用证书对应的 HTTPS 地址。",
  "默认只监听 127.0.0.1。邀请成员和配对设备均在本机桌面的协作看板中操作。",
].join("\n");

async function main() {
  const argv=process.argv.slice(2);
  const {values}=parseArgs({args:argv,options:{...Object.fromEntries(
    ["room","port","host","cert","key","data-dir"].map(name=>[name,{type:"string"}])),
    help:{type:"boolean"}}});
  if(values.help) return console.log(help);
  if(!values.room) throw Error(help);
  if(Boolean(values.key)!==Boolean(values.cert)) throw Error("请同时指定 --cert 和 --key。");
  const dir=resolveDesktopDataDir({argv,repoRoot:fileURLToPath(new URL("../",import.meta.url))});
  const tls=values.cert?{cert:await readFile(values.cert),key:await readFile(values.key)}:undefined;
  const host=values.host || "127.0.0.1";
  const hub=await startHub({dir,room:values.room,host,port:Number(values.port || 8796),tls});
  console.log("Bridge 看板服务已启动",tls?"HTTPS":"HTTP",host,hub.port);
  const stop=async()=>{await hub.close();};
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
}
main().catch(error=>{
  console.error(error.code==="EADDRINUSE"?"端口已被占用，请更换端口或停止已有服务。":error.message);
  process.exitCode=1;
});
