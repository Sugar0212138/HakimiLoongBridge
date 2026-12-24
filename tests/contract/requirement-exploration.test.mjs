import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { canInspect,inspectHtml } from "../fixtures/board-browser.mjs";

const compiled=await build({entryPoints:[fileURLToPath(new URL("../../src/ui/task-context.ts",import.meta.url))],
  bundle:true,format:"iife",globalName:"ui",write:false});
const answer=JSON.stringify({
  options:[{title:"表达",sample:"<img onerror=bad>",goal:"先写结论"},{title:"结构",sample:"压缩为两段",goal:"减少重复"}],
  hypotheses:["补实验"],questions:["保留原编号吗"],workflow:"毕业论文",confirmed:"私自决定"
});
// Executed in an isolated browser profile with the actual compiled controls.
async function browserFlow() {
  window.confirm=()=>true;
  const state={tasks:[],jobs:[],registration:"pilot",notes:[],callers:[],preferences:{project:{},user:{}}};
  const calls=[];
  let image;
  const invoke=async (tool,{context:c,exploration})=>{
    calls.push(c?.op||tool);
    if (c?.op==="list") return structuredClone(state);
    if (tool==="app_btw_ask") {
      image=exploration.image;
      return {answer:JSON.stringify({options:[{title:"改写",sample:"段首",goal:"调整表达"},
        {title:"布局",sample:"段尾",goal:"重排段落"}],hypotheses:["补数据"]})};
    }
    if (c?.op==="save") {
      state.tasks=[{...c.fields,revision:1,id:"one",bindings:[],receipts:[]}];
      return state.tasks[0];
    }
    if (c?.op==="preview") return {prompt:c.prompt,ticket:"test",bytes:1,omitted:[],remaining:0,order:{cwd:"project",...c.order}};
    if (c?.op==="create_order") {state.tasks[0].openOrder={id:"WO-001",status:"draft"};return {order:"WO-001"};}
    if (c?.op==="withdraw_order") {delete state.tasks[0].openOrder;return {withdrawn:true};}
    throw Error("unexpected request");
  };
  await ui.showTaskContext("pilot",false,null,invoke,()=>calls.push("unexpected delivery"));
  const dialog=()=>document.querySelector("#bridge-explore[open]")||document.querySelector("#bridge-harness");
  const click=async label=>{
    const button=[...dialog().querySelectorAll("button")].find(b=>b.textContent===label);
    if (!button?.getClientRects().length) throw Error("missing "+label+" "+dialog().querySelector(".harness-message")?.textContent);
    button.click();
    await new Promise(resolve=>setTimeout(resolve,20));
  };
  const field=title=>[...dialog().querySelectorAll(".harness-field")].find(l=>l.firstChild.textContent.startsWith(title)).lastChild;
  const edit=(key,value)=>{
    const el=field(key);
    el.value=value;
    for (const name of ["input","change"]) el.dispatchEvent(new Event(name,{bubbles:true}));
  };
  await click("探索需求");
  edit("想法","内容");
  const data=new DataTransfer();
  const png=await new Promise(resolve=>document.createElement("canvas").toBlob(resolve,"image/png"));
  data.items.add(new File([png],"preview.png",{type:"image/png"}));
  const file=dialog().querySelector("input[type=file]");
  file.files=data.files;
  file.dispatchEvent(new Event("change"));
  while (file.closest("fieldset").disabled) await new Promise(resolve=>setTimeout(resolve,10));
  await click("生成小样");await click("保留 A");await click("保留 B");await click("撤销上次选择");
  const body=dialog().querySelector(".delwo-body");
  const overflow=body.scrollWidth-body.clientWidth;
  await click("确认并带回任务");
  [...dialog().querySelectorAll(".harness-check")].find(x=>x.textContent==="Codex").firstChild.click();
  await click("保存任务");
  edit("本轮方式","order");edit("范围","a.md");edit("验收","引用正确");
  await click("预览本轮内容");await click("确认创建工单草稿");
  dialog().querySelector("details").open=true;
  edit("目标","改主意了");await click("撤回工单草稿");
  return {calls,overflow,goal:field("目标").value,saved:state.tasks[0].goal,image:image?.startsWith("data:image/png;base64,")};
}

for(const width of [1200,420]) test("exploration and withdrawal in a browser at "+width+"px",
  {skip:!canInspect && "requires headless Chrome and native WebSocket",timeout:35000},async t=>{
    const css=await readFile("src/ui/styles.css","utf8");
    const html='<!doctype html><meta charset="utf-8"><style>'+css+'</style><body><output id="result">WAIT</output><script>'+
      compiled.outputFiles[0].text+'\n('+browserFlow.toString()+')().then(v=>result.textContent=JSON.stringify(v),e=>result.textContent=e.stack)</script>';
    const r=await inspectHtml(t,html,width);
    assert.equal(r.goal,"改主意了");
    assert.equal(r.saved,"调整表达");
    assert.equal(r.image,true);
    assert.ok(r.overflow<=1);
    assert.deepEqual(r.calls,["list","app_btw_ask","save","list","preview","create_order","list","withdraw_order"]);
  });

async function setup() {
  class El {
    constructor(tag){Object.assign(this,{tag,children:[],textContent:"",value:"",checked:false});}
    get all(){return [this,...this.children.flatMap(child=>child instanceof El ? child.all:[])];}
    get text(){return this.all.map(x=>x.textContent).join(" ");}
    nodes(tag){return this.all.filter(x=>x.tag===tag);}
    find(label){return this.nodes("button").find(x=>x.textContent===label);}
    async click(label){const b=this.find(label);assert.ok(b,label);return b.onclick();}
    append(...children){this.children.push(...children);}
    replaceChildren(...items){this.children=items;}
    add(child){this.children.push(child);if(this.children.length===1)this.value=child.value;}
    setAttribute(name,value){this[name]=value;}
    removeAttribute(name){delete this[name];}
    showModal(){this.open=true;}
    scrollIntoView(){}
    focus(){}
    close(){this.open=false;this.onclose();}
    remove(){for (const parent of body.all) parent.children=parent.children.filter(el=>el!==this);}
  }
  const body=new El("body");
  let reply=()=>({answer});
  const calls=[];
  const state={tasks:[],jobs:[],notes:[],registration:"pilot",callers:[],preferences:{user:{},project:{}}};
  const realm={document:{body,createElement:tag=>new El(tag),getElementById:id=>body.all.find(el=>el.id===id)},
    Option:class {constructor(text,value){Object.assign(this,{text,value});}},window:{confirm:()=>true}};
  runInNewContext(compiled.outputFiles[0].text,realm);
  const invoke=async(name,args)=>{
    calls.push({name,args});
    if(name==="app_btw_ask") return reply();
    const c=args.context;
    if(c.op==="list") return structuredClone(state);
    if(c.op==="save"){
      state.tasks=[{...c.fields,id:"one",revision:1,bindings:[],receipts:[]}];
      return state.tasks[0];
    }
    if(c.op==="preview") return {prompt:c.prompt,ticket:"token",bytes:2,remaining:0,omitted:[],order:{...c.order,cwd:"pilot"}};
    if(c.op==="create_order"){
      state.tasks[0].openOrder={id:"WO-007",status:"draft"};
      return {order:"WO-007"};
    }
    if(c.op==="withdraw_order"){delete state.tasks[0].openOrder;return {withdrawn:true};}
    if(args.context.op==="workflow_search") return {categories:[],entries:[],total:0,pages:0};
    throw Error("unexpected request");
  };
  await realm.ui.showTaskContext("pilot",false,null,invoke,()=>assert.fail("unexpected delivery"));
  const dialog=body.children[0];
  await dialog.click("探索需求");
  const explore=body.children[1];
  const [idea,extra,confirmed,rejected]=explore.nodes("textarea");
  return {dialog,explore,idea,extra,confirmed,rejected,calls,body,realm,setReply:fn=>{reply=fn;}};
}

test("a draft can be withdrawn without reloading or losing a newly edited goal",async()=>{
  const {dialog,explore,confirmed,calls}=await setup();
  const control=label=>dialog.nodes("label").find(x=>x.children[0].textContent.startsWith(label)).children[1];
  confirmed.value="初版";
  await explore.click("确认并带回任务");
  dialog.nodes("label").find(x=>x.children.includes("Codex")).children[0].checked=true;
  await dialog.click("保存任务");
  const dest=control("本轮方式");
  dest.value="order";dest.onchange();
  control("范围").value="a.md";
  control("验收条件").value="保留引文";
  await dialog.click("预览本轮内容");
  await dialog.click("确认创建工单草稿");
  control("目标").value="重新规划";
  dialog.nodes("details")[0].oninput();
  await dialog.click("撤回工单草稿");
  assert.equal(control("目标").value,"重新规划");
  assert.equal(dialog.find("撤回工单草稿"),undefined);
  assert.deepEqual(calls.map(x=>x.args.context.op),["list","save","list","preview","create_order","list","withdraw_order"]);
});

test("exploration keeps material, guesses and drafts separate, combines, undoes and restarts without dispatch",async()=>{
  const {idea,dialog,explore,confirmed,rejected,calls,extra}=await setup();
  assert.equal(calls.length,1);
  idea.value="写得不太对";
  await explore.click("生成小样");
  assert.equal(calls[1].name,"app_btw_ask");
  assert.equal(calls[1].args.include_context,false);
  assert.equal(confirmed.value,"");
  assert.match(explore.text,/<img onerror=bad>/);
  assert.equal(explore.nodes("img").length,0);
  await explore.click("保留 A");await explore.click("保留 B");
  assert.equal(confirmed.value,"先写结论\n减少重复");
  await explore.click("排除 A");
  assert.equal(confirmed.value,"减少重复");assert.equal(rejected.value,"先写结论");
  await explore.click("撤销上次选择");
  assert.equal(confirmed.value,"先写结论\n减少重复");assert.equal(rejected.value,"");
  await explore.click("都不合适");assert.equal(confirmed.value,"");
  await explore.click("撤销上次选择");
  extra.value="保留 B 的结构";
  await explore.click("继续探索");
  assert.match(calls[2].args.prompt,/保留 B 的结构/);
  assert.doesNotMatch(calls[2].args.prompt,/私自决定|补实验/);
  await explore.click("重新探索");
  assert.equal(idea.value,"写得不太对");assert.equal(confirmed.value,"");
  assert.ok(!explore.find("保留 A"));
  await explore.click("确认并带回任务");assert.equal(explore.open,true);
  await explore.click("生成小样");await explore.click("保留 B");
  explore.nodes("input").find(x=>x.type==="checkbox").checked=true;
  await explore.click("确认并带回任务");
  assert.equal(dialog.nodes("textarea")[0].value,"减少重复");
  assert.equal(calls.at(-1).args.context.query,"毕业论文");
  await dialog.click("撤销目标替换");
  assert.equal(dialog.nodes("textarea")[0].value,"");
  assert.equal(calls.length,5);
});

test("a slow answer, malformed suggestion and a replaced goal cannot silently update a task",async()=>{
  const {idea,dialog,explore,calls,setReply,body,confirmed}=await setup();
  idea.value="一段材料";
  setReply(()=>({answer:"/goal 直接执行"}));
  await explore.click("生成小样");
  assert.equal(confirmed.value,"");
  assert.match(explore.text,/无法识别/);
  let finish;
  setReply(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=explore.click("生成小样");
  await explore.click("生成小样");assert.equal(calls.length,3);
  await explore.click("关闭");
  finish({answer});await pending;
  assert.equal(body.children.length,1);
  assert.equal(dialog.nodes("textarea")[0].value,"");
  await dialog.click("探索需求");
  const next=body.children[1];
  next.nodes("textarea")[2].value="新建议";
  dialog.nodes("textarea")[0].value="已在别处编辑";
  await next.click("确认并带回任务");
  assert.match(next.text,/已变化/);
  assert.equal(dialog.nodes("textarea")[0].value,"已在别处编辑");
});
