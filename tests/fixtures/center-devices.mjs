import {randomUUID} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {atomicJSON} from "../../src/backend/storage.mjs";
import {digest} from "../../src/backend/harness-profile.mjs";
import {issueKey} from "../../src/backend/collaboration-room.mjs";
import {startWorkspaceNode} from "../../src/backend/workspace-service.mjs";
import {createProjectCenter} from "../../src/backend/project-center.mjs";

export async function centerDevices(t) {
  const root=await mkdtemp(path.join(tmpdir(),"bridge-location-"));
  const local=path.join(root,"client"),call=createProjectCenter(local);
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  async function node({host=randomUUID(),board=false,project="external",rights=["view"]}={}) {
    const dir=path.join(root,randomUUID()),key=issueKey(),device=randomUUID(),slot=board?device:randomUUID();
    const grant={device,keyHash:digest(key),rights,expires:Date.now()+600000,directory:true};
    const config={node:randomUUID(),room:randomUUID(),member:randomUUID(),card:randomUUID(),repository:randomUUID(),baseline:"1".repeat(40),
      directory:{host,registration:randomUUID(),project},alias:"test",mirror:path.join(dir,"mirror"),maxSpaces:2,maxBytes:1000000,
      maxSeconds:30,maxRuns:10,grants:[grant]};
    const write=()=>atomicJSON(path.join(dir,"node.json"),config);
    await write();
    let server=await startWorkspaceNode(dir);
    const close=async()=>{if(server){await server.close();server=null;}};
    t.after(close);
    const file=path.join(local,board?"workspace-nodes":"device-links",slot+".json");
    const point=overrides=>atomicJSON(file,{node:config.node,key,port:server?.port,...(!board&&{device}),...overrides});
    await point();
    const restart=async()=>{await close();server=await startWorkspaceNode(dir);await point();};
    const preview=()=>call({op:"previewDevice",slot:(board?"board-":"link-")+slot});
    const pair=async (name="compute",kind="server")=>call({op:"pairDevice",ticket:(await preview()).ticket,name,kind});
    return {dir,file,key,device,config,grant,write,point,close,restart,preview,pair,get port(){return server.port;}};
  }
  return {root,local,node,call,list:()=>call({op:"devices"})};
}
