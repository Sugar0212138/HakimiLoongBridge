import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";
import { buildHelp } from "../../scripts/build-help.mjs";

const file = name => new URL("../../" + name, import.meta.url);
const manual = await readFile(file("docs/user-manual.md"), "utf8");
const pages = buildHelp(manual);

test("the single-file UI embeds the manual once, using the same topics in both views", async () => {
  const html = await readFile(file("dist/monitor.html"), "utf8");
  assert.equal(html.split(pages).length, 2);
  assert.match(html, /id="st-help"/);
  assert.match(html, /id="btn-help"/);
  assert.deepEqual(Array.from(pages.matchAll(/<h3>(.*?)<\/h3>/g), m => m[1]),
    Array.from(manual.matchAll(/^#{2,3} (.*)$/gm), m => m[1]));
  assert.match(pages, /BRIDGE-01/);
  assert.match(pages, /<ol start="4">/);
  assert.match(pages, /待核对、发送状态未知/);
  assert.match(pages, /<code>codex_session_id<\/code>/);
  assert.doesNotMatch(pages, /<a |<img|<script|<iframe|https?:|`|\| ---/i);
});

test("manual markup is limited to offline formatting and preserves literal code", () => {
  const html = buildHelp("## A & B\r\n\r\n<img src=x onerror=bad()>\r\n[link](https://example.com)\r\n> `</script>`");
  assert.match(html, /A &amp; B/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<code>&lt;\/script&gt;<\/code>/);
  assert.doesNotMatch(html, /<img|<script|href=|example\.com/);
  assert.throws(() => buildHelp("# Missing chapters"), /No help topics/);
});

// Provide only dialog and text-node operations. No Bridge, fetch, timers or storage.
test("offline help mounts on demand, searches literally and tears down without touching the draft", async () => {
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(file("src/ui/help.ts"))],
    bundle: true, format: "iife", globalName: "help", write: false, define: { __BRIDGE_HELP__: JSON.stringify(pages) } });
  const draft = { value: "do not send" };
  const buttons = [], marks = [];
  const search = { value: "", focus() { this.focused = true; } };
  const elements = {
    input: search, nav: { append: button => buttons.push(button) }, button: {}, small: {}, ".help-pages > p": {},
    article: {
      querySelector: () => ({ insertAdjacentHTML() {} }),
      querySelectorAll: () => Array.from(pages.matchAll(/<section><h3>(.*?)<\/h3>(.*?)<\/section>/g), m => ({
        textContent: m[1] + m[2].replace(/<[^>]+>/g, ""),
        querySelector: selector => selector === "h3" ? { textContent: m[1] } : null,
        querySelectorAll: () => [], normalize() {},
      })),
    },
  };
  let mounted;
  const document = {
    activeElement: draft,
    documentElement: { dataset: {} },
    body: { append: el => { mounted = el; } },
    querySelector: selector => selector === "#bridge-help[open]" ? mounted : null,
    createElement: tag => {
      if (tag === "dialog") return {
        setAttribute() {},
        querySelector: selector => elements[selector],
        showModal() { this.open = true; },
        close() { this.onclose(); },
        remove() { mounted = undefined; },
      };
      if (tag === "button") return {
        setAttribute() { this.selected = true; }, removeAttribute() { this.selected = false; }, scrollIntoView() {},
      };
      assert.equal(tag, "mark");
      return {};
    },
    createTreeWalker(section) {
      let next = true;
      return { nextNode() { if (next) { next = false; return true; } return false; },
        currentNode: { textContent: section.textContent, replaceWith(...parts) {
          marks.push(...parts.filter(p => typeof p === "object").map(p => p.textContent));
        } } };
    },
  };
  const ctx = vm.createContext({ document, NodeFilter: { SHOW_TEXT: 4 } });
  vm.runInContext(outputFiles[0].text, ctx);
  assert.equal(mounted, undefined);
  const { openHelp } = ctx.help;
  document.documentElement.dataset.desktopCollapsed = "true";
  openHelp();
  assert.equal(mounted, undefined);
  document.documentElement.dataset.desktopCollapsed = "false";
  openHelp();
  const first = mounted;
  assert.ok(first.open);
  assert.ok(first.innerHTML.includes(pages));
  openHelp();
  assert.equal(first, mounted);
  assert.equal(search.focused, true);
  const find = value => {
    search.value = value;
    search.oninput();
    return buttons.find(button => button.selected)?.textContent;
  };
  assert.equal(find("续接"), "续接与复核");
  assert.equal(find("smoke.MD   NGROK"), "试一次只读派单");
  assert.ok(marks.includes("SMOKE.md"));
  assert.equal(find(".*[<button>"), undefined);
  assert.equal(elements[".help-pages > p"].hidden, false);
  assert.equal(find(""), "开始聊天");
  buttons.at(-1).onclick();
  assert.equal(buttons.at(-1).selected, true);
  const escape = { key: "Escape", stopPropagation() {}, preventDefault() {} };
  mounted.onkeydown({ ...escape, isComposing: true });
  assert.equal(mounted, first);
  mounted.onkeydown(escape);
  assert.equal(mounted, undefined);
  openHelp();
  elements.button.onclick();
  assert.equal(mounted, undefined);
  assert.equal(draft.value, "do not send");
});
