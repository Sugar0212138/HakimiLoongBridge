import {open} from "node:fs/promises";
import {inspectContent} from "../src/desktop/content-viewer.mjs";

try {
  if(process.argv.length!==3)throw Error("用法 node scripts/check-bridge-content.mjs <文件>");
  const file=await open(process.argv[2],"r");
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>16384)throw Error("要求不超过 16 KiB 的普通文件");
    const {card,digest}=inspectContent(await file.readFile("utf8"));
    console.log(JSON.stringify({id:card.id,version:card.version,steps:card.steps.length,digest}));
  } finally {await file.close();}
} catch(e) {console.error(e.message);process.exitCode=1;}
