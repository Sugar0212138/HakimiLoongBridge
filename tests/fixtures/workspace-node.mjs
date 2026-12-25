import {randomUUID} from "node:crypto";
import path from "node:path";
import {issueKey} from "../../src/backend/collaboration-room.mjs";
import {digest} from "../../src/backend/harness-profile.mjs";
import {atomicJSON} from "../../src/backend/storage.mjs";
import {nodeOperation} from "../../src/backend/workspace-node.mjs";

export async function registerNode(f,person,other=[]) {
  const v=await person.code("inspect");
  const node=randomUUID(),dir=path.join(f.temp,node);
  const scope={node,room:v.room,member:v.me,card:f.card.id,repository:v.code.repository,baseline:v.code.baseline};
  const grants=[];
  function device(id) {
    const key=issueKey();
    grants.push({device:id,keyHash:digest(key),rights:["view","run","create","deliver","archive"],expires:Date.now()+600000});
    return {key,id,request:(action,override={})=>nodeOperation(dir,key,{...scope,device:id,action,...override})};
  }
  const a=device(v.device),others=other.map(device);
  const config={...scope,alias:"simulation",mirror:f.remote,maxSpaces:1,maxBytes:10000000,grants,
    allowedTests:[scope.baseline],maxSeconds:30,maxRuns:5};
  const write=()=>atomicJSON(path.join(dir,"node.json"),config);
  await write();
  const create={kind:"create",request:randomUUID(),branch:"main",commit:scope.baseline};
  const connect=(port,user,grant)=>atomicJSON(path.join(user.dir,"workspace-nodes",grant.id+".json"),{port,key:grant.key,node});
  return {dir,a,others,config,write,scope,create,connect,space:create.request};
}
