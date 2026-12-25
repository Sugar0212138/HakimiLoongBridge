// The desktop worker receives only the form. No project, snapshot or tools.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { redactText } from "../backend/redactor.mjs";
import { feedbackOperations, feedbackReport } from "../shared/feedback-report.mjs";
import { feedbackStorage } from "./feedback-storage.mjs";

function scrub(text) {
  return redactText(text, {extraPatterns:[
    /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>]+/gi,
    /[\w.+-]+@[\w.-]+/g, /(?:job|turn|req|thread|task|session)[_-][\w-]+/gi,
    /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    /(?:密码|令牌|密钥|token|password|secret|key|cookie|authorization)["']?\s*[:=：]\s*[^\n]+/gi,
    /(?:[a-z]:[\\/]|\\\\|\/)[^\s"'<>]+/gi, /[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g,
  ]});
}

async function environment() {
  const {version} = JSON.parse(await fs.readFile(new URL("../../package.json",import.meta.url),"utf8"));
  return {version,platform:process.platform,arch:process.arch};
}

export function createFeedbackBox(dir) {
  // One preview in a window. Keep only the exact sanitized report until save.
  let pending,expiry;
  const forget=()=>{clearTimeout(expiry);pending=undefined;};
  async function feedback(input,check) {
    const parsed=feedbackOperations.safeParse(input);
    if(!parsed.success) throw Error("请核对反馈选项并填写 1 至 800 字的说明");
    const a=parsed.data;
    if(a.op==="preview") {
      forget();
      const {diagnostics,description,...fields}=a.draft;
      const result=feedbackReport.safeParse({schema:1,report_id:randomUUID(),...fields,description:scrub(description),
        ...(diagnostics?{environment:await environment()}:{})});
      if(!result.success) throw Error("请精简说明或取消附带系统信息");
      await check?.();
      forget();
      pending={report:result.data,expires:Date.now()+300000};
      expiry=setTimeout(forget,300000).unref();
      return result.data;
    }
    const preview=()=>{
      if(!pending||pending.report.report_id!==a.id||pending.expires<=Date.now())throw Error("请重新预览并核对反馈");
      return pending.report;
    };
    if(a.op==="save")preview();
    const value=await feedbackStorage(dir,a,{check,preview});
    if(a.op==="save"&&pending?.report===value)forget();
    return value;
  }
  return Object.assign(feedback,{dispose:forget});
}
