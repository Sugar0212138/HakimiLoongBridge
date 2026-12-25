import {element,field,row,entry,hint,pane,select,type Button} from "./board-view.js";
import type {ObjectiveCall} from "./objectives.js";

type Source={id:string;paths:string[];alias:string;available:boolean};
type Evidence={reference:string;alias:string;path:string;contribution?:string;basis?:string;
  measurement?:{metric:string;unit:string;amount:number;mode:string;receipt:string;device:string;
    input:string;toolchain:string;statistic:string;exit:number}};
type Trace=Evidence & {status:"active";locator:string;version:string;commit?:string;claim:string;limit:string;
  experiment?:string;experimentVersion?:string;quote?:string};
export const referenceStates:Record<string,string>={active:"有效",changed:"来源变化或授权不可用",
  expired:"已过期",revoked:"已撤销",scope:"用途或目标变化"};

// A saved conclusion may outlive its sources. Always query the original
// references, including those no longer present in today's evidence matrix.
function evidenceTrail(ids:string[],api:ObjectiveCall,action:Button) {
  const view=element("div");
  const check=action("核对结论依据",async()=>{
    view.replaceChildren();
    for(const reference of new Set(ids)) {
      const data=await api<Trace|{status:"revoked"|"expired"|"scope"|"changed"}>("trace",{reference});
      if(data.status!=="active") {
        view.append(hint("依据待复核 · "+(referenceStates[data.status]||"无法核对")+" · "+reference));
        continue;
      }
      const info=pane(data.alias+" · "+data.path+" · "+data.locator,hint("引用 "+reference),hint("输入版本 "+data.version));
      if(data.commit) info.append(hint("提交 "+data.commit));
      if(data.experiment) info.append(hint("实验 "+data.experiment+" · "+data.experimentVersion));
      if(data.measurement) {
        const m=data.measurement;
        info.append(hint((m.mode==="simulated"?"模拟":"人工核对的实测")+" · "+m.device+" · "+m.metric+" "+
          m.amount+" "+m.unit+" · 回执 "+m.receipt),hint(m.toolchain+" · "+m.statistic+" · 退出码 "+m.exit),
          hint("输入数据 "+m.input));
      }
      info.append(hint(data.claim),hint("限制　"+data.limit));
      if(data.basis) info.append(hint("归属依据　"+data.basis));
      if(data.quote) info.append(element("pre",data.quote));
      view.append(info);
    }
  });
  const root=element("div");
  root.append(check,view);
  return root;
}
export function measurementPanel() {
  const panel=element("details");
  const mode=select("数据来源",{simulated:"模拟",measured:"人工已核对的实测"});
  const direction=select("指标方向",{lower:"越低越好",higher:"越高越好"});
  const input=entry("输入数据 SHA-256",64),device=entry("设备与配置",160),toolchain=entry("工具链及版本",180);
  const receipt=entry("原始回执编号",180),statistic=entry("统计口径",120),unit=entry("单位",60),metric=entry("指标",90);
  const amount=entry("数值",30,"","number"),exit=entry("退出码",8,"","number");
  const include=entry("",1,"","checkbox");
  panel.append(element("summary","实验记录 · 可选"),field("附上本次测试的指标",include),
    hint("需选测试类型，提供实验标识和版本。只填写已核对并允许分享的指标。"),row(mode,direction),input,receipt,device,toolchain,
    row(statistic,metric),row(amount,unit,exit));
  return {panel,read:()=>{
    if(!include.checked) return undefined;
    if(!amount.value || !exit.value) throw Error("请填写实际数值和退出码");
    return {mode:mode.value,direction:direction.value,input:input.value,device:device.value,toolchain:toolchain.value,
      receipt:receipt.value,statistic:statistic.value,unit:unit.value,metric:metric.value,amount:Number(amount.value),exit:Number(exit.value)};
  }};
}
export function workflowPanel(purpose:string,sources:Source[],refs:Evidence[],api:ObjectiveCall,action:Button) {
  const result=element("div");
  if(purpose==="career") {
    const scope=select("计划使用范围",{private:"私人草稿",resume:"简历",interview:"面试"});
    const choices=refs.map(r=>({r,box:entry("",1,"","checkbox")}));
    const draft=element("div");
    result.append(pane("求职 · 核实个人归属",hint("只勾选已核对的来源，团队指标会单独标注。不会自动投递。"),
      ...choices.map(({r,box})=>field(r.alias+" · "+(r.contribution||"仅作项目佐证")+" · "+(r.basis||r.path),box)),
      field("确认用途",scope),action("确认归属与范围并生成草稿",async()=>{
        draft.replaceChildren();
        const report=await api<{items:{requirement:string;bullet:string;question:string;refs:string[]}[];gaps:string[]}>("career",
          {references:choices.filter(v=>v.box.checked).map(v=>v.r.reference),confirmed:true,publicScope:scope.value});
        for(const item of report.items) draft.append(pane(item.requirement,element("p",item.bullet),hint(item.question),
          evidenceTrail(item.refs,api,action)));
        for(const gap of report.gaps) draft.append(hint("缺少证明　"+gap));
      }),draft));
  }
  if(purpose==="research") {
    const metrics=refs.filter(r=>r.measurement);
    const choices=Object.fromEntries(metrics.map(r=>[r.reference,r.alias+" · "+r.measurement!.metric+" "+
      r.measurement!.amount+" "+r.measurement!.unit+" · "+r.measurement!.receipt]));
    const paths=sources.flatMap(s=>s.available?s.paths.filter(p=>/\.(md|tex|txt)$/i.test(p)).map(path=>({paper:s.id,path,alias:s.alias})):[]);
    const control=select("对照组",choices),candidate=select("候选组",choices,metrics[1]?.reference);
    const paper=select("论文文件",Object.fromEntries(paths.map((p,i)=>[i,p.alias+" · "+p.path])));
    const line=entry("替换正文行号",8,"","number"),view=element("div"),changes=element("div");
    const pair=()=>({control:control.value,candidate:candidate.value});
    const section=pane("科研 · 复核实验条件",hint("请选择两份获批测试记录，先复核原始回执与统计口径。"),
      row(field("对照组",control),field("候选组",candidate)),
      action("核对可比性",async()=>{
        const data=await api<{sentence?:string;different:string[];control:string;candidate:string}>("compare",pair());
        const names:Record<string,string>={mode:"模拟或实测",input:"输入",device:"设备",statistic:"统计口径",
          toolchain:"工具链",metric:"指标",direction:"方向",unit:"单位",exit:"退出码",sameExperiment:"重复实验"};
        view.replaceChildren(hint(data.sentence||"需重做对照　"+data.different.map(k=>names[k]||k).join("、")),
          evidenceTrail([data.control,data.candidate],api,action));
      }),view);
    section.addEventListener("input",()=>{view.replaceChildren();changes.replaceChildren();});
    if(paths.length) section.append(row(paper,line),action("授权将这两个指标用于论文并预览",async()=>{
      const {path,paper:id}=paths[Number(paper.value)];
      const input={...pair(),paper:id,path,line:Number(line.value),approved:true};
      const r=await api<{diff:{before:string;after:string};confirm:string}>("paper",input);
      changes.replaceChildren(element("pre",path+" · "+line.value+"\n− "+r.diff.before+"\n+ "+r.diff.after),
        evidenceTrail([input.control,input.candidate],api,action),
        action("已复核，仅采纳到此论文",async()=>{
          await api("adopt",{...input,confirm:r.confirm});
          changes.replaceChildren(hint("已写入所选正文行，请在论文项目独立核对和交付。"),
            evidenceTrail([input.control,input.candidate],api,action));
        }));
    }),changes);
    result.append(section);
  }
  const records=element("div");
  const read=async()=>{
    const data=await api<{drafts:{id:string;refs:string[];needsReview:boolean;status:string}[];deliveries:Record<string,{commit:string}>}>("outputs");
    records.replaceChildren(...data.drafts.map(d=>pane((d.needsReview?"待复核":d.status==="adopted"?"已采纳":"待核对写入")+" · "+d.id,
        evidenceTrail(d.refs,api,action))),
      ...sources.map(s=>hint(s.alias+" · "+(data.deliveries[s.id]?.commit||"未关联交付"))));
  };
  const project=select("交付项目",Object.fromEntries(sources.map(s=>[s.id,s.alias])));
  const receipt=entry("任务卡上的交付编号",36);
  result.append(pane("各项目分别交付",hint("请先在对应任务卡发布 Git 交付，再在这里记录编号。"),row(project,receipt),
    row(action("关联已有交付",async()=>{
      await api("linkDelivery",{source:project.value,delivery:receipt.value});await read();
    }),action("查看写入与交付记录",read)),records));
  return result;
}
