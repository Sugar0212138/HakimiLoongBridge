// Native Messaging host. Only transport bytes for the extension selected in
// Chrome's user-level manifest. Do not log to stdout or launch a new Bridge.
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

if (process.argv[2]!=="chrome-extension://ijkpkjedecjhhlcgmaghlmfkfoekchpa/") process.exit(2);
const root=path.join(os.homedir(),".acbridge-gemini");
const dir=fs.lstatSync(root);
if(!dir.isDirectory() || dir.uid!==process.getuid() || (dir.mode&0o077)) process.exit(3);
const socket=net.connect(path.join(root,"channel.sock"));
socket.on("error",()=>process.exit(4));
socket.on("close",()=>process.exit(0));
process.stdout.on("error",()=>process.exit(5));
process.stdin.on("error",()=>socket.destroy());
process.stdin.on("end",()=>socket.end());
socket.once("connect",()=>{
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});
