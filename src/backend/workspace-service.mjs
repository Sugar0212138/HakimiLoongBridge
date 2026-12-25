import http from "node:http";
import path from "node:path";
import {z} from "zod";
import {readJSON} from "./storage.mjs";
import {roomId,credential} from "./collaboration-room.mjs";
import {nodeOperation,settings,nodeAction} from "./workspace-node.mjs";

const endpoint="/bridge/workspace/v1";
const address=z.object({port:z.number().int().min(1).max(65535),node:roomId,key:credential}).strict();
async function packet(stream,max) {
  const chunks=[];
  let bytes=0;
  for await(const chunk of stream) {
    if((bytes+=chunk.length)>max) throw Error("数据超限");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export async function startWorkspaceNode(dir,port=0) {
  await settings(dir);
  const server=http.createServer({requestTimeout:12000,headersTimeout:8000,maxHeaderSize:4096},async(req,res)=>{
    function reply(status,value) {
      res.writeHead(status,{"content-type":"application/json","cache-control":"no-store","connection":"close"});
      res.end(JSON.stringify(value));
    }
    const auth=/^Bearer (brg_[\w-]{43})$/.exec(req.headers.authorization||"");
    if(req.method!=="POST" || req.url!==endpoint || req.headers.origin!==undefined ||
      req.headers["content-type"]!=="application/json" || !auth) return reply(403,{});
    try {
      reply(200,await nodeOperation(dir,auth[1],await packet(req,8192)));
    } catch(e) {
      const safe=e.constructor===Error && /^[\p{Script=Han} ，。、/a-zA-Z]+$/u.test(e.message);
      reply(403,{error:safe?e.message:"请求未获准或节点配置待核对"});
    }
  });
  server.maxConnections=12;
  server.setTimeout(60000,s=>s.destroy());
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(port,"127.0.0.1",()=>{server.off("error",reject);resolve();});
  });
  return {port:server.address().port,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}

export async function contactWorkspace(dir,view,input,expected,position) {
  const {me:member,device,room,card,code}=view;
  const registered=position?await (await import("./center-devices.mjs")).resolveDevicePosition(dir,device,position):
    await readJSON(path.join(dir,"workspace-nodes",roomId.parse(device)+".json"),null);
  if(!registered) throw Error("此设备尚未单独登记服务器，可继续本机开发和 Git 交付");
  const {port,node,key,pin}=(position?address.extend({pin:z.string()}):address).parse(registered);
  if(expected && expected!==node) throw Error("执行节点已变化，请核对原设备");
  const action=nodeAction.parse(input);
  const data=await sendWorkspace(port,key,{node,member,device,room,card,repository:code.repository,baseline:code.baseline,action,pin},
    action.kind==="status"&&expected===node);
  if(data?.node!==node || data.baseline!==code.baseline) throw Error("节点身份或基线不符");
  return data;
}

export function discoverWorkspace(connection,device,expected,withdraw,summary,details={}) {
  const {port,key,node}=address.parse(connection);
  return sendWorkspace(port,key,{node,device:roomId.parse(device),action:{kind:"directory",expected,withdraw,summary,...details}},true,5000);
}

async function sendWorkspace(port,key,payload,recognizeOffline,timeout=60000) {
  const body=Buffer.from(JSON.stringify(payload));
  let data,res;
  try {
    res=await new Promise((resolve,reject)=>{
      const req=http.request({host:"127.0.0.1",port,path:endpoint,method:"POST",agent:false,
        signal:AbortSignal.timeout(timeout),headers:{"content-type":"application/json","content-length":body.length,
          authorization:"Bearer "+key}},resolve);
      req.once("error",reject);
      req.end(body);
    });
    data=await packet(res,2097152);
  } catch(cause) {
    const error=Error("节点不可达或回执丢失，请先查原工作区与作业编号");
    if(recognizeOffline && (res&&payload.action.kind==="directory" || !res&&
       ["ECONNREFUSED","ENETUNREACH","EHOSTUNREACH","ECONNRESET","ETIMEDOUT","ABORT_ERR"].includes(cause.code)))
      error.code="NODE_OFFLINE";
    throw error;
  }
  if(res.statusCode!==200) throw Error(String(data.error||"节点拒绝请求").slice(0,160));
  return data;
}
