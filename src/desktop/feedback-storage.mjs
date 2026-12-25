// Core history management stays available even when the form is disabled.
// Saving requires a live preview supplied by Bridge, never a renderer body.
import fs from "node:fs/promises";
import path from "node:path";
import {feedbackHistory,feedbackReport} from "../shared/feedback-report.mjs";

export async function feedbackStorage(dir,input,{check,preview}={}) {
  const a=input?.op==="save"&&preview?input:feedbackHistory.parse(input);
  const file=path.join(dir,"product-feedback-v1.sqlite");
  const write=a.op==="save"||a.op==="delete";
  if(a.op==="save")await fs.mkdir(dir,{recursive:true});
  else {
    try {await fs.access(file);}
    catch(e) {
      if(e.code!=="ENOENT")throw e;
      if(a.op==="list")return [];
      throw Error("反馈不存在");
    }
  }
  const {DatabaseSync}=await import("node:sqlite");
  await check?.();
  const report=a.op==="save"?preview():undefined;
  const db=new DatabaseSync(file,{readOnly:!write});
  try {
    db.exec("PRAGMA busy_timeout=1500");
    if(write)db.exec("PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, body TEXT NOT NULL); BEGIN IMMEDIATE");
    if(a.op==="save") {
      if(db.prepare("SELECT count(*) AS n FROM reports").get().n>=100)throw Error("本机反馈箱已满 100 条，请先导出或删除旧报告");
      db.prepare("INSERT INTO reports VALUES(?,?)").run(a.id,JSON.stringify(report));
      db.exec("COMMIT");
      return report;
    }
    if(a.op==="delete") {
      if(!db.prepare("DELETE FROM reports WHERE id=?").run(a.id).changes)throw Error("反馈不存在");
      db.exec("COMMIT");
      return {deleted:true};
    }
    if(a.op==="list")return db.prepare("SELECT id,json_extract(body,'$.category') AS category,json_extract(body,'$.area') AS area FROM reports ORDER BY rowid DESC LIMIT 100").all().map(row=>({...row}));
    const row=db.prepare("SELECT body FROM reports WHERE id=?").get(a.id);
    if(!row)throw Error("反馈不存在");
    const saved=feedbackReport.parse(JSON.parse(row.body));
    if(saved.report_id!==a.id)throw Error("反馈编号不匹配");
    return saved;
  } finally {db.close();}
}
