import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import vm from "node:vm";
import {build} from "esbuild";
import {canInspect,openBrowser} from "../fixtures/board-browser.mjs";
import {Storage} from "../../src/backend/storage.mjs";
import {ProjectRegistry} from "../../src/backend/project-registry.mjs";
import {createWorkerRuntime} from "../../src/desktop/backend-worker.mjs";
import {shareSavedFeedback} from "../../src/desktop/feedback-sharing.mjs";

for(const mode of ["classic","studio"])test(mode+" feedback, extensions, history and the original composer",
  {skip:!canInspect&&"requires isolated browser",timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"bridge-extension-ui-"));
  await new ProjectRegistry(dir).register({id:"sample",rootDir:dir});
  const {handleMessage:request}=createWorkerRuntime({desktop:true,store:new Storage(dir),resourceMode:"fast",
    engine:{live:new Map()},overseer:{live:new Map()},gemini:{close(){}}});
  t.after(async()=>{await request({kind:"shutdown"});await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const bundle=await build({entryPoints:["src/ui/mock-snapshot.ts"],bundle:true,format:"iife",globalName:"data",write:false});
  const scope=vm.createContext({});
  vm.runInContext(bundle.outputFiles[0].text,scope);
  const snapshot=scope.data.MOCK_SNAPSHOT;
  snapshot.settings.activeController="agy";
  snapshot.overseerThreads=[];
  let opened=0;
  const filePath=join(dir,"test-export.json");
  const native={worker:{request},dialog:{showMessageBox:async()=>({response:0}),showSaveDialog:async()=>({filePath})},
    shell:{openExternal:async()=>{opened++;}}};
  const actions=[];
  const {evaluate,wait}=await openBrowser(t,{mode,snapshot,width:mode==="studio"?1080:440,height:780,
    invoke:(name,payload)=>{
      if(!["extensions","feedback_history","product_feedback"].includes(name))throw Error("unexpected "+name);
      actions.push(name);
      if(name==="product_feedback"&&["issue","export"].includes(payload.op))return shareSavedFeedback(payload,native);
      return request({kind:name,payload});
    }});
  await evaluate(`
    const api=window.codexBridgeDesktop;
    api.extensions=p=>api.invokeTool("extensions",p);
    api.feedbackHistory=p=>api.invokeTool("feedback_history",p);
    api.productFeedback=p=>api.invokeTool("product_feedback",p);
    window.find=s=>{
      const root=[...document.querySelectorAll("dialog[open]")].at(-1);
      return [...root.querySelectorAll(root.id==="bridge-help"?"header button":"button")]
        .find(b=>b.textContent===s&&!b.hidden);
    };
    window.feedback=()=>document.querySelector("#bridge-feedback");
    window.menu=()=>document.querySelector("#bridge-extensions");
    window.row=id=>menu()?.querySelector('[data-extension="bridge.'+id+'"]');
    window.draft=document.querySelector("${mode==="studio"?"#st-new-input":"#ov-new-prompt"}");
    setValue(draft,"unsent");
    document.querySelector("${mode==="studio"?"#st-help":"#btn-help"}").click();
  `);
  const click=async label=>{
    const target="find("+JSON.stringify(label)+")";
    await wait(target+"&&!"+target+".disabled");
    await evaluate(target+".click()");
  };
  await wait('find("反馈与建议")');
  assert.deepEqual(actions,["extensions"]);
  await click("反馈与建议");
  await wait('feedback()?.textContent.includes("还没有本机反馈")');
  await evaluate('setValue(feedback().querySelector("textarea"),"sample feedback")');
  await click("预览脱敏内容");
  await click("确认保存到本机");
  await click("打开 GitHub 草稿");
  await wait('feedback().textContent.includes("已取消")');
  assert.equal(opened,0);
  await click("导出 JSON");
  await wait('feedback().textContent.includes("已导出")');
  assert.equal(JSON.parse(await readFile(filePath,"utf8")).description,"sample feedback");
  await click("关闭 Esc");
  await wait("!feedback()");
  await click("扩展管理");
  await wait('row("feedback")?.textContent.includes("已加载")');
  assert.equal(await evaluate("menu().scrollWidth<=menu().clientWidth"),true);
  await evaluate('menu().querySelector("details").open=true');
  await click("预览组合");
  await click("取消变更");
  assert.equal(await evaluate('row("feedback").textContent.includes("已加载")'),true);
  for(const minor of [1,2]) {
    const json=await readFile("packages/official/placement-1."+minor+".0.bridge.json","utf8");
    await evaluate(`(()=>{
      const input=menu().querySelector('input[type="file"]'),transfer=new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(json)}],"placement.bridge.json",{type:"application/json"}));
      input.files=transfer.files;input.dispatchEvent(new Event("change"));
    })()`);
    await click("确认应用变更");
    await wait('row("placement")?.textContent.includes("官方包 1.'+minor+'.0")');
  }
  await evaluate('row("placement").querySelector("details").open=true');
  await click("回滚到 1.1.0");
  await click("确认应用变更");
  await wait('row("placement")?.textContent.includes("官方包 1.1.0")');
  await evaluate('row("placement").querySelector("details").open=true');
  await click("移除独立包");
  await click("确认应用变更");
  await wait('row("placement")&&!row("placement").textContent.includes("官方包")');
  await click("查看外部清单");
  await wait('find("导入核对清单")');
  const sample=await readFile("packages/examples/paper.checklist.json","utf8");
  await evaluate(`(()=>{
    const input=row("checklists").querySelector('input[type="file"]'),transfer=new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(sample)}],"example.json",{type:"application/json"}));
    input.files=transfer.files;input.dispatchEvent(new Event("change"));
  })()`);
  await wait('find("确认保存清单")');
  assert.match(await evaluate('row("checklists").textContent'),/作者身份未核验.*公式、图表/);
  await click("确认保存清单");
  await wait('find("移除清单")');
  await evaluate('find("移除清单").closest("details").open=true');
  await click("移除清单");
  await click("确认移除清单");
  await wait('!find("移除清单")&&!row("checklists").textContent.includes("公式、图表")');
  await wait('menu().querySelector("select").options.length===2');
  await evaluate('const picker=menu().querySelector("select");setValue(picker,picker.options[1].value)');
  await wait('row("pdf")?.textContent.includes("限制此项目")');
  assert.equal(await evaluate('!!row("feedback")'),false);
  await evaluate('row("pdf").querySelector("button").click()');
  await wait('row("pdf").textContent.includes("解除限制")&&row("evidence").textContent.includes("依赖不可用")');
  await evaluate('row("pdf").querySelector("button").click()');
  await wait('row("pdf").textContent.includes("限制此项目")');
  await evaluate('setValue(picker,"")');
  await wait('row("feedback")?.textContent.includes("已加载")');
  await evaluate('row("pdf").querySelector("button").click()');
  await wait('row("pdf").textContent.includes("已关闭")&&row("evidence").textContent.includes("依赖不可用")');
  await evaluate('row("pdf").querySelector("button").click()');
  await wait('row("pdf").textContent.includes("按需启用")&&row("evidence").textContent.includes("按需启用")');
  await evaluate('row("feedback").querySelector("button").click()');
  await wait('row("feedback").textContent.includes("已关闭")');
  await click("关闭 Esc");
  await wait("!menu()");
  await click("反馈历史");
  await wait('feedback()?.querySelector("[aria-label=已保存反馈]")?.options.length===2');
  await evaluate('const select=feedback().querySelector("[aria-label=已保存反馈]");setValue(select,select.options[1].value)');
  await wait('find("删除本机反馈")');
  assert.equal(await evaluate('!!(feedback().querySelector("textarea")||find("导出 JSON")||find("打开 GitHub 草稿"))'),false);
  await click("关闭 Esc");
  await wait("!feedback()");
  assert.equal(await evaluate('document.querySelector("#bridge-help article").hidden'),false);
  await click("扩展管理");
  await wait('row("feedback")?.textContent.includes("已关闭")');
  await evaluate('row("feedback").querySelector("button").click(); menu().close()');
  await wait("!menu()");
  await click("反馈与建议");
  await wait('feedback()?.querySelector("[aria-label=已保存反馈]")?.options.length===2');
  await click("关闭 Esc");
  await wait("!feedback()");
  await click("关闭 Esc");
  await wait('!document.querySelector("#bridge-help")');
  assert.equal(await evaluate("draft.value"),"unsent");
  assert.deepEqual(await evaluate("window.testErrors"),[]);
});
