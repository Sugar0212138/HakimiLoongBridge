import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { geminiTimeline, appendGeminiTurns } from "../../src/ui/gemini-turn.mjs";

test("Gemini uses the current chat's numbered AGY outline and keeps settings outside the composer",async()=>{
  const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../../src/ui/gemini-layout.ts",import.meta.url))],
    bundle:true,format:"iife",globalName:"layout",write:false});
  const storage=new Map();
  const ctx=vm.createContext({localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}});
  vm.runInContext(outputFiles[0].text,ctx);
  const {geminiWorkspaceStart,geminiWorkspaceEnd,geminiOutline,bindSizeGrip}=ctx.layout;
  assert.doesNotMatch(geminiWorkspaceStart,/bridge-project-relay|bridge-gemini-picker/);
  assert.match(geminiWorkspaceEnd,/gemini-side[\s\S]*bridge-gemini-picker[\s\S]*bridge-project-relay[\s\S]*data-gemini-outline/);
  const binding={profile:"a",url:"one"};
  const turn={profile:"a",conversation:"one",confirmedAt:1,status:"completed",draft:"same",prompt:"internal",reply:"first"};
  const timeline=geminiTimeline({binding,turns:[{...turn,conversation:"other"},turn,
    {...turn,status:"generating",reply:undefined,preview:"new partial"}]},binding);
  const items=geminiOutline(timeline);
  const output=[];
  const ownerDocument={createElement:()=>({append(){},setAttribute(k,v){this[k]=v;}})};
  appendGeminiTurns({ownerDocument,append:el=>output.push(el)},timeline,{});
  assert.deepEqual(output.map(el=>el["data-turn-anchor"]),["0","1"]);
  assert.deepEqual(Array.from(items,i=>[i.index,i.roundLabel,i.prompt,i.status]),[[0,"#1","same","completed"],[1,"#2","same","running"]]);

  for(const axis of ["width","height"]) {
    const grip={setPointerCapture(){},setAttribute(){},removeAttribute(){}};
    const values={};
    const target={style:{setProperty:(k,v)=>{values[k]=v;},removeProperty:k=>delete values[k]},
      toggleAttribute(){},getBoundingClientRect:()=>({width:264,height:75})};
    const key="--gemini-"+axis;
    bindSizeGrip(grip,target,axis);
    grip.onpointerdown({button:0,pointerId:1,clientX:400,clientY:300,preventDefault(){}});
    grip.onpointermove({pointerId:2,clientX:100,clientY:100});
    assert.equal(values[key],undefined);
    grip.onpointermove({pointerId:1,clientX:300,clientY:240});
    grip.onlostpointercapture({pointerId:1});
    const expected=axis==="width"?"364px":"135px";
    assert.equal(values[key],expected);
    delete values[key];
    bindSizeGrip(grip,target,axis);
    assert.equal(values[key],expected);
    grip.ondblclick();
    assert.equal(values[key],undefined);
  }
});

test("Gemini defaults to plain chat and honors an explicit empty project even with a single registered project", async () => {
  const {outputFiles} = await build({entryPoints:[fileURLToPath(new URL("../../src/ui/project-relay.ts", import.meta.url))],
    bundle:true, format:"iife", globalName:"relay", write:false});
  let saved = null;
  const ctx = vm.createContext({localStorage:{getItem:() => saved}});
  vm.runInContext(outputFiles[0].text, ctx);
  const snap = {registeredProjects:["ray"], settings:{activeController:"gemini"}};
  assert.equal(ctx.relay.selectedProject(snap), "");
  snap.settings.projectRelay = {projectId:"ray"};
  assert.equal(ctx.relay.selectedProject(snap), "ray");
  saved = "";
  assert.equal(ctx.relay.selectedProject(snap), "");
  saved = "ray";
  assert.equal(ctx.relay.selectedProject(snap), "ray");
  saved = null;
  snap.settings = {activeController:"agy"};
  assert.equal(ctx.relay.selectedProject(snap), "ray");
});

test("Gemini Codex picker keeps project and web chat selections separate and never picks a thread implicitly", async () => {
  const {outputFiles} = await build({entryPoints:[fileURLToPath(new URL("../../src/ui/project-relay.ts", import.meta.url))],
    bundle:true, format:"iife", globalName:"relay", write:false});
  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; this.isConnected = true; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this[name] = value; }
    add(option) { this.append(option); }
    get options() { return this.children; }
    querySelector(tag) { return this.children.find(child => child.tag === tag); }
  }
  let panel, Panel, project = null, chat = {profile:"p",url:"a"};
  const customElements = {define:(_, ctor) => { Panel = ctor; }};
  const ctx = vm.createContext({window:{customElements}, customElements, HTMLElement:Element, Event,
    document:{createElement:tag=>new Element(tag), querySelectorAll:()=>[panel]},
    Option:class {constructor(text,value) {Object.assign(this,{text,value});}},
    localStorage:{getItem:()=>project,setItem:(_,id)=>{project=id;}}});
  vm.runInContext(outputFiles[0].text, ctx);
  const snap = {registeredProjects:["ray","smoke"],settings:{activeController:"gemini"}};
  const active = () => ctx.relay.selectedCodexTarget(project,chat);
  const refresh = () => panel.dispatchEvent(new Event("project-change"));
  const choose = (element, value) => {element.value = value; element.onchange();};
  const picker = () => panel.querySelector("div");
  const setMode = mode => choose(picker().querySelector("select"),mode);
  ctx.relay.installProjectRelay(()=>snap, async (name,args)=>{
    assert.equal(name,"app_project_relay");
    assert.equal(args.codex_sessions,true);
    return {codexSessions:[{id:"thread-"+args.project_id,title:"Only authorized session"}]};
  },null,assert.fail,()=>chat,()=>async id=>{
    assert.equal(id,"ray");
    return {webMcp:"offline",tunnel:"unconfirmed",grant:"expired"};
  });
  panel = new Panel();
  panel.connectedCallback();
  assert.equal(picker(),undefined);
  choose(panel.querySelector("select"),"ray");
  assert.equal(active(),undefined);
  await picker().querySelector("button").onclick();
  assert.match(panel.children.find(c=>c.role==="status").textContent,/启动 Web MCP.*ngrok.*授权已过期/);
  assert.equal(active(),undefined);
  setMode("new");
  assert.equal(active().mode,"new");
  setMode("resume");
  await new Promise(resolve=>setImmediate(resolve));
  const sessions = picker().children.find(c=>c["aria-label"]==="当前授权项目的 Codex 对话");
  assert.equal(sessions.value,"");
  assert.equal(sessions.options[1].value,"thread-ray");
  choose(sessions,"thread-ray");
  assert.equal(active().resume_session_id,"thread-ray");
  const mention = () => picker().querySelector("label").querySelector("input");
  assert.equal(mention().checked,false);
  assert.equal(active().autoMention,false);
  const toggle = mention();
  toggle.checked=true;
  toggle.onchange();
  assert.equal(mention().checked,true);
  assert.equal(active().mode,"resume");
  assert.equal(active().resume_session_id,"thread-ray");
  snap.models=[{id:"local-model",displayName:"Local",efforts:["low","medium"]}];
  refresh();
  const control=label=>picker().children.find(c=>c["aria-label"]===label);
  choose(control("Codex 模型"),"local-model");
  assert.equal(control("Codex 推理强度").value,"low");
  choose(control("Codex 推理强度"),"medium");
  assert.equal(ctx.relay.selectedCodexExecution("ray").reasoning_effort,"medium");
  assert.equal(ctx.relay.selectedCodexExecution("smoke"),undefined);
  assert.equal(active().resume_session_id,"thread-ray");
  chat = {...chat,url:"b"}; refresh();
  assert.equal(active(),undefined);
  chat = {...chat,url:"a"}; refresh();
  assert.equal(active().resume_session_id,"thread-ray");
  assert.equal(mention().checked,true);
  choose(panel.querySelector("select"),"smoke");
  assert.equal(active(),undefined);
  snap.settings.activeController = "agy"; refresh();
  assert.equal(picker(),undefined);
});

test("sidebar removal defaults to local only, lets the operator opt in per original, and cancels without submitting",async()=>{
  const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL("../../src/ui/conversation-removal.ts",import.meta.url))],
    bundle:true,format:"iife",globalName:"removal",write:false});
  const nodes=[],submissions=[];
  const document={
    body:{append(){}},getElementById:()=>null,
    createElement(tag) {
      const node={tag,checked:false,children:[],append(...rows){this.children.push(...rows);},
        setAttribute(){},showModal(){},close(){this.onclose();},remove(){}};
      nodes.push(node);
      return node;
    }
  };
  const ctx=vm.createContext({document});
  vm.runInContext(outputFiles[0].text,ctx);
  const show=(local=true)=>{
    nodes.length=0;
    ctx.removal.chooseRemoval({kind:"gemini",title:"same title",original:"https://gemini.google.com/app/first",
      local,linked:[{id:"a"},{id:"b",blocked:"shared"}]},async value=>submissions.push(JSON.parse(JSON.stringify(value))),assert.fail);
    const [cancel,confirm]=nodes.filter(n=>n.tag==="button");
    const [original,first,shared]=nodes.filter(n=>n.tag==="input");
    return {dialog:nodes[0],cancel,confirm,original,first,shared};
  };
  show().cancel.onclick();
  assert.equal(submissions.length,0);
  const plain=show();
  assert.equal(plain.confirm.textContent,"仅从 Bridge 移除");
  await plain.confirm.onclick();
  const selected=show();
  assert.equal(selected.shared.disabled,true);
  selected.first.checked=true;
  selected.dialog.onchange();
  await selected.confirm.onclick();
  const remote=show(false);
  assert.equal(remote.confirm.disabled,true);
  remote.original.checked=true;
  remote.dialog.onchange();
  assert.equal(remote.confirm.disabled,false);
  assert.equal(remote.confirm.textContent,"核对并删除网页对话");
  await remote.confirm.onclick();
  assert.deepEqual(submissions,[{original:false,codex:[]},{original:false,codex:["a"]},{original:true,codex:[]}]);
});

test("Studio handles window state before the first Snapshot and follows confirmed controller changes", async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../../src/ui/studio.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "studio", write: false,
  });
  const renderer = vm.createContext({ document: { addEventListener() {} } });
  vm.runInContext(outputFiles[0].text, renderer, { filename: "studio.js" });

  const buttons = ["agy", "gemini"].map(controller => ({
    dataset: { stSwitchCtrl: controller },
    classList: { toggle(_name, value) { this.active = value; } },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { this[name] = handler; },
  }));
  const rail = {dataset:{}};
  const root = {
    innerHTML: "",
    querySelector(selector) {
      if (selector === "#st-rail-list" && current?.settings.activeController === "gemini") return rail;
      return selector === ".st-rail" && this.innerHTML ? {} : null;
    },
    querySelectorAll(selector) { return selector === "[data-st-switch-ctrl]" && this.innerHTML ? buttons : []; },
  };
  let current = null, confirmSwitch;
  const studio = renderer.studio.createStudioFrontend(root, {
    getSnapshot: () => current,
    getDesktopState: () => ({ alwaysOnTop: true }),
    fmtTokens: String,
    switchActiveController: controller => new Promise(resolve => {
      confirmSwitch = () => {
        current = { ...current, settings: { activeController: controller } };
        resolve(current);
      };
    }),
  });

  // Desktop init applies window state before app_get_snapshot returns.
  studio.syncDesktopState();
  current = { settings: { activeController: "agy" }, engine: { runningJobs: 0 }, counts: {} };
  studio.render(current);
  const classic = await readFile(new URL("../../src/ui/index.html", import.meta.url), "utf8");
  for (const shell of [classic, root.innerHTML]) {
    assert.match(shell,/data-bridge-resources>资源与性能/);
    const header = shell.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0];
    assert.match(header, /<bridge-gemini-notice\b/);
    assert.doesNotMatch(shell.replace(header, ""), /<bridge-gemini-notice\b/);
  }
  const pressed = () => buttons.map(b => [b.classList.active, b["aria-pressed"]]);
  assert.deepEqual(pressed(), [[true, "true"], [false, "false"]]);

  const switching = buttons[1].click();
  studio.syncDesktopState();
  assert.deepEqual(pressed(), [[true, "true"], [false, "false"]]);
  confirmSwitch();
  await switching;
  assert.deepEqual(pressed(), [[false, "false"], [true, "true"]]);
  assert.match(rail.innerHTML, /<bridge-gemini-list>/);
});
