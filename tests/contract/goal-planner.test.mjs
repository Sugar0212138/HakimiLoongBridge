import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {goalCommand,goalQuestionFor,goalPriorities,suggestedGoal} from "../../src/shared/goal-design.mjs";
import {extractSlashGoal as nativeGoal} from "../../src/backend/engine-appserver.mjs";

const bundled=await build({
  stdin:{contents:'export * from "./goal-planner.ts";export * from "./goal-store.ts";',
    resolveDir:fileURLToPath(new URL("../../src/ui/",import.meta.url))},
  bundle:true,format:"iife",globalName:"ui",write:false,
});

test("priorities keep the same inputs and produce questions, never native goals",()=>{
  const outputs=new Set();
  for(const priority of Object.keys(goalPriorities)) {
    const text=goalQuestionFor("/goal 只核查积分边界",priority,"仅可读测试数据，不扩充样本");
    assert.equal(nativeGoal(text),null);
    assert.ok(text.includes("/goal 只核查积分边界") && text.includes("仅可读测试数据，不扩充样本"));
    outputs.add(text);
  }
  assert.equal(outputs.size,Object.keys(goalPriorities).length);
  assert.throws(()=>goalQuestionFor(" ","decide",""));
  assert.throws(()=>goalQuestionFor("x","__proto__",""));
});

test("a recommendation must be a single final command, with no goal controls, truncation or mixed instructions",()=>{
  for(const a of ["已解决","请看 /goal 示例","/goal A\n/goal B","/goal A\n暂缓","/goal clear","/goal OFF","/goal STOP",
    "/goal pause","/goal /goal other","/goal [GOAL_ACHIEVED]","/goal "+ "x".repeat(4001)])
    assert.equal(suggestedGoal(a),"",a.slice(0,40));
  for(const a of ["","/goal","/goal resume","start\n/goal stop","/steer hi","a\u2028b"]) assert.throws(()=>goalCommand(a));
  assert.equal(suggestedGoal("已有首测。\r\n/goal 查看留出结果\r\n"),"查看留出结果");
  assert.equal(goalCommand("/goal 复核精度"),"/goal 复核精度");
});

function setup(target="codex") {
  let mounted;
  const nodes=[],calls=[],inputEvents=[],writes=[];
  class Node {
    constructor(tag) {
      this.tag=tag;this.value="";this.children=[];this.events={};this.attrs={};
      this.isConnected=true;nodes.push(this);
    }
    setAttribute(key,value) {this.attrs[key]=value;}
    hasAttribute(key) {return Object.hasOwn(this.attrs,key);}
    after(el) {this.nextElementSibling=el;}
    append(...items) {this.children.push(...items);}
    add(option) {if(!this.value)this.value=option.value;}
    addEventListener(name,fn) {this.events[name]=fn;}
    focus() {}
    scrollIntoView() {}
    showModal(){this.open=true;}
    close(){this.open=false;this.onclose();}
    remove(){mounted=undefined;}
    dispatchEvent(e){inputEvents.push(e.type);}
  }
  const document={getElementById:()=>mounted,createElement:t=>new Node(t),body:{append(el){mounted=el;}}};
  const context=vm.createContext({document,Event,Option:class {constructor(label,value){this.value=value;}},
    localStorage:{getItem:()=>null,setItem:(...args)=>writes.push(args)}});
  vm.runInContext(bundled.outputFiles[0].text,context);
  const anchor=new Node("button"),input=new Node("textarea");
  input.value="核对候选方法";
  const source=target==="codex"?{target,thread_id:"t1",work_order_id:"w1",cwd:"demo"}:
    {target,overseer_thread_id:"a1",cwd:"demo"};
  let answer="先核对基线。\n/goal 按原标准比较，交付原始记录和适用范围。";
  const host={getScope:()=>"session",getActiveSessionId:()=>"s1",
    async callServer(name,args){calls.push({name,args});return typeof answer==="function"?answer():{answer};}};
  const bind=()=>context.ui.bindGoalPlanner(anchor,input,host,()=>source);
  bind();bind();
  const trigger=anchor.nextElementSibling;
  trigger.onclick();
  const get=(tag,label)=>nodes.find(n=>n.tag===tag&&(!label || n.textContent===label));
  const click=label=>get("button",label).onclick();
  return {ui:context.ui,source,calls,input,inputEvents,writes,get,click,nodes,trigger,setAnswer:a=>answer=a};
}

test("editing and adopting make no main call, no persisted goal, and only one draft input event",async()=>{
  const t=setup(), {ui,calls,input,inputEvents,writes}=t;
  const body="核对"+"变量".repeat(180)+"，若不成立给出反例。";
  t.setAnswer("依据与边界\n/goal "+body);
  assert.equal(calls.length,0);
  assert.equal(t.nodes.filter(n=>n.hasAttribute("data-plan-goal")).length,1);
  await t.click("只读拟定");
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,"app_btw_ask");
  assert.equal(calls[0].args.include_context,false);
  for(const id of ["work_order_id","thread_id","overseer_thread_id"])assert.ok(!(id in calls[0].args));
  assert.equal(input.value,"核对候选方法");
  const draft=t.nodes.filter(n=>n.tag==="textarea").at(-1);
  assert.equal(draft.value,body);
  draft.value+="仅用本地材料。";
  await t.click("替换原输入框草稿");
  assert.equal(input.value,"/goal "+draft.value);
  const parsed=ui.extractSlashGoal(input.value);
  const effective=ui.wrapPromptWithGoal(parsed.prompt,{goal:parsed.goalText,criteria:[]},"codex");
  assert.deepEqual(nativeGoal(effective),{action:"set",objective:draft.value});
  assert.deepEqual(inputEvents,["input"]);
  assert.deepEqual(writes,[]);
  assert.equal(calls.length,1);
});

test("reference to the original conversation needs the checkbox and cannot cross a changed context",async()=>{
  for(const target of ["overseer","codex"]) {
    const t=setup(target);
    t.get("input").checked=true;
    await t.click("只读拟定");
    assert.equal(t.calls[0].args.include_context,true);
    assert.equal(t.calls[0].args[target==="codex"?"thread_id":"overseer_thread_id"],target==="codex"?"t1":"a1");
    t.source.cwd="changed";
    await t.click("替换原输入框草稿");
    assert.equal(t.input.value,"核对候选方法");
    t.source.cwd="demo";t.input.value="new draft";
    await t.click("替换原输入框草稿");
    assert.equal(t.input.value,"new draft");
    assert.deepEqual(t.inputEvents,[]);
    assert.deepEqual(t.writes,[]);
  }
});

test("a no-go answer, failure or a late reply cannot replace an existing draft",async()=>{
  const t=setup();
  t.setAnswer("仅需作者确认，暂缓。");
  await t.click("只读拟定");
  await t.click("替换原输入框草稿");
  assert.deepEqual(t.inputEvents,[]);
  t.setAnswer(()=>{throw Error("unavailable");});
  await t.click("只读拟定");
  assert.equal(t.get("button","只读拟定").disabled,false);
  let release;
  t.setAnswer(()=>new Promise(resolve=>{release=resolve;}));
  const pending=t.click("只读拟定");
  await t.click("只读拟定");
  assert.equal(t.calls.length,3);
  await t.click("关闭");
  release({answer:"/goal 迟到的建议"});
  await pending;
  assert.equal(t.input.value,"核对候选方法");
  assert.deepEqual(t.inputEvents,[]);
  assert.deepEqual(t.writes,[]);
});
