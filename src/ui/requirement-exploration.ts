import { addExplorationPoint, explorationLimits as limits, explorationPrompt, parseExploration } from "../shared/requirement-exploration.mjs";
import { harnessControls } from "./harness.js";

const {element,area,field,button,notice,hint,group,box}=harnessControls;
type Comparison=NonNullable<ReturnType<typeof parseExploration>>;
type Params={
  project:string;
  original:string;
  ask:(prompt:string,image?:string)=>Promise<string>;
  adopt:(goal:string,workflow:string)=>void;
};

function readImage(file:File):Promise<string> {
  if (!["image/png","image/jpeg"].includes(file.type) || file.size>limits.imageBytes)
    throw Error("请选择不超过 2 MiB 的 PNG 或 JPEG 截图。");
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error("无法读取截图。"));
    reader.onload=()=>resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export function exploreRequirements({project,original,ask,adopt}:Params) {
  if (document.getElementById("bridge-explore")) return;
  const dialog=element("dialog","","delwo-dialog harness");
  dialog.id="bridge-explore";
  dialog.setAttribute("aria-label","探索需求");
  const head=element("div","","delwo-head"),body=element("div","","delwo-body");
  const form=element("fieldset"),feedback=notice();
  head.append(element("strong","探索需求 · "+project),button("关闭",feedback,()=>dialog.close()));
  const idea=area("",3),confirmed=area("",3),rejected=area("",2),reply=area("",2);
  idea.placeholder="一句感觉、半段文字，或直接粘贴截图。例如「这段读起来不对，但说不上来」。";
  confirmed.placeholder="只放你认同的要求。可以选几个方向，删改后再带回任务。";
  rejected.placeholder="不喜欢的方向，只用于本次讨论。";
  reply.placeholder="例如「保留 A 的语气，用 B 的结构」或直接回答上面的问题。";
  idea.maxLength=limits.idea;
  confirmed.maxLength=limits.confirmed;
  rejected.maxLength=limits.rejected;
  reply.maxLength=limits.feedback;
  const input=element("input");
  input.type="file";
  input.accept="text/*,.md,.tex,.csv,.json,.py,.cu,.cpp,.ts,.js,image/png,image/jpeg";
  const image=element("img");
  image.alt="下次提问将附带的截图";
  const attachment=element("div");
  const results=element("div"),card=element("section"),comparison=element("div","","explore-options");
  const doubts=element("div"),unknowns=element("div");
  const preview=group("核对下次提问的内容"),question=element("pre");
  const suggestion=box("",false);
  const suggestedName=element("span");
  suggestion.row.append(suggestedName);
  suggestion.row.hidden=true;
  let screenshot:string|undefined;
  let previous:Comparison|undefined;
  let busy=false,reading=false,round=0;
  const snapshots:{kept:string;excluded:string}[]=[];
  const remember=()=>{
    snapshots.push({kept:confirmed.value,excluded:rejected.value});
    if (snapshots.length>20) snapshots.shift();
  };
  // A subsequent manual edit should never be discarded by undoing a button choice.
  confirmed.oninput=rejected.oninput=()=>{snapshots.length=0;};
  const contents=()=>explorationPrompt({idea:idea.value,confirmed:confirmed.value,rejected:rejected.value,
    feedback:reply.value,image:!!screenshot,previous});
  function refresh() {
    try {question.textContent=contents();}
    catch (e) {question.textContent=String(e);}
  }
  form.oninput=refresh;
  function updateImage(data?:string) {
    screenshot=data;
    attachment.replaceChildren();
    if (data) {
      image.src=data;
      attachment.append(image,button("移除截图",feedback,()=>updateImage()));
    } else image.removeAttribute("src");
    refresh();
  }
  async function attach(file:File) {
    if (reading || busy) return;
    reading=true;
    form.disabled=true;
    try {
      if (file.type.startsWith("image/")) {
        const data=await readImage(file);
        if (dialog.open) updateImage(data);
      } else {
        if (file.size>limits.idea*4) throw Error("文件过长，请粘贴关键片段。");
        const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
        const next=[idea.value,text].filter(Boolean).join("\n");
        if (!dialog.open) return;
        if (next.includes("\0") || next.length>limits.idea) throw Error("请用 UTF-8 纯文本，总计最多 6000 字符。");
        idea.value=next;
        refresh();
      }
      feedback.textContent="材料已在本机载入，尚未发送。";
    } catch {feedback.textContent="材料读取失败。请选择不超过 6000 字符的 UTF-8 文本或不超过 2 MiB 的 PNG、JPEG 图片。";}
    finally {input.value="";reading=false;form.disabled=false;}
  }
  input.onchange=()=>{if (input.files?.[0]) void attach(input.files[0]);};
  dialog.onpaste=e=>{
    const file=e.clipboardData?.files[0];
    if (file?.type.startsWith("image/")) {e.preventDefault();void attach(file);}
  };

  function decide(point:string,keep:boolean) {
    const [target,opposite]=keep ? [confirmed,rejected] : [rejected,confirmed];
    const next=addExplorationPoint(target.value,point);
    remember();
    target.value=next;
    opposite.value=opposite.value.split("\n").filter(line=>line.trim()!==point).join("\n");
    feedback.textContent=keep ? "已加入确认区，可继续组合或修改。" : "已排除，仅本次探索有效。";
    refresh();
  }
  function display(data:Comparison) {
    comparison.replaceChildren();
    const letters=["A","B","C"];
    data.options.forEach((option,i)=>{
      const letter=letters[i];
      const item=element("section");
      item.append(element("strong",letter+" · "+option.title),element("p",option.sample),hint("方向　"+option.goal),
        button("保留 "+letter,feedback,()=>decide(option.goal,true)),
        button("排除 "+letter,feedback,()=>decide(option.goal,false)));
      comparison.append(item);
    });
    doubts.replaceChildren();
    if (data.hypotheses.length) doubts.append(element("strong","暂时推测 · 未确认"));
    for (const guess of data.hypotheses) {
      const row=element("div","", "explore-guess");
      row.append(element("span",guess),button("确认这条",feedback,()=>decide(guess,true)),
        button("不符合",feedback,()=>decide(guess,false)));
      doubts.append(row);
    }
    unknowns.replaceChildren();
    if (data.questions.length) unknowns.append(element("strong","尚未确定"),element("p",data.questions[0]));
    suggestion.row.hidden=!data.workflow;
    suggestion.input.checked=false;
    suggestedName.textContent="带回后查找建议的工作流「"+data.workflow+"」，由我选择";
    results.replaceChildren(element("strong","第 "+round+" 轮 · 比较小样"),comparison,
      button("都不合适",feedback,()=>{
        const goals=data.options.map(o=>o.goal);
        const keep=confirmed.value.split("\n").filter(s=>!goals.includes(s.trim())).join("\n");
        const next=goals.reduce(addExplorationPoint,rejected.value);
        remember();
        rejected.value=next;
        confirmed.value=keep;
        feedback.textContent="已排除这组方向。可补一句原因，再点「继续探索」。";
        refresh();
      }));
  }

  const submit=button("生成小样",feedback,async()=>{
    if (reading || busy) return;
    const prompt=contents();
    busy=true;
    form.disabled=true;
    feedback.textContent="正在进行一次只读提问。关闭窗口不会撤回已发出的请求。";
    try {
      const answer=await ask(prompt,screenshot);
      if (!dialog.open) return;
      if (!answer?.trim()) throw Error("未收到回复，请保留想法，稍后手动重试。");
      const data=parseExploration(answer);
      if (!data) {
        const raw=group("查看未整理的回答",true);
        raw.append(element("pre",answer.slice(0,12000)));
        results.replaceChildren(raw);
        previous=undefined;
        doubts.replaceChildren();unknowns.replaceChildren();
        suggestion.row.hidden=true;suggestion.input.checked=false;
        feedback.textContent="回答格式无法识别。未采纳任何内容，可自行整理确认区。";
      } else {
        previous=data;
        round++;
        display(data);
        reply.value="";
        submit.textContent="继续探索";
        feedback.textContent="可以组合多个方向。小样和推测不会自动成为要求。";
      }
      refresh();
      results.scrollIntoView({block:"nearest"});
    } finally {form.disabled=false;busy=false;}
  },true);
  const accept=button("确认并带回任务",feedback,()=>{
    const goal=confirmed.value.trim();
    if (busy || reading) return;
    if (!goal || goal.length>limits.confirmed) throw Error("请保留一个方向，或在确认区填写最多 500 字符的要求。");
    if (original.trim() && original!==goal && !window.confirm("仅替换任务编辑框中的目标？原约束、决定、下一步和授权保持不变。")) return;
    adopt(goal,suggestion.input.checked ? previous?.workflow || "" : "");
    dialog.close();
  },true);
  const start=element("div","","row row-wrap");
  if (original.trim()) start.append(button("引用当前目标",feedback,()=>{
    if (idea.value && !window.confirm("用当前任务目标替换材料框中的文字？")) return;
    idea.value=original;refresh();
  }));
  for (const label of ["帮我找问题","给我几个不同的方向","我只知道不喜欢什么"]) {
    start.append(button(label,feedback,()=>{
      const value=[idea.value,label].filter(Boolean).join("\n");
      if (value.length>limits.idea) throw Error("材料过长，请先精简。");
      idea.value=value;refresh();idea.focus();
    }));
  }
  preview.append(question);
  const files=group("添加文本文件或截图");
  files.append(input,hint("UTF-8 文本会追加到材料框。仅附带一张 PNG 或 JPEG，最大 2 MiB。请先去除敏感内容。"));
  card.append(element("strong","需求卡"),field("我已确认",confirmed),
    button("撤销上次选择",feedback,()=>{
      const item=snapshots.pop();
      if (!item) throw Error("本次还没有可以撤销的选择。");
      confirmed.value=item.kept;rejected.value=item.excluded;refresh();
    }),
    button("重新探索",feedback,()=>{
      if (!window.confirm("保留原始材料和截图，清空本次小样、确认、排除和补充？")) return;
      previous=undefined;round=0;snapshots.length=0;
      confirmed.value=rejected.value=reply.value="";
      results.replaceChildren();doubts.replaceChildren();unknowns.replaceChildren();
      suggestion.row.hidden=true;suggestion.input.checked=false;
      submit.textContent="生成小样";
      refresh();idea.focus();
    }),doubts,unknowns,field("本次排除",rejected),
    suggestion.row,accept,hint("只带回确认区的文字。仍需保存任务，选择接收方并预览确认。"));
  form.append(hint("这里使用 Codex 临时只读提问，不带原对话和项目文件。每次点击生成或继续会发送当前材料和比较信息，消耗模型额度。"),
    field("想法或材料",idea),start,files,attachment,results,field("补充或纠正",reply),preview,submit,card);
  body.append(form);
  dialog.append(head,body,feedback);
  dialog.onclose=()=>{dialog.remove();};
  document.body.append(dialog);
  dialog.showModal();
  refresh();
  idea.focus();
}
