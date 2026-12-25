// Explicitly supplied exports only. No Bridge runtime, directory scan or network.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { feedbackReport } from "../src/shared/feedback-report.mjs";
import { isSensitive } from "../src/shared/feedback-fields.mjs";

async function readReport(file) {
  const limit=16*1024;
  const before=await lstat(file);
  if(!before.isFile() || before.size>limit) throw Error();
  const handle=await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat=await handle.stat();
    if(!stat.isFile() || before.dev!==stat.dev || before.ino!==stat.ino || stat.size>limit) throw Error();
    const bytes=Buffer.alloc(limit+1);
    let used=0;
    while(used<bytes.length) {
      const {bytesRead}=await handle.read(bytes,used,bytes.length-used);
      if(!bytesRead) break;
      used+=bytesRead;
    }
    if(used>limit) throw Error();
    return feedbackReport.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,used))));
  } finally { await handle.close(); }
}

export async function summarizeFeedback(files) {
  if(!files.length || files.length>10000) throw Error("请明确提供 1 至 10000 个反馈 JSON 文件");
  const seen=new Map();
  let invalid=0, duplicates=0;
  for(const file of files) {
    try {
      const report=await readReport(file);
      const {report_id,category,area,impact,setup}=report;
      const digest=createHash("sha256").update(JSON.stringify(report)).digest("hex");
      const prior=seen.get(report_id);
      if(prior) {
        if(prior.digest!==digest) prior.conflict=true;
        else duplicates++;
        continue;
      }
      const priority=isSensitive(report)?"private_review":impact==="blocked"?"blocked":
        category==="success"?"success":"review";
      seen.set(report_id,{digest,priority,category,area,impact,setup});
    } catch { invalid++; }
  }
  const buckets=new Map();
  let conflicts=0;
  for(const {conflict,priority,category,area,impact,setup} of seen.values()) {
    if(conflict) { conflicts++;continue; }
    const key=[priority,area,category,impact].join("/");
    if(!buckets.has(key)) buckets.set(key,{priority,area,category,impact,reports:0,setups:{}});
    const bucket=buckets.get(key);
    bucket.reports++;
    bucket.setups[setup]=(bucket.setups[setup]||0)+1;
  }
  const order=["private_review","blocked","review","success"];
  const groups=[...buckets.values()].sort((a,b)=>order.indexOf(a.priority)-order.indexOf(b.priority) ||
    b.reports-a.reports || a.area.localeCompare(b.area) || a.category.localeCompare(b.category) || a.impact.localeCompare(b.impact));
  return {files:files.length,reports:seen.size-conflicts,duplicates,conflictingIds:conflicts,invalid,groups};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=await summarizeFeedback(process.argv.slice(2));
    console.log(JSON.stringify(result,null,2));
    if(result.invalid||result.conflictingIds) process.exitCode=2;
  } catch(e) { console.error(e.message);process.exitCode=1; }
}
