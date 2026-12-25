import {startWorkspaceNode} from "../src/backend/workspace-service.mjs";
import {issueKey} from "../src/backend/collaboration-room.mjs";
import {digest} from "../src/backend/harness-profile.mjs";
import {spawn} from "node:child_process";

const [folder,port,alias,remote]=process.argv.slice(2);
if(folder==="issue-key") {
  const key=issueKey();
  console.log(JSON.stringify({key,keyHash:digest(key)}));
} else if(folder==="recover-creation") {
  const [,dir,space,flag,confirm,...extra]=process.argv.slice(2);
  if(!dir || !space || extra.length || flag!==undefined && (flag!=="--confirm" || !confirm))
    throw Error("用法 node scripts/workspace-node.mjs recover-creation <节点目录> <副本编号> [--confirm <预览摘要>]");
  const {recoverCreation}=await import("../src/backend/workspace-node.mjs");
  console.log(JSON.stringify(await recoverCreation(dir,space,confirm)));
} else {
  if(!folder || !/^[0-9]{1,5}$/.test(port) || Number(port)<1 || Number(port)>65535)
    throw Error("用法 node scripts/workspace-node.mjs <节点目录> <回环端口>");
  const service=await startWorkspaceNode(folder,Number(port));
  console.log("工作区服务已启动 127.0.0.1 "+service.port);
  let tunnel;
  if(alias || remote) {
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(alias||"") ||
      !/^[1-9][0-9]{0,4}$/.test(remote||"") || Number(remote)>65535) throw Error("请使用已登记的 SSH 别名和固定端口");
    tunnel=spawn("ssh",["-N","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ExitOnForwardFailure=yes",
      "-R","127.0.0.1:"+remote+":127.0.0.1:"+service.port,alias],{windowsHide:true,stdio:["ignore","ignore","inherit"]});
    tunnel.once("error",()=>{process.exitCode=1;});
    tunnel.once("close",()=>service.close());
  }
  const stop=()=>{tunnel?.kill();return service.close();};
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
}
