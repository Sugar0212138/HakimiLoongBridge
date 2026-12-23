import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const script = await fs.readFile(new URL("../../chrome/gemini/usage.js", import.meta.url), "utf8");

function fixture() {
  const view = {buttons: [], panels: [], login: []};
  function element(label, attrs = {}) {
    return {
      innerText: label, getAttribute: k => attrs[k] ?? null, getClientRects: () => [1],
      closest: () => null, contains: () => false, querySelector: () => null, querySelectorAll: () => [],
    };
  }
  const document = {querySelectorAll(s) {
    if (s.startsWith('[role="dialog"]')) return view.panels;
    if (s.startsWith("button,")) return view.buttons;
    if (s.startsWith("a[href")) return view.login;
    throw Error("Unexpected selector " + s);
  }};
  const window = {}; window.top = window;
  let listener;
  vm.runInNewContext(script, {window, location: {origin: "https://gemini.google.com"}, document,
    getComputedStyle: () => ({visibility:"visible"}),
    chrome: {runtime: {id:"self", onMessage:{addListener(fn) { listener = fn; }}}}});
  function step(state = {}) {
    let answer;
    listener({op:"usage_step", ...state}, {id:"self"}, r => { answer = r; });
    return answer;
  }
  return {view, element, step};
}

test("usage reader opens Settings and Usage Limits, reads the named official panel and ignores chat controls", () => {
  const {view, element, step} = fixture();
  const settings = element("设置和帮助"), usage = element("使用限额");
  const fake = {...element("设置和帮助"), closest: () => ({}), click: () => assert.fail("clicked chat content")};
  view.buttons = [settings, fake];
  settings.click = () => { view.buttons = [usage]; };
  usage.click = () => { view.panels = [element("5 小时用量\n已用 12%\n19:00 重置", {"aria-label":"使用限额"})]; };
  assert.equal(step().status, "openedSettings");
  assert.equal(step({openedSettings:true}).status, "openedUsage");
  const read = step({openedSettings:true, openedUsage:true});
  assert.equal(read.status, "ok");
  assert.equal(read.text, "5 小时用量\n已用 12%\n19:00 重置");
});

test("missing, ambiguous and chat panels cannot supply numbers; a labelled numeric meter can", () => {
  const {view, element, step} = fixture();
  const panel = element("Updated 12:30", {"aria-label":"Usage limits"});
  view.panels = [panel];
  assert.equal(step().status,"waiting");
  panel.innerText = "Weekly limit";
  panel.querySelectorAll = s => s.includes("progressbar") ? [element("", {"aria-label":"Weekly usage", "aria-valuetext":"30% remaining"})] : [];
  assert.match(step().text, /Weekly usage 30% remaining/);
  view.panels = [panel, { ...panel }];
  assert.equal(step().status,"waiting");
  view.panels = [{...panel, querySelector: () => ({})}];
  assert.equal(step().status,"waiting");
  view.login = [element("Sign in")];
  assert.equal(step().status,"login");
});
