import { z } from "zod";
import { digest } from "./harness-profile.mjs";

export const ArtifactBundle=z.object({
  schema:z.literal("spec-driven"),version:z.literal(1),
  artifacts:z.record(z.string().min(1).max(65536))
}).strict().refine(a=>Object.keys(a.artifacts).length<=32 && JSON.stringify(a).length<=262144,"制品过大");

export function importOpenSpec(input) {
  const source=ArtifactBundle.parse(input);
  const files=source.artifacts;
  if (!files["proposal.md"] || !files["tasks.md"]) throw Error("需要 proposal.md 和 tasks.md");
  const tasks=[],requirements=[],seen=new Set();
  for(const line of files["tasks.md"].split(/\r?\n/)) {
    if (!line.trim() || /^#{1,4} /.test(line)) continue;
    const m=line.match(/^\s*- \[([ xX])\]\s+(.+)$/);
    if(!m) throw Error("未知任务行，支持 Markdown 任务列表");
    if(tasks.some(t=>t.title===m[2])) throw Error("重复任务");
    tasks.push({title:m[2],done:m[1]!==" "});
  }
  for(const [file,body] of Object.entries(files)) {
    if(["proposal.md","tasks.md","design.md"].includes(file)) continue;
    const capability=file.match(/^specs\/([a-z0-9]+(?:-[a-z0-9]+)*)\/spec\.md$/)?.[1];
    if(!capability) throw Error("未知制品 "+file);
    let action,req,scenario;
    for(const raw of body.split(/\r?\n/)) {
      const s=raw.trim();
      if(!s) continue;
      const section=s.match(/^## (ADDED|MODIFIED) Requirements$/);
      const name=s.match(/^### Requirement: (.+)$/)?.[1];
      const title=s.match(/^#### Scenario: (.+)$/)?.[1];
      const condition=s.match(/^- \*\*(WHEN|THEN)\*\* (.+)$/);
      if(section) {action=section[1];req=scenario=null;continue;}
      if(name && action) {
        const key=capability+"/"+name;
        if(seen.has(key)) throw Error("重复或冲突的需求 "+key);
        seen.add(key);
        req={capability,action,name,body:"",scenarios:[]};
        requirements.push(req);
        scenario=null;
      } else if (title && req) {
        if(req.scenarios.some(v=>v.title===title)) throw Error("重复场景");
        scenario={title};req.scenarios.push(scenario);
      } else if(condition && scenario) {
        const key=condition[1].toLowerCase();
        if(scenario[key]) throw Error("场景条件冲突");
        scenario[key]=condition[2];
      } else if(req && !scenario && !s.startsWith("#") && !condition) req.body+=(req.body?"\n":"")+s;
      else throw Error("不支持的 OpenSpec 段落或字段 "+s.slice(0,48));
    }
    if(!requirements.some(r=>r.capability===capability)) throw Error("制品缺少需求");
  }
  if(!tasks.length || !requirements.length || requirements.some(r=>!/\b(MUST|SHALL)\b/.test(r.body) ||
      !r.scenarios.length || r.scenarios.some(s=>!s.when || !s.then))) throw Error("请补齐规范性要求、场景条件和任务");
  return {source,tasks,requirements};
}

export function exportOpenSpec(parsed) {
  const restored=importOpenSpec(parsed.source);
  if(digest(restored)!==digest(parsed)) throw Error("原始制品和已解析数据冲突，请建立新修订");
  return restored.source;
}
