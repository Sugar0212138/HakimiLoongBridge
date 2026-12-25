import {openFeedback} from "./product-feedback.js";
import {openExtensions,type ExtensionList} from "./extensions.js";
import {openProfile} from "./capability-profile.js";

// The single-file build embeds escaped, static sections. Nothing is mounted
// or indexed until the user asks for help.
declare const __BRIDGE_HELP__: string;

export function openHelp(): void {
  if (document.documentElement.dataset.desktopCollapsed === "true") return;
  const previous = document.querySelector<HTMLDialogElement>("#bridge-help[open]");
  if (previous) {
    previous.querySelector("input")?.focus();
    return;
  }

  const dialog = document.createElement("dialog");
  dialog.id = "bridge-help";
  dialog.setAttribute("aria-labelledby", "help-title");
  dialog.innerHTML = `
    <header>
      <h2 id="help-title">帮助中心</h2>
      <button type="button" class="btn btn-xs btn-ghost" title="关闭帮助 (Esc)">关闭 Esc</button>
    </header>
    <div class="help-search">
      <input type="search" autofocus maxlength="80" aria-label="搜索使用手册" placeholder="搜索手册，多个关键词用空格分开" />
      <small role="status"></small>
    </div>
    <div class="help-pages">
      <nav aria-label="帮助主题"></nav>
      <article tabindex="0" aria-label="操作说明">${__BRIDGE_HELP__}</article>
      <p hidden>没有匹配的主题，请换一个关键词或清空搜索。</p>
    </div>`;
  const input = dialog.querySelector("input")!;
  const nav = dialog.querySelector("nav")!;
  const article = dialog.querySelector("article")!;
  const status = dialog.querySelector("small")!;
  const empty = dialog.querySelector<HTMLElement>(".help-pages > p")!;
  article.querySelector("h3")!.insertAdjacentHTML("afterend", `
    <figure aria-label="Studio 界面示意">
      <div>顶栏 <span>主控: AGY</span><span>Gemini 网页</span></div>
      <div>输入框旁 <span>主控</span><span>Codex</span></div>
    </figure>`);

  const topics = Array.from(article.querySelectorAll("section"), section => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = section.querySelector("h3")!.textContent;
    nav.append(button);
    button.onclick = () => select(section);
    return { section, button, text: section.textContent!.toLowerCase() };
  });

  let words: string[] = [];
  function select(selected?: HTMLElement) {
    empty.hidden = !!selected;
    nav.hidden = article.hidden = !selected;
    for (const { section, button } of topics) {
      section.hidden = selected !== section;
      if (section.hidden) button.removeAttribute("aria-current");
      else {
        button.setAttribute("aria-current", "true");
        button.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    if (!selected) return;
    // Only touch the page being read. Other pages keep their plain search text.
    for (const mark of selected.querySelectorAll("mark")) mark.replaceWith(mark.textContent!);
    selected.normalize();
    if (words.length) highlight(selected, words);
    article.scrollTop = 0;
    const hit = selected.querySelector("mark");
    if (hit && hit.getBoundingClientRect().top > article.getBoundingClientRect().bottom - 36) {
      hit.scrollIntoView({ block: "center" });
    }
  }

  function search() {
    words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = topics.filter(({ text, button }) => {
      button.hidden = !words.every(word => text.includes(word));
      return !button.hidden;
    });
    status.textContent = matches.length + " 个主题";
    const exact = matches.find(({ button }) => words.every(word => button.textContent!.toLowerCase().includes(word)));
    select((exact || matches[0])?.section);
  }

  dialog.querySelector("button")!.onclick = () => dialog.close();
  const call=typeof window!=="undefined" && window.codexBridgeDesktop?.productFeedback;
  const profile=typeof window!=="undefined" && window.codexBridgeDesktop?.capabilityProfile;
  if(profile) {
    const button=document.createElement("button");
    button.type="button";
    button.className="btn btn-xs btn-ghost";
    button.textContent="个人能力档案";
    button.onclick=()=>openProfile(profile);
    dialog.querySelector(".help-search")!.append(button);
  }
  let feedback:HTMLDialogElement|undefined,manager:HTMLDialogElement|undefined;
  const desktop=typeof window!=="undefined"&&window.codexBridgeDesktop;
  const extensions=desktop&&desktop.extensions,history=desktop&&desktop.feedbackHistory;
  const feedbackButton=document.createElement("button");
  if(call) {
    const button=feedbackButton;
    button.type="button";
    button.className="btn btn-xs btn-ghost";
    button.textContent="反馈与建议";
    button.hidden=!!extensions;
    button.onclick=()=>{feedback=openFeedback(call);};
    dialog.querySelector("header")!.insertBefore(button,dialog.querySelector("button"));
  }
  if(extensions) {
    let revision=-1;
    const update=(list:ExtensionList)=>{
      if(list.revision<revision||!dialog.open)return;
      revision=list.revision;
      const item=list.items.find(entry=>entry.id==="bridge.feedback");
      const available=item&&["active","ready","loading"].includes(item.status);
      feedbackButton.hidden=!available&&!history;
      feedbackButton.textContent=available?"反馈与建议":"反馈历史";
      feedbackButton.onclick=()=>{
        if(available&&call)feedback=openFeedback(call);
        else if(history)feedback=openFeedback(history,true);
      };
    };
    const button=document.createElement("button");
    button.type="button";
    button.className="btn btn-xs btn-ghost";
    button.textContent="扩展管理";
    button.onclick=()=>{manager=openExtensions(extensions,update);};
    dialog.querySelector("header")!.insertBefore(button,dialog.querySelector("button"));
    void extensions<ExtensionList>({op:"list"}).then(update).catch(()=>update({revision:0,coreOnly:true,items:[]}));
  }
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); dialog.close(); }
    if (e.key === "F1") { e.preventDefault(); input.focus(); }
  };
  input.oninput = search;
  dialog.onclose = () => { manager?.close();feedback?.close();dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  search();
}

// Search terms and matches are always plain text, including punctuation.
function highlight(section: HTMLElement, words: string[]) {
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const pattern = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
  for (const node of nodes) {
    const text = node.textContent!;
    let start = 0;
    const parts: (string | HTMLElement)[] = [];
    for (const match of text.matchAll(pattern)) {
      const mark = document.createElement("mark");
      mark.textContent = match[0];
      parts.push(text.slice(start, match.index), mark);
      start = match.index! + match[0].length;
    }
    if (parts.length) (node as Text).replaceWith(...parts, text.slice(start));
  }
}
