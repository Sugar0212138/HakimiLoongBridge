import http from "node:http";
import https from "node:https";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { RoomError, errors, credential, roomId, roomAction, roomView, pollReply,
  requireRoom, parseRoom, wireAction, checkSharedFields } from "./collaboration-room.mjs";

const loopback=host=>host==="127.0.0.1" || host==="::1" || host==="[::1]";
const route=id=>"/bridge/board/v1/"+parseRoom(roomId,id);
const maxRequest=32*1024;
const maxResponse=32*1024*1024;
export function hubOrigin(value) {
  let url;
  try { url=new URL(value); } catch { throw new RoomError("invalid"); }
  if(url.username || url.password || url.pathname!=="/" || url.search || url.hash ||
     !/^https?:\/\/[^/?#\\\s@]+\/?$/.test(value) ||
     !(url.protocol==="https:" || url.protocol==="http:" && loopback(url.hostname)))
    throw Error("请填写可信的 HTTPS 协作服务地址。本机可用 http://127.0.0.1 加端口。");
  return url.origin;
}

async function readPacket(stream,limit) {
  const chunks=[];
  let size=0;
  for await (const part of stream) {
    size+=part.length;
    requireRoom(size<=limit);
    chunks.push(part);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new RoomError("invalid"); }
}

// A listener serves exactly one explicitly named board. No discovery, browser
// origins, redirects, desktop routes, file serving or work queue access.
export async function startHub({dir,room,host="127.0.0.1",port=8796,tls}) {
  requireRoom(Number.isInteger(port) && port>=0 && port<=65535 && typeof host==="string" && host.length>0);
  if(!loopback(host) && !(tls?.cert && tls?.key))
    throw Error("跨电脑监听需要 HTTPS 证书和私钥。本机可用 127.0.0.1。");
  const endpoint=route(room);
  const file=path.join(dir,"collaboration",room+".json");
  if(!await fs.stat(file).then(s=>s.isFile()).catch(()=>false)) throw Error("此数据目录中没有指定的本地看板。");
  let pending=0;
  const handler=async(req,res)=>{
    const send=(status,body)=>{
      res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store",
        "x-content-type-options":"nosniff","connection":"close"});
      res.end(JSON.stringify(body));
    };
    if(req.method!=="POST" || req.url!==endpoint || req.headers.origin!==undefined)
      return send(404,{error:"denied"});
    const auth=/^Bearer (brg_[\w-]{43})$/.exec(req.headers.authorization || "");
    if(!auth) return send(403,{error:"denied"});
    if(req.headers["content-type"]!=="application/json" || Number(req.headers["content-length"])>maxRequest)
      return send(400,{error:"invalid"});
    if(pending>=24) return send(503,{error:"offline"});
    pending++;
    try {
      const action=await readPacket(req,maxRequest);
      send(200,await roomAction(dir,room,auth[1],action));
    } catch(e) {
      const code=e instanceof RoomError ? e.code : "offline";
      send(["denied","forbidden"].includes(code)?403:code==="offline"?503:400,{error:code});
    } finally { pending--; }
  };
  const config={requestTimeout:12_000,headersTimeout:8000,maxHeaderSize:4096};
  const server=tls ? https.createServer({...config,cert:tls.cert,key:tls.key,minVersion:"TLSv1.2"},handler)
    : http.createServer(config,handler);
  server.maxConnections=64;
  server.setTimeout(15_000,socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(port,host,()=>{server.off("error",reject);resolve();});
  });
  const bound=server.address();
  return {
    port:bound.port,room,
    close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}),
  };
}

const packet=z.union([pollReply,roomView]);
export async function contactHub({origin,room,key},action) {
  const url=new URL(route(room),hubOrigin(origin));
  const token=parseRoom(credential,key);
  const body=parseRoom(wireAction,action);
  checkSharedFields(body);
  const payload=Buffer.from(JSON.stringify(body));
  requireRoom(payload.length<=maxRequest);
  const transport=url.protocol==="https:"?https:http;
  try {
    // No redirect following, cookies, or TLS verification exceptions.
    const res=await new Promise((resolve,reject)=>{
      const req=transport.request(url,{agent:false,method:"POST",signal:AbortSignal.timeout(10_000),
        rejectUnauthorized:true,headers:{"content-type":"application/json","content-length":payload.length,
          authorization:"Bearer "+token}},resolve);
      req.on("error",reject);
      req.end(payload);
    });
    if(!res.headers["content-type"]?.startsWith("application/json") || res.statusCode>=300 && res.statusCode<400) {
      res.destroy();
      throw new RoomError("offline");
    }
    const data=await readPacket(res,res.statusCode===200?maxResponse:1024);
    if(res.statusCode!==200) {
      throw new RoomError(typeof data?.error==="string" && Object.hasOwn(errors,data.error)?data.error:"offline");
    }
    const result=parseRoom(packet,data);
    requireRoom(result.room===room && (!result.unchanged || body.op==="sync" && body.since===result.revision));
    return result;
  } catch(e) {
    if(e instanceof RoomError) throw e;
    throw new RoomError("offline");
  }
}
