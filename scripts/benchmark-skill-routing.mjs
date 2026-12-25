// All files, grants, queries and labels are synthetic and confined to one
// new temporary store. Never point this fixture at an existing Bridge store.
import { mkdir,mkdtemp,rm,stat,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { isMain } from "../src/backend/storage.mjs";
import { selectedSkills,skillNames } from "../src/backend/harness-skills.mjs";
import { externalCatalog,searchSkillIndex,syncSkillIndex } from "../src/backend/skill-index.mjs";

// Pair members share the topic, the title and usually the whole description.
// Each question has exactly one labelled target. Optional third field is
// a distinguishing description when the actual procedures are similar.
const pairs=[
  ["论文引用校验",
    ["逐页比对页脚印刷页码与物理页序号，扫描封面会带来偏移。","扫描件的页脚页码和物理页为什么对不上"],
    ["通过 DOI 查找 BibTeX 引用键，合并重复条目。","怎样去掉 BibTeX 里 DOI 重复的文献"]],
  ["无线信道分析",
    ["非相干求和时，比较省略功率与保留功率的比值。","省略功率相对于保留功率有多大"],
    ["对到达时刻计算加权二阶中心矩，得到均方根时延。","由到达时刻和二阶中心矩求时延"]],
  ["设备测试流程",
    ["前置预热后用 CUDA event 做流内计时，等待同步。","CUDA event 如何给同一个流计时"],
    ["对比 L2 缓存命中率，分析访存合并和步幅。","L2 缓存命中率低和访存步幅有关吗"]],
  ["测量数据整理",
    ["在频率轴做插值，标注缺失频点。","测量中缺失的频点怎么插值"],
    ["用四分位距识别离群值，单列异常样本。","离群值能通过四分位距筛掉吗"]],
  ["测试日志定位",
    ["区分标准错误和进程退出码，捕获信号终止。","进程退出码和终止信号怎么解释"],
    ["把时间戳归一到 UTC，再按追踪标识拼接事件。","跨时区的时间戳按 UTC 还原事件顺序"]],
  ["数据库管理",
    ["sqlite 连接开启 WAL，设置 busy_timeout 控制写锁等待。","sqlite 的 busy_timeout 对写锁有效吗"],
    ["用 explain query plan 查看复合索引的最左前缀。","复合索引最左前缀有没有命中"]],
  ["图像预处理",
    ["通过相机内参和径向畸变参数矫正镜头。","径向畸变和相机内参怎么校准"],
    ["利用灰度直方图做自适应阈值分割，保存二值掩膜。","灰度直方图怎样生成二值掩膜"]],
  ["训练诊断",
    ["查看梯度范数并做梯度裁剪，记录非有限值。","梯度范数太大怎么裁剪"],
    ["按主体分组划分验证集，排除数据泄漏。","验证集有同一个主体导致数据泄漏"]],
  ["文稿排版",
    ["将表头重复到跨页表格，统一列宽。","跨页表格的表头怎样重复"],
    ["统一变量斜体和单位正体，复核上下标。","上下标里变量斜体还是单位正体"]],
  ["网络运行分析",
    ["提取握手证书链并检查域名 SAN。","证书链缺少 SAN 会影响域名校验吗"],
    ["分析滑动窗口与 TCP 重传次数，核对丢包率。","TCP 重传和丢包率的关系"]],
  ["声学测量",
    ["用反向积分估计混响衰减曲线。","如何做反向积分得到混响曲线"],
    ["利用互相关峰值定位双麦克风时差。","双麦克风互相关峰值对应的时差"]],
  ["版本维护",
    ["用二分搜索定位引入缺陷的提交，保留复现用例。","二分搜索定位哪个提交引入缺陷"],
    ["标记版本号，汇总发行说明和变更摘要。","发行说明中怎样汇总变更摘要"]],
  ["绘图规范",
    ["核对横纵单位，附带比例尺。","地形等高线绘图规范","地形等高线"],
    ["核对横纵单位，附带图例。","极化方向图绘图规范","极化方向图"]],
  ["实验归档",
    ["核对批次并附原始清单。","暗室测量实验归档","暗室测量"],
    ["核对批次并附处理清单。","外场路测实验归档","外场路测"]],
  ["文档导出",
    ["保留引用关系和章节编号。","学位论文文档导出","学位论文"],
    ["保留引用关系和附录编号。","发明专利文档导出","发明专利"]],
  ["数据转换",
    ["核对数据类型与目标形状。","气象网格数据转换","气象网格"],
    ["核对数据类型与通道数量。","雷达回波数据转换","雷达回波"]]
];

export function routingFixture(size=1000) {
  const docs=[],cases=[];
  function add(topic,body,detail="") {
    const id="guide-"+String(docs.length).padStart(4,"0");
    const source="---\nname: "+id+"\ndescription: "+topic+"工作指南 "+detail+"\n---\n# "+topic+
      "\n确认输入条件并保存原始资料。\n## 操作步骤\n"+body+"\n## 复核\n对照批次和输出，记录限制。";
    docs.push({id,source});
    return id;
  }
  for (const [topic,...members] of pairs) {
    for (const [body,q,detail] of members) cases.push({id:add(topic,body,detail),q,kind:detail?"description":"shared"});
  }
  // Indirect and out-of-vocabulary wording is deliberately retained.
  for (const [index,q] of [[0,"封面多了一张，印在纸上的数字错位了"],[8,"子程序为什么不是正常结束"],
    [11,"联合字段顺序是否阻碍查询优化"],[19,"连接不稳定，怎样衡量报文再次传送的次数"]])
    cases.push({id:docs[index].id,q,kind:"indirect"});
  for (let i=docs.length;i<size;i++) {
    const topic=pairs[i%pairs.length][0];
    const verb=["整理","导入","备份","标注","展示","核实","汇总"][i%7];
    const field=["实验条件","样本数量","时区","计算流程","版本号","异常样本","引用关系","记录编号","单位"][i%9];
    add(topic,verb+topic+"中的"+field+"，建立第 "+i+" 批的记录。",verb+field);
  }
  return {docs,cases};
}

const ms=t=>Number((performance.now()-t).toFixed(2));
const percentile=(samples,p)=>samples.slice().sort((a,b)=>a-b)[Math.ceil(samples.length*p)-1];
async function run() {
  const dir=await mkdtemp(path.join(tmpdir(),"bridge-routing-"));
  try {
    const ctx={service:{dir},folder:path.join(dir,"synthetic-project")};
    const {docs,cases}=routingFixture();
    const filename=id=>path.join(dir,"skills",id,"SKILL.md");
    for (let i=0;i<docs.length;i+=16) await Promise.all(docs.slice(i,i+16).map(async({id,source})=>{
      await mkdir(path.dirname(filename(id)),{recursive:true});
      await writeFile(filename(id),source);
    }));
    const rss=process.memoryUsage.rss();
    let start=performance.now();
    const cold=await syncSkillIndex(dir,skillNames,{force:true});
    const coldMs=ms(start);
    start=performance.now();
    const catalog=await externalCatalog(ctx,skillNames);
    const refreshMs=ms(start);
    if (catalog.entries.length!==docs.length || cold.invalid) throw Error("incomplete fixture");
    await writeFile(filename(docs.at(-1).id),docs.at(-1).source+"\n批注");
    start=performance.now();
    const updated=await syncSkillIndex(dir,skillNames,{force:true});
    const updateMs=ms(start);
    if (updated.indexed!==1) throw Error("unexpected incremental update");
    // Seed only the temporary fixture. User approval is tested separately
    // via the actual desktop flow, never bypassed by the runtime service.
    const file=path.join(dir,"skill-router.sqlite");
    const db=new DatabaseSync(file);
    try {
      db.prepare("INSERT INTO grants SELECT ?,id,hash FROM guides WHERE external=1").run(catalog.scope);
    } finally {db.close();}
    const result={node:process.version,external:docs.length,builtin:skillNames.length,questions:cases.length,
      sourceBytes:docs.reduce((sum,d)=>sum+Buffer.byteLength(d.source),0)+Buffer.byteLength("\n批注"),
      coldMs,refreshMs,updateMs,reindexed:updated.indexed,indexBytes:(await stat(file)).size,
      rssDeltaAfterBuild:process.memoryUsage.rss()-rss,modes:{}};
    for (const mode of ["metadata","body","hybrid","project"]) {
      const times=[],missed=[],byKind={};
      let top1=0,top3=0,top20=0,maxGuideBytes=0,wrongFirst=0,noSuggestion=0;
      for (let pass=0;pass<3;pass++) for (const {q,id,kind} of cases) {
        start=performance.now();
        const hits=mode==="project" ? await selectedSkills(q,[],[],{ctx,external:true}) :
          await searchSkillIndex(ctx,q,{mode,external:true});
        times.push(ms(start));
        if (pass) continue;
        const rank=hits.findIndex(d=>d.id===id)+1;
        const group=byKind[kind]??={total:0,top1:0,top3:0};
        group.total++;
        if (rank===1) {top1++;group.top1++;}
        else if(hits.length)wrongFirst++;
        else noSuggestion++;
        if (rank && rank<=3) {top3++;group.top3++;}
        else missed.push(id);
        if (rank) top20++;
        maxGuideBytes=Math.max(maxGuideBytes,hits.reduce((s,d)=>s+(d.bytes||0),0));
      }
      result.modes[mode]={top1,top3,wrongFirst,noSuggestion,...(mode==="project"?{maxGuideBytes}:{top20}),byKind,missed,
        queries:times.length,p50:percentile(times,.5),p95:percentile(times,.95)};
    }
    if(process.argv.includes("--workflow"))result.workflow=await workflowTrial(dir,file,cases);
    console.log(JSON.stringify(result,null,2));
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:5});}
}

async function workflowTrial(dir,file,cases) {
  const {default:assert}=await import("node:assert/strict");
  const {sampleProject}=await import("./benchmark-context.mjs");
  const {configureHarness}=await import("../src/backend/harness-profile.mjs");
  const {contextAction}=await import("../src/backend/task-context.mjs");
  const {selectCapabilities}=await import("../src/backend/task-capabilities.mjs");
  const {createDesktopPlugins}=await import("../src/desktop/desktop-plugins.mjs");
  const {ctx,service}=await sampleProject(dir);
  const plugins=createDesktopPlugins(dir);
  try {
    await configureHarness(dir,"pilot",{enabled:true,read:["."],callers:["reader"]});
    const {scope}=await externalCatalog(ctx,skillNames);
    const db=new DatabaseSync(file);
    try {
      db.prepare("INSERT INTO grants SELECT ?,id,hash FROM guides WHERE external=1").run(scope);
    } finally {db.close();}
    const {registration}=await contextAction(service,"pilot",{op:"list"});
    const act=(op,data)=>contextAction(service,"pilot",{op,registration,...data});
    const fields={goal:"测试选择",constraints:"",decisions:"",next:"",purpose:"writing",targets:["agy"],jobs:[],notes:[]};
    const task=await act("save",{expected:0,fields:{...fields,workflowStage:"thesis/evidence"}});
    const prompt="继续核对";
    const args={task:task.id,target:"agy",prompt,omitNotes:true};
    const first=await act("recommend",{...args,includeCapabilities:true});
    const {entries,descriptorBytes}=first.capabilities;
    assert.equal(entries.length,4);
    const {items}=await plugins.manage({op:"list"});
    const catalog=[];
    for(const size of [10,100,500]) {
      const expanded=items.concat(Array.from({length:size-items.length},(_,i)=>({provides:{["other."+i]:1}})));
      const selected=selectCapabilities(expanded,{stage:{key:"thesis/evidence",title:"核对原文"},target:"agy",prompt,canRead:true});
      assert.deepEqual(selected,entries);
      catalog.push({size,descriptors:selected.length,descriptorBytes});
    }
    const next=await act("save",{id:task.id,expected:task.revision,fields:{...fields,workflowStage:"thesis/draft"}});
    const second=await act("recommend",{...args,includeCapabilities:true});
    assert.equal(second.capabilities.entries.length,1);
    const {q,id}=cases[0];
    const manual=await act("recommend",{...args,prompt:q});
    const match=manual.skills.find(s=>s.id===id);
    assert.ok(match?.external&&manual.skills.length<=3);
    const selection={skills:[{id,version:match.version}],notes:[]};
    const packet=await act("preview",{...args,prompt:q,selection});
    assert.ok(packet.bytes<=8192&&packet.prompt.includes(id));
    const aside=await act("preview",{...args,prompt:q,selection,aside:true});
    assert.ok(!aside.prompt.includes(id));
    assert.doesNotMatch(packet.prompt+aside.prompt,/adapter\.agy|pdf\.read|evidence\.prepare/);
    assert.equal((await contextAction(service,"pilot",{op:"list"})).tasks[0].revision,next.revision);
    return {catalog,draftDescriptors:second.capabilities.entries.length,selectedGuide:id,previewBytes:packet.bytes,
      asideBytes:aside.bytes,descriptorsSentBytes:0,modelTokens:null};
  } finally {await plugins.close();await service.dispose({abortActive:true});}
}

if (isMain(import.meta.url)) await run();
