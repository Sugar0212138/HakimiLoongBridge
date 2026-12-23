import test from "node:test";
import assert from "node:assert/strict";
import { createWorkflowCatalog,workflowCatalog } from "../../src/backend/task-workflows.mjs";
import { stages,templates,stepSkills } from "../../src/backend/workflow-library.mjs";
import { skillNames } from "../../src/backend/harness-skills.mjs";

test("a workflow consists of phases and reusable checks, not a new work item per phase",()=>{
  const thesis=workflowCatalog.detail("thesis");
  const article=workflowCatalog.detail("paper");
  const revision=workflowCatalog.detail("revision");
  const phases=flow=>[...new Set(flow.stages.map(s=>s.phase))];
  assert.deepEqual(phases(thesis),["框架构建","内容填充","精修","定稿"]);
  assert.deepEqual(phases(article),["选题与定位","论证与验证","成稿与精修","投稿前检查"]);
  assert.equal(article.stages[0].key,"paper/contribution");
  assert.equal(revision.stages[0].key,"revision/feedback");
  const evidence=flow=>flow.stages.find(s=>s.key.endsWith("/evidence"));
  assert.equal(evidence(thesis).prompt,evidence(article).prompt);
  assert.notEqual(evidence(thesis).key,evidence(article).key);
  assert.throws(()=>workflowCatalog.validate("paper/response","writing"));
  assert.throws(()=>workflowCatalog.validate("paper/draft/extra","writing"));
  assert.deepEqual(Object.keys(stepSkills).sort(),Object.keys(stages).sort());
  assert.ok(Object.values(stepSkills).flat().every(id=>skillNames.includes(id)));
  for (const template of templates) {
    const flow=workflowCatalog.detail(template.id);
    assert.equal(workflowCatalog.search({query:flow.title}).entries[0].id,flow.id);
    for (const stage of flow.stages) {
      workflowCatalog.validate(stage.key,flow.purpose);
      assert.ok(stage.title && stage.pass && stage.retry && stage.prompt);
      assert.ok(Buffer.byteLength(stage.prompt)<500);
    }
  }
});

test("catalog search uses categories, aliases and stage titles, with no review text in the results",()=>{
  const ids=(query,category)=>workflowCatalog.search({query,category}).entries.map(e=>e.id);
  assert.deepEqual(ids("ＣＵＤＡ  基线"),["operator"]);
  assert.deepEqual(ids("框架构建"),["thesis"]);
  assert.deepEqual(ids("消融","学术写作"),["paper"]);
  assert.deepEqual(ids("消融","研究验证"),[]);
  assert.deepEqual(ids("性能","工程交付"),["operator"]);
  assert.deepEqual(ids("性能","研究验证"),["replication"]);
  assert.deepEqual(ids("小论文").sort(),["paper","revision"]);
  assert.deepEqual(ids("顺便问一下"),[]);
  assert.doesNotMatch(JSON.stringify(workflowCatalog.search()),/prompt|stages|retry|pass|workflowStage/);
  assert.throws(()=>workflowCatalog.detail("unknown"));
});

test("one thousand synthetic workflows stay paginated with stable identities and bounded summaries",()=>{
  const items=Array.from({length:1000},(_,i)=>({...templates[0],id:"sample-"+i,title:"模板 "+i,
    tags:["词条"+i,"性能"],category:i%2?"开发":"研究"}));
  const catalog=createWorkflowCatalog(items,stages);
  const first=catalog.search();
  assert.equal(first.total,1000);
  assert.equal(first.pages,125);
  assert.equal(first.entries.length,8);
  assert.ok(Buffer.byteLength(JSON.stringify(first))<4096);
  assert.equal(catalog.search({category:"开发",query:"性能"}).total,500);
  assert.equal(catalog.search({query:"词条987"}).entries[0].id,"sample-987");
  const last=catalog.search({page:first.pages-1});
  assert.equal(new Set([...first.entries,...last.entries].map(e=>e.id)).size,16);
  assert.deepEqual(catalog.search({page:first.pages}).entries,[]);
  assert.throws(()=>createWorkflowCatalog([items[0],items[0]],stages));
  for (const phases of [{开始:["missing"]},{开始:["rules"],结束:["rules"]},{开始:[]}])
    assert.throws(()=>createWorkflowCatalog([{...items[0],phases}],stages));
});
