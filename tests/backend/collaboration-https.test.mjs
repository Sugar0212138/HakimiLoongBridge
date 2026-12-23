import test from "node:test";
import assert from "node:assert/strict";
import { execFile,spawn,spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createRoom,issueKey,roomAction } from "../../src/backend/collaboration-room.mjs";
import { contactHub } from "../../src/backend/collaboration-hub.mjs";
import { digest } from "../../src/backend/harness-profile.mjs";

const openssl=spawnSync("openssl",["version"],{windowsHide:true,encoding:"utf8"});
test("standalone HTTPS CLI uses its own listener and trusted clients can join without disabling certificate checks",
  {skip:!/^OpenSSL (?:1\.1\.1|[3-9])/.test(openssl.stdout || "") && "needs OpenSSL with -addext",timeout:30000},async t=>{
    const dir=await mkdtemp(path.join(tmpdir(),"bridge-board-tls-"));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
    const cert=path.join(dir,"localhost.pem"),key=path.join(dir,"localhost-key.pem");
    await promisify(execFile)("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,
      "-out",cert,"-days","1","-subj","/CN=bridge-test","-addext","subjectAltName=IP:127.0.0.1"],{windowsHide:true});
    const initial=await createRoom(dir,{goal:"隔离联调",name:"甲",device:"桌面"});
    const {room}=initial.board;
    const token=issueKey();
    await roomAction(dir,room,initial.key,{op:"invite",kind:"member",request:randomUUID(),keyHash:digest(token)});
    const server=spawn(process.execPath,["scripts/collaboration.mjs","--room",room,"--data-dir",dir,
      "--host","127.0.0.1","--port","0","--cert",cert,"--key",key],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
    const stopped=once(server,"exit");
    t.after(async()=>{if(server.exitCode===null) server.kill();await stopped;});
    const lines=createInterface({input:server.stdout});
    const [line]=await Promise.race([once(lines,"line"),stopped.then(()=>{throw Error("CLI stopped early");})]);
    assert.match(line,/HTTPS 127\.0\.0\.1 \d+$/);
    assert.ok(!line.includes(token) && !line.includes(dir));
    const origin="https://127.0.0.1:"+line.split(" ").at(-1);
    await assert.rejects(contactHub({origin,room,key:initial.key},{op:"sync"}),/连接失败/);

    // Pass the invitation over stdin and the temporary trust anchor only
    // to the client fixture. The production transport uses system defaults.
    const script=[
      'import {contactHub} from "./src/backend/collaboration-hub.mjs";',
      'import {issueKey} from "./src/backend/collaboration-room.mjs";',
      'import {digest} from "./src/backend/harness-profile.mjs";',
      'const chunks=[]; for await(const chunk of process.stdin) chunks.push(chunk);',
      'const peer=JSON.parse(Buffer.concat(chunks).toString()), key=issueKey();',
      'const board=await contactHub(peer,{op:"join",kind:"member",name:"乙",device:"移动",keyHash:digest(key)});',
      'const view=await contactHub({...peer,key},{op:"sync"});',
      'if(board.me!==view.me || view.members.length!==2) process.exitCode=2;',
    ].join("\n");
    const client=spawn(process.execPath,["--input-type=module","--eval",script],{
      env:{...process.env,NODE_EXTRA_CA_CERTS:cert},windowsHide:true,stdio:["pipe","ignore","pipe"]});
    let error="";
    client.stderr.on("data",chunk=>error+=chunk);
    const finish=once(client,"exit");
    client.stdin.end(JSON.stringify({origin,room,key:token}));
    assert.equal((await finish)[0],0,error);
    const current=await roomAction(dir,room,initial.key,{op:"sync"});
    assert.equal(current.members.at(-1).name,"乙");
  });
