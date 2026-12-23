import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const {outputFiles} = await build({
  entryPoints:[fileURLToPath(new URL("../../src/ui/model-presets.ts",import.meta.url))],
  bundle:true, format:"iife", globalName:"presets", write:false,
});
const context = vm.createContext({Option:class {
  constructor(textContent,value) { Object.assign(this,{textContent,value}); }
}});
vm.runInContext(outputFiles[0].text, context);
const {groupOverseerModels,pickTierInFamily,syncOverseerFamilySelects,handleOverseerFamilyChange} = context.presets;

test("AGY fallback includes the published Gemini tiers, with CLI IDs independent of display names", ()=>{
  const groups=groupOverseerModels(null);
  for (const [family,prefix] of [["Helium","gemini-helium"],["Hydrogen","gemini-4-hydrogen"],
      ["Carbon","gemini-4-carbon"],["Neon","gemini-4-neon"]]) {
    const group=groups.find(g=>g.family==="Gemini "+family);
    assert.ok(group, family);
    const levels=family==="Carbon"?["low","medium","high"]:["low","medium","high","xhigh"];
    assert.deepEqual(Array.from(group.tiers,t=>t.id),levels.map(level=>prefix+"-"+level));
    assert.equal(pickTierInFamily(group).id,prefix+"-high");
  }
});

test("open AGY selectors keep the chosen tier when the CLI catalog replaces the presets", ()=>{
  const select=()=>({options:[], get selectedIndex(){return this.options.findIndex(o=>o.value===this.value);},
    replaceChildren(...options){this.options=options;}});
  const family=select(), tier=select();
  const id="gemini-helium-low";
  syncOverseerFamilySelects(null,family,tier,id,"默认");
  const snap={overseerModels:[{id,displayName:"Gemini Helium (Low)"},
    {id:"future-high",displayName:"Future (High)"},{id:"future-low",displayName:"Future (Low)"}]};
  syncOverseerFamilySelects(snap,family,tier,tier.value,"默认");
  assert.equal(family.value,"Gemini Helium");
  assert.deepEqual(family.options.map(o=>o.value),["","Gemini Helium","Future"]);
  assert.deepEqual(tier.options.map(o=>o.value),[id]);
  family.value="Future";
  assert.equal(handleOverseerFamilyChange(snap,family,tier),"future-low");
  assert.equal(tier.value,"future-low");
  family.value="";
  assert.equal(handleOverseerFamilyChange(snap,family,tier),"");
  assert.equal(tier.disabled,true);
});
