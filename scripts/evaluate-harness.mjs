#!/usr/bin/env node
import fs from "node:fs/promises";
import { cases, groups, evaluate, template } from "../src/backend/harness-evaluation.mjs";

const [action,arg,group,controller,trial]=process.argv.slice(2);
try {
  switch (action) {
    case "cases":
      console.log(JSON.stringify({groups,cases},null,2));
      break;
    case "template":
      if (group!=="A" && !["gemini","agy"].includes(controller))
        throw Error("B 至 E 组请指定 agy 或 gemini");
      console.log(JSON.stringify(template(arg,group,controller,trial)));
      break;
    case "report": {
      if (!arg) throw Error("请指定本地 JSONL 记录");
      const lines=(await fs.readFile(arg,"utf8")).replace(/^\uFEFF/,"").split(/\r?\n/);
      const rows=[];
      for (const [i,line] of lines.entries()) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); }
        catch { throw Error("第 "+(i+1)+" 行不是有效的 JSON"); }
      }
      console.log(JSON.stringify(evaluate(rows),null,2));
      break;
    }
    default:
      console.log([
        "离线评测，仅读写标准输出和指定的本地记录，不调用模型。",
        "node scripts/evaluate-harness.mjs cases",
        "node scripts/evaluate-harness.mjs template <case> <A-E> <codex|agy|gemini> [trial]",
        "node scripts/evaluate-harness.mjs report <results.jsonl>",
      ].join("\n"));
      if (action && action!=="help" && action!=="--help") process.exitCode=1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}
