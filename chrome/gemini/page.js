(() => {
  if (location.origin !== "https://gemini.google.com" || window.top !== window) return;
  const pageVersion = chrome.runtime.getManifest().version;
  if (window.__acBridgeGeminiPage === pageVersion) return;
  window.__acBridgeGeminiPage = pageVersion;
  const normalize = s => String(s || "").normalize("NFC").replace(/\s+/g, " ").trim();
  const visible = e => e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const find = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const here = () => {
    const account = location.pathname.match(/^\/u\/(\d+)\//)?.[1];
    if (new URLSearchParams(location.search).getAll("authuser").some(value => value !== account)) return "";
    return location.origin + location.pathname.replace(/\/$/, "");
  };
  const inputAreas = "input-area-v2, input-container, chat-input, .input-area-container";
  const controlAreas = inputAreas + ", form";
  const editable = '[contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]';
  const editorSelector = `:is(rich-textarea, ${inputAreas}) :is(textarea, ${editable}), .ql-editor:is(${editable})`;
  const excludedEditor = 'user-query, model-response, message-content, [role="dialog"], .ql-clipboard, .cdk-visually-hidden, [hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], [aria-readonly="true"]';
  function composers() {
    const candidates = new Set(find(document, editorSelector).filter(el =>
      !el.disabled && !el.readOnly && !el.closest(excludedEditor) &&
      Array.from(el.getClientRects()).some(r => r.width > 0 && r.height > 0) &&
      (!el.checkVisibility || el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}))));
    return [...candidates].filter(el => {
      if (el.tagName === "TEXTAREA" || el.hasAttribute("tabindex") && el.tabIndex >= 0) return true;
      // Descendants of the same editing host share its input and its draft.
      for (let p = el.parentElement; p?.isContentEditable; p = p.parentElement) {
        if (candidates.has(p)) return false;
      }
      return true;
    });
  }
  function ownsControls(editor, editors) {
    const controls = editor.closest(controlAreas);
    return controls && editors.every(other => other === editor || !controls.contains(other));
  }
  let editorChoice, choosingOn;
  function composer(editors = composers()) {
    if (editorChoice?.url !== here()) editorChoice = null;
    if (editorChoice) {
      const el = editorChoice.element;
      return editors.includes(el) && ownsControls(el, editors) ? el : null;
    }
    return editors.length === 1 ? editors[0] : null;
  }
  const value = el => el.tagName === "TEXTAREA" ? el.value : el.innerText;
  function hasDraft(input) {
    if (input.tagName === "TEXTAREA") return input.value.length > 0;
    const blank = input.classList.contains("ql-blank");
    const placeholder = input.getAttribute("data-placeholder") || input.getAttribute("aria-placeholder");
    // Inspect editable content, independently of the editor's rendered hint.
    // A blank flag alone can be stale. Text, chips and other embeds still win.
    function hasContent(node) {
      if (node.nodeType === 3) return !!node.data && !(blank && /^[\u200B\uFEFF]+$/u.test(node.data));
      if (node.nodeType !== 1 || node.matches("br, wbr")) return false;
      if (blank && placeholder && node.matches('[contenteditable="false"][aria-hidden="true"]') &&
          node.textContent === placeholder && !node.childElementCount) return false;
      if (node.matches('[contenteditable="false"], img, svg, canvas, video, audio, iframe, input, object, math')) return true;
      return Array.from(node.childNodes).some(hasContent);
    }
    return Array.from(input.childNodes).some(hasContent);
  }
  const appMention = "@ACBridge Web";
  // Rich editors can surround a non-editable mention with caret placeholders.
  // Never remove characters inside the task or any of its identifiers.
  const edgeMarkers = s => s.replace(/^[\s\u200B\uFEFF]+|[\s\u200B\uFEFF]+$/gu, "");
  const appName = appMention.slice(1);
  const appLabel = text => [appMention,appName].includes(edgeMarkers(normalize(text)));
  function mentionChip(input) {
    // Quill can wrap one non-editable label in another non-editable element.
    const all = [...input.querySelectorAll('[contenteditable="false"]')];
    const roots = all.filter(el => !all.some(parent => parent !== el && parent.contains(el)));
    if (!roots.length) return {};
    if (roots.length !== 1) return {error:"多个不可编辑标签"};
    const chip = roots[0];
    const label = edgeMarkers(normalize(chip.textContent)) || chip.getAttribute?.("aria-label");
    if (!appLabel(label)) return {error:"无法确认应用标签"};
    return {chip};
  }
  // Read paragraph boundaries from the editor, even when innerText runs adjacent
  // paragraphs together. A chip must be the first meaningful node in the draft.
  function editorLines(input, chip) {
    const parts = [""];
    let found = false, invalid = false;
    function read(node) {
      if (node === chip) {
        const leading = edgeMarkers(parts.join("\n"));
        if (leading && leading !== "@") invalid = true;
        found = true;
        parts.length = 1;
        parts[0] = appMention + " ";
      } else if (node.nodeType === 3) parts[parts.length - 1] += node.data;
      else if (node.nodeType === 1) {
        const block = /^(P|DIV|BR|LI)$/.test(node.tagName);
        if (block) parts.push("");
        for (const child of node.childNodes) read(child);
        if (block) parts.push("");
      }
    }
    for (const node of input.childNodes) read(node);
    return {parts, found, invalid};
  }
  function sameMentionText(raw, expected, chip = false) {
    if (!expected.startsWith(appMention + " ")) return false;
    const shown = edgeMarkers(normalize(raw));
    if (!shown.startsWith(appMention)) return false;
    const suffix = shown.slice(appMention.length);
    return (chip || /^[\s\u200B\uFEFF]/u.test(suffix)) &&
      edgeMarkers(suffix.trim()) === expected.slice(appMention.length).trim();
  }
  function compareDraft(input, text) {
    const raw = value(input);
    const expected = normalize(text);
    const shown = edgeMarkers(normalize(raw));
    const addressed = expected.startsWith(appMention + " ");
    if (input.tagName === "TEXTAREA" || !addressed) return {ok:normalize(raw) === expected, shown};
    const {chip,error} = mentionChip(input);
    if (error) return {error,shown};
    const direct = sameMentionText(raw,expected,!!chip);
    if (!chip && direct) return {ok:true};
    const lines = editorLines(input,chip);
    if (lines.invalid) return {error:"应用标签位置不符",shown};
    if (chip && !lines.found && !direct) return {error:"无法定位应用标签",shown};
    if (direct && !lines.found) return {ok:true,chip};
    // Never accept a changed body on the strength of a label or request ID.
    // Both the DOM and the rendered text must account for the complete task.
    if ((lines.found || lines.parts.length > 1) && sameMentionText(lines.parts.join("\n"),expected,!!chip)) {
      const body = expected.slice(appMention.length).trim();
      // Only omit separators proven to be paragraph boundaries, never spaces
      // within a line, an identifier or the JSON payload.
      const joined = edgeMarkers(normalize(lines.parts.join("")).slice(appMention.length));
      const prefixes = chip ? [appMention,appName,""] : [appMention];
      if (prefixes.some(prefix => shown.startsWith(prefix) && [body,joined].includes(edgeMarkers(shown.slice(prefix.length)))))
        return {ok:true,chip};
    }
    return {shown,chip};
  }
  const filledCorrectly = (input,text) => compareDraft(input,text).ok === true;
  function mismatchHint(result, text) {
    const expected = normalize(text), shown = result.shown;
    const marker = expected.lastIndexOf('ACBridge {"project_id":');
    const zone = result.error || (marker >= 0 && !shown.endsWith(expected.slice(marker)) ? "派单参数" :
      !result.chip && expected.startsWith(appMention + " ") && !shown.startsWith(appMention) ? "应用前缀" : "任务正文");
    return "（" + zone + "，网页 " + shown.length + " 字，原文 " + expected.length + " 字）";
  }
  // Only send structure and comparison results. Never include the actual editor
  // contents, snippets of user input, identifiers, or DOM markup in diagnostics.
  function mismatchFacts(input, result, text) {
    const shown = result.shown, expected = normalize(text);
    let first = 0;
    while (first < expected.length && expected[first] === shown[first]) first++;
    const params = ["project_id","request_id","dispatch_key","resume_session_id"];
    const flags = params.map(key => {
      const needle = '"' + key + '":"';
      const at = expected.lastIndexOf(needle);
      const end = expected.indexOf('"', at + needle.length);
      return at < 0 || end < 0 ? "-" : shown.includes(expected.slice(at,end+1)) ? "1" : "0";
    }).join("");
    return {first, fields:flags, chips:input.querySelectorAll('[contenteditable="false"]').length,
      markers:(shown.match(/[\u200B\uFEFF\u2060]/gu)||[]).length,
      rendered:shown.length, expected:expected.length, plain:!expected.startsWith(appMention + " ")};
  }
  function existingMention(input) {
    const text = value(input);
    if (input.tagName === "TEXTAREA") return text.trim() === appMention ? {text} : null;
    const {chip,error} = mentionChip(input);
    if (error || (chip ? !appLabel(text) || !appLabel(input.textContent)
      : edgeMarkers(text) !== appMention || edgeMarkers(input.textContent) !== appMention)) return null;
    const embeds = input.querySelectorAll("img, svg, canvas, video, audio, iframe, input, object, math, button");
    if (Array.from(embeds).some(el => !chip?.contains(el))) return null;
    return {text, chip};
  }
  function canFill(input, mention) {
    if (!mention) return !hasDraft(input);
    const current = existingMention(input);
    return current?.text === mention.text && current.chip === mention.chip;
  }
  let lastFill, checkedDraft;
  document.addEventListener("beforeinput", e => {
    if (e.isTrusted && checkedDraft?.input.contains(e.target)) checkedDraft = null;
    if (e.isTrusted && lastFill?.input.contains(e.target)) {
      lastFill = null;
      prepared = null;
    }
  }, true);
  function draftBlocker(input) {
    if (!hasDraft(input)) return null;
    const sameFill = lastFill?.input === input && lastFill.url === here() && lastFill.value === value(input);
    return {attention:"page", error: sameFill
      ? "网页仍保留 Bridge 上次填写的草稿。请先核对原页的消息记录并保存草稿，清空输入框后再点「重新打开」。"
      : "Gemini 网页输入框已有草稿。请点「去 Gemini 处理」，将需要的内容另存并清空输入框，再回 Bridge 点「重新打开」。"};
  }
  const sendSelector = 'button.send-button, button[data-test-id="send-button"], button[aria-label="Send message" i], button[aria-label="Send" i], button[aria-label="发送消息"], button[aria-label="发送"]';
  const stopSelector = 'button.stop, button.stop-button, button[data-test-id="stop-button"], button[aria-label*="Stop response" i], button[aria-label*="Stop generating" i], button[aria-label*="停止回答"], button[aria-label*="停止生成"]';
  const busy = () => find(document, stopSelector).length > 0;
  const notices = () => find(document, '[role="alert"], [role="alertdialog"]').filter(el =>
    !el.closest('user-query, model-response, message-content, rich-textarea, [contenteditable="true"]'));
  let previousNotices = new Map();
  function newPageNotice(requestId) {
    if (clicked !== requestId) return null;
    for (const el of notices()) {
      const text = normalize(el.innerText);
      if (!text || previousNotices.get(el) === text) continue;
      if (/达到.{0,16}(上限|限额)|已用完.{0,12}(额度|次数)|(?:reached|hit) your .{0,16}limit|usage limit reached/i.test(text))
        return {status:"page_changed", reason:"Gemini 网页提示已达到用量限制，请查看原页的额度说明。"};
      if (/出了点问题|发生错误|出错了|something went wrong|failed to generate/i.test(text))
        return {status:"page_changed", reason:"Gemini 网页报告生成出错，请打开原页查看提示。"};
    }
    return null;
  }
  const queries = () => [...document.querySelectorAll("user-query")];
  function answerText(response) {
    if (!response) return "";
    // Some pages mount hidden alternate answers or a thinking panel alongside the presented answer.
    const presented = ".presented-response-container";
    const blocks = selector => [...response.querySelectorAll(selector)].filter(el =>
      !el.closest('[hidden], [inert], [aria-hidden="true"], thinking-overlay, model-thoughts, message-actions, .response-footer') &&
      visible(el) && el.innerText?.trim());
    const outer = nodes => nodes.filter(el => !nodes.some(other => other !== el && other.contains(el)));
    const markdown = blocks("message-content .markdown, .markdown-main-panel");
    for (const selector of ["message-content", ".markdown-main-panel", ".model-response-text", ".response-content"]) {
      const candidates = selector === ".markdown-main-panel" ? markdown : blocks(selector);
      const shown = candidates.filter(el => el.closest(presented));
      if (new Set(shown.map(el => el.closest(presented))).size > 1) return "";
      const bodies = outer(shown.length ? shown : candidates);
      if (!bodies.length) continue;
      // One response can have several message-content siblings with different renderers.
      // Select markdown within each body so a plain-text tail survives alongside it.
      const parts = bodies.flatMap(body => {
        if (selector !== "message-content") return [body];
        const nested = outer(markdown.filter(el => body.contains(el)));
        return nested.length ? nested : [body];
      });
      return parts.map(el => el.innerText.trim()).join("\n\n");
    }
    return "";
  }
  const queryText = node => normalize((node.querySelector(".query-text-full") || node.querySelector(".query-text") ||
    node.querySelector("[data-test-id='user-query']") || node).innerText);
  function dispatchedBody(expected) {
    // Some user bubbles render the app separately from the query. Only allow a
    // label-less match for a complete Bridge message with both unique IDs.
    if (!expected.startsWith(appMention + " ")) return;
    const start = expected.lastIndexOf('ACBridge {"project_id":');
    if (start < 0) return;
    try {
      const args = JSON.parse(expected.slice(start + "ACBridge ".length));
      if (/^turn-[\da-f-]{36}$/i.test(args.request_id) && /^exec-[\da-f-]{36}$/i.test(args.dispatch_key))
        return expected.slice(appMention.length).trim();
    } catch {}
  }
  function matchesPrompt(node, text) {
    const expected = normalize(text);
    const shown = queryText(node);
    if (shown === expected || sameMentionText(shown,expected)) return true;
    const body = dispatchedBody(expected);
    const matches = raw => {
      const value = normalize(raw);
      return value === expected || sameMentionText(value,expected) ||
        (!!body && (value === body || value === appName + " " + body));
    };
    if (body && matches(shown)) return true;
    const full = node.querySelector(".query-text-full");
    if (full && matches(full.textContent)) return true;
    const lines = [...node.querySelectorAll(".query-text-line")];
    if (lines.length && matches(lines.map(line => line.textContent).join(" "))) return true;
    const label = node.querySelector(".query-text");
    if (!label?.querySelector?.(".cdk-visually-hidden, .sr-only, [aria-hidden='true']")) return false;
    const copy = label.cloneNode(true);
    copy.querySelectorAll(".cdk-visually-hidden, .sr-only, [aria-hidden='true']").forEach(el => el.remove());
    return matches(copy.textContent);
  }
  // The accessible and visible copies can share one user-query. Require either a
  // previously confirmed message ID and display digest or the two-read review flow.
  function reviewMatches(node, text) {
    if (matchesPrompt(node,text)) return true;
    const expected = normalize(text);
    const shown = queryText(node);
    const label = /^(?:你说|你說|You said)(?:\s*[:：]\s*|\s+)/i.exec(shown);
    return !!label && !!expected && shown.slice(label[0].length) === expected + " " + expected;
  }
  const identity = node => node.getAttribute?.("data-message-id") || node.getAttribute?.("data-turn-id") ||
    node.closest("[data-turn-id], .conversation-container[id]")?.getAttribute("data-turn-id") ||
    node.closest(".conversation-container[id]")?.id || node.id || "";
  async function digest(data) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  }
  const prefix = nodes => digest(JSON.stringify(nodes.map(node => [identity(node), queryText(node)])));
  let clicked, prepared;
  let latestGesture = 0, clickGesture = 0;
  document.addEventListener("pointerdown", e => {
    if (!e.isTrusted) return;
    latestGesture++;
    if (choosingOn !== here() || e.button !== 0) return;
    const editors = composers();
    const matches = editors.filter(el => el.contains(e.target));
    if (matches.length === 1 && ownsControls(matches[0], editors)) {
      editorChoice = {url: here(), element: matches[0]};
      choosingOn = null;
    }
  }, true);
  window.addEventListener?.("popstate", () => { latestGesture++; editorChoice = null; choosingOn = null; lastFill = null; });
  let manualSends = 0, beforeClickManual = 0, stoppedRequest, clicking = false;
  const pageInstance = crypto.randomUUID();
  let lastInteraction = Date.now();
  const boundaries = new WeakMap();
  function nodeProof(user) {
    if (!boundaries.has(user)) boundaries.set(user, crypto.randomUUID());
    return {document:pageInstance, node:boundaries.get(user)};
  }
  function firstQuestion(text, closed = false) {
    const list = queries();
    if (!list.length || (!closed && list.length !== 1) || !matchesPrompt(list[0], text)) return null;
    if (closed && list.slice(1).some(user => matchesPrompt(user, text))) return null;
    const user = list[0];
    return {id:identity(user), ...nodeProof(user)};
  }
  // Trusted gestures are distinct from the extension's programmatic click.
  function manualSubmission(e) {
    if (!e.isTrusted || clicking) return;
    lastInteraction = Date.now();
    if (e.type === "click" && clicked && e.target.closest?.(stopSelector)) {
      stoppedRequest = clicked;
      return;
    }
    const input = composer();
    const clickedButton = e.type === "click" && e.target.closest?.(sendSelector);
    if (clickedButton && input && clickedButton === sendControl(input).button) {
      manualSends++;
      return;
    }
    const controls = input?.closest(controlAreas);
    if (!controls?.contains(e.target)) return;
    if (e.type === "submit" || (e.type === "click" && e.target.closest?.(sendSelector)) ||
        (e.type === "keydown" && e.key === "Enter" && !e.shiftKey && !e.isComposing)) manualSends++;
  }
  for (const type of ["click", "keydown", "submit"]) document.addEventListener(type, manualSubmission, true);
  const attachments = () => [...document.querySelectorAll('input[type="file"]')].some(el => el.files?.length) ||
    find(document, "input-area-v2 .attachment-container, input-area-v2 .file-preview, uploader-file-preview").length > 0;
  function sendControl(input) {
    const editors = composers();
    for (let area = input.closest(controlAreas); area; area = area.parentElement?.closest(controlAreas)) {
      if (editors.some(other => other !== input && area.contains(other))) break;
      const buttons = find(area, sendSelector).filter(b => !b.closest?.('[hidden], [inert], [aria-hidden="true"]'));
      if (!buttons.length) continue;
      if (buttons.length > 1) return {error:"同一输入区有多个发送按钮"};
      const button = buttons[0];
      if (button.disabled || button.getAttribute("aria-disabled") === "true") return {error:"网页的发送按钮仍不可用"};
      return {button};
    }
    return {error:"没有在这个输入框所属的区域找到发送按钮"};
  }
  // The model control belongs to the composer. Never search message bodies
  // or click an upgrade, link, or tool authorization while reading the menu.
  const modelTriggers = 'bard-mode-switcher button, model-switcher button, button.input-area-switch, ' +
    'button[data-test-id="bard-mode-menu-button"], button[data-test-id="model-selector"], ' +
    ':is(input-area-v2, input-container, chat-input, .input-area-container) button:is([aria-label*="模型"],[aria-label*="model" i],[data-test-id*="mode-switch"])';
  const menuSelector = '[role="menu"], [role="listbox"], .mat-mdc-menu-panel';
  // Some versions expose plain buttons without model IDs or selection roles.
  const plainModelName = /^(?:自动|自动选择|快速|思考|深度思考|Auto|Fast|Thinking|(?:Gemini\s*)?(?:\d+(?:\.\d+)?\s*)?(?:Helium|Hydrogen|Neon|Carbon|Argon|Flash|Pro))$/i;
  const effortNames = /^(?:(?:思考级别|思考强度|Thinking level)\s*[:：]?\s*)?(?:低|中|高|极高|最高|Low|Medium|High|Very high|Extra high|Max)$/i;
  const blockedChoice = /upgrade|subscribe|purchase|unlock|locked|\block\b|🔒|升级|解锁|已锁|锁定|订阅|购买|不可用|授权|允许|确认|同意|批准|拒绝|\b(?:allow|authorize|confirm|approve|deny|unavailable)\b/i;
  const modelRowId = /^(?:bard-mode-option|model-(?:option|menu-item|selector-option))(?:-|$)/i;
  function menuChoice(el) {
    const aria = el.getAttribute("aria-label") || "";
    const id = el.getAttribute("data-test-id") || "";
    if (el.disabled || el.getAttribute("aria-disabled")==="true" ||
        el.closest('a,[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],[role="link"],[role="dialog"],[data-test-id*="tool-confirmation"]') ||
        el.querySelector('a,[role="link"],[data-test-id*="lock"],[data-test-id*="upgrade"],[data-mat-icon-name="lock"],[fonticon="lock"]') ||
        blockedChoice.test([el.innerText,aria,id,el.getAttribute("title")].join(" "))) return;

    // A subtitle can mention another model or thinking level. Never scan it for a match.
    const title = el.querySelector('[data-test-id="model-name"],.model-name,.mode-title');
    const name = (title?.innerText || el.innerText?.trim() || aria).split(/\n/).map(normalize)
      .find(line=>line && !/^(?:check|check_circle|done|✓|✔|已选择|selected)$/i.test(line));
    if (!name || name.length>80) return;
    if (effortNames.test(name)) return {name,key:"efforts",el};
    if (!plainModelName.test(name)) {
      const modelRow = modelRowId.test(id) || el.getAttribute("data-model-id") || title;
      const selectable = ["menuitemradio","radio","option"].includes(el.getAttribute("role"));
      if (!modelRow && !(selectable && /^(?:Gemini\s+)?(?:\d+(?:\.\d+)?\s+)?[A-Z][A-Za-z0-9+-]*$/.test(name))) return;
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .+()（）_-]*$/u.test(name) ||
          /了解|更多|帮助|设置|管理|反馈|删除|发送|取消|\b(?:learn|more|help|settings|manage|feedback|delete|send|cancel)\b/i.test(name)) return;
    }
    return {name,key:"models",el};
  }
  const pickerButtons = () => find(document,modelTriggers).filter(b=>!b.disabled && !b.closest(excludedEditor+', a, [role="menu"], [role="listbox"]'));
  const openPanels = () => find(document,menuSelector).filter(el=>!el.closest(excludedEditor) && !el.querySelector(menuSelector));
  const marked = el => ["aria-checked","aria-selected","aria-pressed"].some(attr=>el.getAttribute(attr)==="true") ||
    !!el.querySelector('[data-test-id*="selected"],mat-icon[fonticon="check"],[data-mat-icon-name="check"]');
  function menuChoices(panel) {
    return find(panel,'[role="menuitemradio"],[role="menuitem"],[role="option"],[role="radio"],button')
      .map(menuChoice).filter(Boolean);
  }
  let readingModels=false;
  async function modelMenu(url, change) {
    if (readingModels) throw Error("正在读取网页模型");
    const buttons=pickerButtons(), button=buttons[0];
    const idle=()=>here()===url && !busy() && !prepared && !attachments() && composer() && !draftBlocker(composer()) &&
      !find(document,'[role="dialog"],[role="alertdialog"],[data-test-id="tool-confirmation"],[data-state="awaiting-confirmation"]').length;
    if (!idle() || openPanels().length) throw Error("请先处理原网页的草稿、菜单或正在生成的回答");
    if (buttons.length!==1) throw Error("没有识别到唯一的 Gemini 模型按钮，未切换");
    readingModels=true;
    let panel;
    const wait = async fn => {
      for(let i=0;i<20;i++) {
        const result=fn();
        if(result) return result;
        await new Promise(resolve=>setTimeout(resolve,60));
      }
      throw Error("未能核对 Gemini 模型菜单，请在原页检查当前选项");
    };
    const open = async trigger => {
      if (!idle() || openPanels().length) throw Error("网页状态已变化，请重新读取模型");
      trigger.click();
      panel=await wait(()=>{
        const panels=openPanels(), id=trigger.getAttribute("aria-controls");
        return panels.length===1 && (!id || panels[0].id===id) && panels[0];
      });
      return wait(()=>{const options=menuChoices(panel);return options.length && options;});
    };
    const snapshot = (choices,trigger) => {
      const available=key=>choices.filter(c=>c.key===key && choices.filter(x=>c.name===x.name).length===1).map(c=>c.name);
      const current=key=>{
        const picked=choices.filter(c=>c.key===key && marked(c.el));
        if (picked.length) return picked.length===1 && available(key).includes(picked[0].name) ? picked[0].name : "";
        const lines=(trigger.innerText?.trim() || trigger.getAttribute("aria-label") || "").split(/\n|·/).map(normalize);
        const matches=available(key).filter(name=>lines.includes(name));
        return matches.length===1 ? matches[0] : "";
      };
      return {models:available("models"),efforts:available("efforts"),model:current("models"),effort:current("efforts")};
    };
    try {
      let choices=await open(button);
      if (change) {
        const wanted=choices.filter(c=>c.key===change.key && c.name===change.name);
        const live=menuChoices(panel).filter(c=>c.key===change.key && c.name===change.name);
        if (!idle() || wanted.length!==1 || live.length!==1 || live[0].el!==wanted[0].el ||
            !panel.contains(wanted[0].el) || openPanels().length!==1 || openPanels()[0]!==panel)
          throw Error("原模型选项已变化，未切换");
        if (!marked(wanted[0].el)) {
          wanted[0].el.click();
          await new Promise(resolve=>setTimeout(resolve,280));
          if (!idle() || pickerButtons().length!==1) throw Error("无法核对切换结果，请重新读取模型");
          choices=openPanels().length===0 ? await open(pickerButtons()[0]) : menuChoices(panel);
        }
      }
      if (!idle() || pickerButtons().length!==1 || openPanels().length!==1 || openPanels()[0]!==panel)
        throw Error("网页已变化，请重新读取模型");
      const result=snapshot(choices,pickerButtons()[0]);
      if (change && result[change.key==="models"?"model":"effort"]!==change.name)
        throw Error("网页未明确显示所选模型或思考级别，请重新读取");
      return result;
    } finally {
      readingModels=false;
      if (panel && openPanels().includes(panel) && here()===url)
        panel.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",keyCode:27,bubbles:true}));
    }
  }
  function changeReason(stage) {
    const list = queries();
    if (here() !== stage.url) return "对话地址已变化";
    if (composer() !== stage.input) return "网页替换了输入框或出现了多个输入框";
    if (busy()) return "网页正在生成回答";
    if (attachments()) return "输入区出现了附件";
    if (manualSends !== stage.manual) return "检测到网页手动发送";
    if ((!stage.count && document.querySelectorAll("model-response").length) || list.length !== stage.count || list.at(-1) !== stage.last)
      return "网页消息位置已变化";
    return "";
  }
  const unchanged = stage => !changeReason(stage);
  function inspectDraft(url, turn) {
    checkedDraft = null;
    const input = composer();
    if (!input || here() !== url || busy() || attachments()) return {error:"原页忙碌、有附件或输入框不可用"};
    if (queries().length || document.querySelectorAll("model-response").length || manualSends || clicked)
      return {error:"原页已出现消息或发送操作，禁止再次点击"};
    if (!hasDraft(input)) return {error:"原页没有保留本轮草稿"};
    const result = compareDraft(input, turn.text);
    if (!result.ok) return {
      error:"网页草稿与 Bridge 原文不一致" + mismatchHint(result,turn.text) + "，未覆盖或发送",
      // Used only to report the relevant error among several open draft tabs.
      hasRequest:result.shown.includes('"request_id":' + JSON.stringify(turn.request_id))
    };
    const ticket = crypto.randomUUID();
    checkedDraft = {ticket, input, url, id:turn.request_id, text:turn.text, raw:value(input), chip:result.chip};
    return {ticket};
  }
  async function prepare(url, turn) {
    if (readingModels) return {error:"请等待网页模型操作结束"};
    prepared = null;
    const input = composer();
    if (here() !== url || !input || busy()) return { error: "原对话正在生成或输入框不可用" };
    const reuse = turn.draftTicket && checkedDraft;
    const mention = existingMention(input);
    if (turn.draftTicket) {
      if (!reuse || reuse.ticket !== turn.draftTicket || reuse.id !== turn.request_id || reuse.input !== input ||
          reuse.url !== url || reuse.text !== turn.text || reuse.raw !== value(input) || manualSends || clicked ||
          !turn.url.startsWith("new:") || !filledCorrectly(input, turn.text) ||
          (reuse.chip && !input.contains(reuse.chip)))
        return {error:"原草稿或网页已变化，请重新核对", ambiguous:true};
    } else if (mention) {
      if (!turn.text.startsWith(appMention + " ")) return {attention:"page", error:"网页输入框已有 @ACBridge Web。要沿用它，请在 Bridge 输入框旁点「提及应用」。要发送普通消息，请先在网页输入框移除该前缀。"};
    } else {
      const blocker = draftBlocker(input);
      if (blocker) return blocker;
    }
    if (attachments()) return { error: "网页输入区已有附件" };
    const list = queries(), last = list.at(-1);
    if (turn.url.startsWith("new:") ? (list.length || document.querySelectorAll("model-response").length) : !last)
      return { error: "网页消息与所选对话不符，已保留草稿" };
    const stage = { id: turn.request_id, url, input, last, count: list.length, manual: manualSends };
    if (turn.predecessor) {
      const prior=turn.predecessor;
      if (!last || !prior.id || identity(last)!==prior.id || prior.index!==list.length-1 ||
          list.filter(node=>identity(node)===prior.id).length!==1)
        return {error:"原派单已不是网页末轮，未填写或发送复核消息"};
      const responses=pairedResponses(last,null,[...document.querySelectorAll("model-response")]);
      if (responses.length!==1) return {error:"无法唯一匹配原回答，未自动复核"};
      const done=await observeAnswer(url,{request_id:prior.request_id,anchor:prior,bookmark:{count:prior.index},sawGenerating:prior.sawGenerating},
        last,responses[0]);
      if (done.status!=="final" || done.anchor.displayDigest!==prior.displayDigest ||
          await digest(done.text)!==prior.answerDigest) return {error:"原轮内容或状态已变化，未自动复核"};
      stage.review={response:responses[0],text:done.text,query:queryText(last)};
    }
    if (last && !boundaries.has(last)) boundaries.set(last, crypto.randomUUID());
    const bookmark = { count: list.length, digest: await prefix(list), lastId: last ? identity(last) : "", document: pageInstance, node: last ? boundaries.get(last) : pageInstance };
    const intact = () => reuse ? checkedDraft === reuse && reuse.raw === value(input) && filledCorrectly(input,turn.text) : canFill(input,mention);
    if (!unchanged(stage) || !intact()) return { error: "网页草稿或消息已变化", ambiguous: true };
    input.focus();
    if (document.activeElement !== input || !unchanged(stage) || !intact())
      return { error: "无法确认所选输入框已获得焦点，已保留草稿" };
    const insertion = mention ? turn.text.slice(appMention.length) : turn.text;
    checkedDraft = null;
    if (!reuse && input.tagName === "TEXTAREA") {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, input.value + insertion);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (!reuse) {
      if (mention) {
        const end = document.createRange();
        end.selectNodeContents(input);
        end.collapse(false);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(end);
        if (!selection.isCollapsed || selection.anchorNode !== input || selection.anchorOffset !== input.childNodes.length)
          return {error:"无法定位到 @ACBridge Web 之后，请核对网页输入框。"};
      }
      if (!document.execCommand("insertText", false, insertion)) return { error: "无法填写输入框，请核对网页草稿" };
    }
    const fill = {input, url, value:value(input)};
    lastFill = fill;
    const deadline = Date.now() + 3500;
    const settle = Date.now() + 800;
    for (;;) {
      const reason = changeReason(stage);
      if (lastFill !== fill || reason || (mention?.chip && !input.contains(mention.chip)))
        return {error:reason || "填写后检测到手动编辑或应用标签已变化", ambiguous:true};
      const result = compareDraft(input, turn.text);
      if (!result.ok) {
        if (!reuse && Date.now() < settle) {
          await new Promise(resolve => setTimeout(resolve, 80));
          continue;
        }
        return {error:"网页已填入文字，但输入框内容与本轮原文不一致" + mismatchHint(result,turn.text), ambiguous:true,
          mismatch:mismatchFacts(input,result,turn.text)};
      }
      fill.value = value(input);
      const {button, error} = sendControl(input);
      if (button) {
        prepared = { ...stage, button, bookmark, chip:result.chip, original:reuse?.raw };
        return { bookmark };
      }
      if (Date.now() >= deadline) return {attention:"page", error:"任务文字已填入，" + error + "。Bridge 尚未点击，网页草稿已保留。"};
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  function commit(url, turn) {
    if (clicked === turn.request_id) return { clicked: true };
    const stage = prepared;
    prepared = null;
    if (!stage || stage.id !== turn.request_id || stage.url !== url || !unchanged(stage) ||
        (stage.review && (!stage.review.response.isConnected || queryText(stage.last)!==stage.review.query ||
          answerText(stage.review.response)!==stage.review.text || identity(stage.last)!==turn.predecessor.id)) ||
        (stage.original !== undefined && value(stage.input) !== stage.original) ||
        (stage.chip && !stage.input.contains(stage.chip)) ||
        stage.bookmark.node !== turn.bookmark.node || stage.bookmark.digest !== turn.bookmark.digest ||
        !filledCorrectly(stage.input, turn.text) || sendControl(stage.input).button !== stage.button)
      return { error: "点击许可到达时，原对话、消息位置或草稿已变化" };
    // No await between consuming this document's preparation, validating the live button and clicking.
    beforeClickManual = manualSends;
    clickGesture = latestGesture;
    previousNotices = new Map(notices().map(el => [el, normalize(el.innerText)]));
    clicking = true;
    lastFill = null;
    try { stage.button.click(); clicked = turn.request_id; }
    finally { clicking = false; }
    return { clicked: true };
  }
  const review = (reason, ambiguous = false) => ({ status: "review", reason, ambiguous });
  function afterBookmark(users, bookmark) {
    const byId = bookmark.lastId ? users.filter(node => identity(node) === bookmark.lastId) : [];
    const byNode = bookmark.document === pageInstance && bookmark.node && users.find(node => boundaries.get(node) === bookmark.node);
    if (byId.length > 1 || (byNode && bookmark.lastId && identity(byNode) !== bookmark.lastId))
      return review("发送前的网页消息标识发生变化或重复，请核对原对话", true);
    const prior = byNode || byId[0];
    if (!prior) return review("尚未找到发送前的最后一条提问，请核对原对话");
    const successors = users.slice(users.indexOf(prior) + 1);
    if (successors.length > 1) return review("原位置之后出现多条提问", true);
    return successors.length ? {user:successors[0]} : {status:"waiting"};
  }
  function pairedResponses(user, next, answers) {
    const after = (a,b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return answers.filter(answer => after(user,answer) && (!next || after(answer,next)));
  }
  // After confirmation the website's message ID identifies the question across reloads.
  // A later question bounds this answer even if the next prompt has identical text.
  async function readConfirmed(url, turn) {
    const known = turn.anchor;
    if (!known?.id || !turn.bookmark || known.index !== turn.bookmark.count)
      return review("没有已确认的网页消息标识");
    if (clicked === turn.request_id && manualSends !== beforeClickManual)
      return review("本轮期间检测到网页手动发送", true);
    const users = queries();
    const matches = users.filter(node => identity(node) === known.id);
    if (matches.length !== 1) return review(matches.length ? "本轮网页消息标识重复" : "原页尚未加载已确认的提问", matches.length > 1);
    const user = matches[0], next = users[users.indexOf(user) + 1];
    const answers = pairedResponses(user,next,[...document.querySelectorAll("model-response")]);
    if (answers.length > 1) return review("同一提问对应多个候选回答",true);
    const response = answers[0];
    const shown = queryText(user);
    if (!matchesPrompt(user,turn.text)) {
      const displayDigest = await digest(shown);
      const confirmedDisplay = (known.reviewedDisplayDigest || known.displayDigest) === displayDigest &&
        reviewMatches(user,turn.text);
      if (!confirmedDisplay) {
        // Older records with no verifiable prompt still need both saved fingerprints.
        const body = answerText(response);
        if (!body || !turn.previewDigest || displayDigest !== turn.displayDigest || await digest(body) !== turn.previewDigest)
          return review("已定位本轮消息，但提问正文或已保存的回答预览未能核对");
      }
    }
    if (here() !== url || !user.isConnected || queryText(user) !== shown || (response && !response.isConnected))
      return review("读取期间网页对话发生变化");
    return observeAnswer(url,turn,user,response,next);
  }
  async function inspect(url, turn) {
    if (url !== here() || !turn.bookmark) return review("原对话或发送前的位置不可用");
    const known = turn.anchor;
    const b = turn.bookmark;
    if (!b.count && !known && clicked === turn.request_id && latestGesture !== clickGesture)
      return review("确认首条提问前网页发生了手动操作，请核对原对话", true);
    const list = queries();
    if (clicked === turn.request_id && manualSends !== beforeClickManual) return review("本轮期间检测到网页手动发送", true);
    const proof = known?.userNode;
    const confirmedNode = proof?.document === pageInstance && proof.node && list.find(node => boundaries.get(node) === proof.node);
    let user;
    if (known?.first && !known.id) {
      const proof = firstQuestion(turn.text);
      if (!proof || proof.document !== known.first.document || proof.node !== known.first.node)
        return review("无法核对已认领的首条提问，请打开原对话。");
      user = list[0];
    } else if (known?.id) {
      const candidates = list.filter(n => identity(n) === known.id);
      if (candidates.length > 1) return review("同一网页消息标识出现多次", true);
      if (!candidates.length) return review("找不到已确认的提问，请核对原对话");
      user = candidates[0];
    } else if (confirmedNode) {
      // This exact question was already confirmed. Earlier history can hydrate, collapse or leave the DOM.
      user = confirmedNode;
    } else if (!known && b.count > 0 && clicked === turn.request_id && b.document === pageInstance) {
      // A witnessed click only needs its immediate predecessor. Older bubbles can re-render independently.
      const match = afterBookmark(list,b);
      if (!match.user) return match;
      user = match.user;
    } else if (known && b.lastId && list.some(node => identity(node) === b.lastId)) {
      // Older saved turns can lack both a user-message ID and a node proof. Use the saved predecessor
      // only after confirmation, on the original chat, with a unique boundary and exactly one successor.
      const positions = list.flatMap((node,i) => identity(node) === b.lastId ? [i] : []);
      if (positions.length !== 1 || positions[0] + 2 !== list.length)
        return review("已确认提问的原位置无法唯一对应一条消息，请核对原对话", positions.length > 1 || positions[0] + 2 < list.length);
      user = list[positions[0] + 1];
    } else {
      if (list.length < b.count || await prefix(list.slice(0, b.count)) !== b.digest)
        return review("找不到发送前的消息历史");
      const boundary = list[b.count - 1];
      const sameNode = b.document === pageInstance && (b.count === 0
        ? clicked === turn.request_id && b.node === pageInstance : boundaries.get(boundary) === b.node);
      if (!sameNode && (!b.lastId || identity(boundary) !== b.lastId)) return review("无法核对原消息边界");
      if (list.length > b.count + 1) return review("原位置之后出现多条提问", true);
      user = list[b.count];
      if (!user) return { status: "waiting" };
      // A lone matching string after a crash may have been submitted manually.
      if (!known && (clicked !== turn.request_id || b.document !== pageInstance))
        return review("找到了候选提问，但无法确定由本轮点击产生", true);
    }
    const current = queries();
    if (current.length !== list.length || current.at(-1) !== user || user !== list.at(-1))
      return review("本轮之后出现了其他提问，请核对原对话", true);
    const shown = queryText(user);
    if (!matchesPrompt(user, turn.text)) {
      if (!shown && !known) return {status:"waiting", reason:"网页已出现提问气泡，正在等待本轮正文"};
      // Gemini may render a collapsed preview before its complete text or line nodes appear.
      const preview = shown.replace(/(?:…|\.{3})$/, "").trimEnd();
      if (!known && preview && normalize(turn.text).startsWith(preview))
        return {status:"waiting", reason:"网页暂时只显示部分提问，正在等待完整正文"};
      return review("网页提问与本轮发送的正文不一致，请核对原对话", true);
    }
    const responses = pairedResponses(user,null,[...document.querySelectorAll("model-response")]);
    if (responses.length > 1) return review("同一提问对应多个候选回答", true);
    return observeAnswer(url,turn,user,responses[0]);
  }
  async function observeAnswer(url,turn,user,response,next) {
    const known = turn.anchor;
    const shown = queryText(user);
    const id = identity(user);
    const displayDigest = await digest(shown);
    // Hashing yields to the page. Recheck the live question and both boundaries
    // before accepting the answer or its completion controls.
    const users = queries();
    const index = users.indexOf(user);
    if (url !== here() || index < 0 || !user.isConnected || id !== identity(user) || shown !== queryText(user))
      return review("观察期间对话或提问发生变化，请核对原对话");
    if (id && users.some(node => node !== user && identity(node) === id))
      return review("同一网页消息标识出现多次，请核对原对话",true);
    if (clicked === turn.request_id && manualSends !== beforeClickManual)
      return review("本轮期间检测到网页手动发送",true);
    if (users[index + 1] !== next) return review("读取期间提问位置发生变化，请核对原对话");
    const answers = pairedResponses(user,next,[...document.querySelectorAll("model-response")]);
    if (answers.length > 1) return review("同一提问对应多个候选回答",true);
    if (answers[0] !== response || (response && !response.isConnected)) return review("网页正在重新加载本轮回答");
    const isLast = !next;
    const responseId = response?.getAttribute?.("data-message-id") || response?.getAttribute?.("data-response-id") || response?.id || "";
    if (known?.responseId && known.responseId !== responseId) return review("原回答的网页标识缺失或发生变化");
    const anchor = {id, responseId, index: turn.bookmark.count, userNode:nodeProof(user), displayDigest};
    const pair = user.closest(".conversation-container");
    const scope = pair && pair.querySelectorAll("user-query").length === 1 && (!response || pair.contains(response)) ? pair : response;
    const text = answerText(response);
    let title;
    try { watchTitle(url); title = pageTitle(); } catch { /* Titles can be read on the next probe. */ }
    const state = (status, reason) => ({ status, anchor, text, reason, title });
    const final = endEvidence => {
      const boundary = turn.bookmark;
      const predecessor = users[index - 1];
      const verified = boundary.count === 0 ? index === 0 : predecessor && (
        boundary.lastId ? identity(predecessor) === boundary.lastId && users.filter(n => identity(n) === boundary.lastId).length === 1 :
          boundary.document === pageInstance && boundaries.get(predecessor) === boundary.node);
      return {...state("final"), endEvidence, endObservation:{visibility:document.visibilityState,
        ...(verified && {successors:users.length - index})}};
    };
    if ((scope && find(scope, '[data-test-id="tool-confirmation"],[data-test-id="tool-confirmation-dialog"],[data-state="awaiting-confirmation"]').length) ||
        find(document, '[role="dialog"][data-test-id="tool-confirmation-dialog"]').length)
      return state("tool_confirmation", "请在原网页确认工具操作");
    if (stoppedRequest === turn.request_id || response?.matches('[data-generation-state="interrupted"],[data-generation-state="stopped"],[data-generation-state="error"]') ||
        (scope && find(scope, '[data-generation-state="interrupted"],[data-generation-state="stopped"],[data-test-id="response-interrupted"],[data-test-id="response-error"]').length))
      return state("interrupted", "网页报告生成已中断");
    if ((isLast && busy()) || response?.matches('[aria-busy="true"],[data-generation-state="streaming"]') ||
        response?.querySelector('[aria-busy="true"],.streaming-animation')) return { ...state("generating"), streamObserved: !!response };
    const isResponseUI = el => !el.closest('message-content, .markdown, user-query, thinking-overlay, model-thoughts, [hidden], [inert], [aria-hidden="true"]');
    if (text && (response.matches('[data-generation-state="complete"],[data-generation-state="completed"]') ||
        [...response.querySelectorAll('.presented-response-container .response-footer.complete')].some(footer =>
          isResponseUI(footer) && answerText(footer.closest(".presented-response-container")) === text)))
      return final("response-complete");
    const availableAction = btn => isResponseUI(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true";
    if (text && find(scope, 'button[data-test-id="copy-response-button"],message-actions button[data-test-id="copy-button"],message-actions copy-button button,.response-footer copy-button button,button[aria-label="Copy response"],button[aria-label="复制回答"],button[aria-label="复制回复"]').some(availableAction)) {
      if (turn.sawGenerating) return final("generation-ended");
      const feedback = find(scope, 'message-actions button[data-test-id="thumb-up-button"],message-actions thumb-up-button button,message-actions thumb-down-button button,message-actions thumbs-up-button button,.response-footer thumbs-up-button button');
      if (feedback.some(availableAction)) return final("response-actions");
    }
    // The answer action bar can be revealed on hover. Its semantic buttons also exist
    // in layouts that omit the custom copy-button and thumb-up-button wrappers.
    if (text && [...response.querySelectorAll("message-actions, .response-container-footer")].some(bar => {
      if (!isResponseUI(bar)) return false;
      const buttons = [...bar.querySelectorAll("button")].filter(availableAction);
      const has = (icon, label) => buttons.some(btn =>
        btn.querySelector(`[fonticon="${icon}"],[data-mat-icon-name="${icon}"]`) ||
        label.test((btn.getAttribute("aria-label") || btn.getAttribute("mattooltip") || "").trim()));
      return has("content_copy",/^(?:copy(?: response)?|复制(?:回答|回复)?|複製(?:回覆)?)$/i) &&
        (has("thumb_up",/^(?:good response|like|赞|点赞|回答得好|喜歡)$/i) ||
         has("thumb_down",/^(?:bad response|dislike|踩|点踩|不喜歡)$/i));
    })) return final("response-actions");
    const notice = isLast && newPageNotice(turn.request_id);
    if (notice) return state(notice.status, notice.reason);
    if (!response) return state("sent");
    return state("page_changed", "无法识别回答的生成状态，已保留收到的正文");
  }
  function pageTitle() {
    const selected = sidebarLinks().find(link => link.href.split(/[?#]/)[0].replace(/\/$/, "") === here() &&
      URL.canParse(link.href) && !new URL(link.href).searchParams.has("authuser"));
    const linkedTitle = selected && linkTitle(selected);
    if (linkedTitle) return linkedTitle;
    const title = (document.title || "").replace(/\s*[-–|]\s*(?:Google )?Gemini\s*$/i, "").trim();
    if (title && !/^(?:Google )?Gemini$/i.test(title)) return title.slice(0, 120);
    return "";
  }
  function sidebarLinks() {
    return [...document.querySelectorAll(':is(nav, [role="navigation"], aside, bard-sidenav, side-navigation-v2, mat-sidenav, [data-test-id="side-nav"]) a[href]')];
  }
  function linkTitle(link) {
    return normalize(link.querySelector?.(".conversation-title,[data-test-id='conversation-title']")?.textContent ||
      link.innerText || link.getAttribute("aria-label") || link.textContent).slice(0, 120);
  }
  let titleWatch;
  function watchTitle(url) {
    if (typeof MutationObserver === "undefined" || !/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)$/.test(url)) return;
    const nav = document.querySelector('bard-sidenav, side-navigation-v2, mat-sidenav, [data-test-id="side-nav"], nav, [role="navigation"], aside');
    if (titleWatch?.url === url && titleWatch.nav === nav) return;
    titleWatch?.observer.disconnect();
    clearTimeout(titleWatch?.timer);
    const watch = {url, nav, title:pageTitle()};
    const observer = new MutationObserver(() => {
      clearTimeout(watch.timer);
      watch.timer = setTimeout(() => {
        if (here() !== url || titleWatch !== watch) return;
        const title = pageTitle();
        if (title && title !== watch.title) {
          watch.title = title;
          chrome.runtime.sendMessage({op:"chat_title", url, title, pageVersion}).catch(() => {});
        }
      }, 250);
    });
    watch.observer = observer;
    titleWatch = watch;
    for (const el of [document.head, nav]) if (el) observer.observe(el, {subtree:true, childList:true, characterData:true});
  }
  function pageHistory(before, edge) {
    const allUsers = queries();
    if (Number.isSafeInteger(before)) {
      const boundary = allUsers[before];
      const sameNode = boundary && edge?.document === pageInstance && boundaries.get(boundary) === edge.node;
      const stableId = edge?.id && boundary && identity(boundary) === edge.id && allUsers.filter(user => identity(user) === edge.id).length === 1;
      if (!boundary || !edge || (!sameNode && !stableId) || queryText(boundary).slice(0,2500) !== edge.query)
        return {error:"网页历史位置已变化，请先刷新网页回复。"};
    }
    const end = Number.isSafeInteger(before) ? Math.min(before,allUsers.length) : allUsers.length;
    const start = Math.max(0,end - 8);
    const users = allUsers.slice(start,end);
    const answers = [...document.querySelectorAll("model-response")];
    const history = users.flatMap((user,i) => {
      const next = allUsers[start + i + 1];
      const pair = pairedResponses(user,next,answers);
      if (pair.length !== 1) return [];
      const body = answerText(pair[0]);
      if (!body) return [];
      const text = queryText(user);
      const preview = !next && (busy() || pair[0].matches('[aria-busy="true"],[data-generation-state="streaming"]'));
      return [{id:identity(user), index:start + i, preview,
        query:text.slice(0,2500), text:body.slice(0,12000), truncated:body.length > 12000}];
    });
    const boundary = users[0];
    if (start && boundary && !boundaries.has(boundary)) boundaries.set(boundary,crypto.randomUUID());
    const historyNotice = history.length ? undefined : !allUsers.length ? "原网页尚未显示可识别的提问。" :
      !answers.length ? "已找到网页提问，尚未识别到回复区域。" : "已找到提问和回复区域，但未读到能唯一配对的回复正文。";
    return {history,historyNotice,historyBefore:start,historyEdge:start && boundary ? {id:identity(boundary),query:queryText(boundary).slice(0,2500),
      document:pageInstance,node:boundaries.get(boundary)} : undefined};
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m?.op === "usage_step" || m?.op === "delete_chat") return;
    if (sender.id !== chrome.runtime.id || !m) return;
    if (m.op === "page_version") { reply({pageVersion}); return; }
    if (m.op === "can_discard") {
      const editor=composer();
      const idle = here()===m.url && document.visibilityState==="hidden" && !document.hasFocus() &&
        !manualSends && !clicking && !prepared && editor && !draftBlocker(editor) && !attachments() && !busy() &&
        !find(document,'[role="dialog"],[role="alertdialog"],[role="menu"],[data-test-id="tool-confirmation"],[data-state="awaiting-confirmation"],model-response[aria-busy="true"],[data-generation-state="streaming"]').length &&
        ![...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""]')]
          .some(el=>(el.value || el.textContent || "").trim() || el.querySelector("img,video,canvas,[contenteditable=false]")) &&
        Date.now()-lastInteraction>=m.idleMs;
      reply({pageVersion,idle:!!idle});
      return;
    }
    const respond = async value => {
      if (m.op === "inspect") { reply({...value,pageVersion}); return; }
      if (m.op === "ping") {
        // Reading a selected chat does not require an empty, writable composer.
        const transcript = m.history && !m.fresh && m.url === here() && !value.deletedUrl && value.attention !== "login"
          ? {historyUrl:m.url, ...pageHistory()} : {};
        value = {...value, ...transcript, pageVersion};
      }
      if (value.historyUrl && value.historyUrl === here() && m.follow?.anchor?.id) {
        const observed = await readConfirmed(m.url,m.follow);
        if (observed.status === "final" && value.historyUrl === here())
          value.finalTurn = {request_id:m.follow.request_id, ...observed};
      }
      reply(value);
    };
    if (m.url !== here()) { respond({ error: "绑定对话已变化" }); return; }
    const handle = async () => {
      const login = find(document, 'a[href^="https://accounts.google.com/"]').some(el =>
        /^(sign in|log in|登录|登入)$/i.test((el.getAttribute("aria-label") || el.innerText || "").trim()));
      if (login) return { error: "请在 Gemini 完成登录", attention: "login" };
      if (m.op === "read_history" && /^\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)\/?$/.test(location.pathname))
        return {historyUrl:m.url, ...pageHistory(m.before,m.edge), pageVersion};
      if (m.op === "check_first") return {proof:firstQuestion(m.text, m.closed === true), title:pageTitle(), pageVersion};
      if (m.op === "check_successor" && m.predecessorId) {
        const users = queries();
        const {user} = afterBookmark(users,{lastId:m.predecessorId});
        const id = user && identity(user);
        const unique = id && users.filter(node => identity(node) === id).length === 1;
        const proof = unique && reviewMatches(user,m.text) ? {id,...nodeProof(user),displayDigest:await digest(queryText(user))} : null;
        return {proof,title:pageTitle(),pageVersion};
      }
      if (m.op === "list_chats") {
        const chats = new Map();
        const account = path => path.match(/^\/u\/\d+(?=\/)/)?.[0] || "";
        const add = (href, title) => {
          const u = new URL(href, location.href);
          if (u.origin !== location.origin || u.username || u.password || account(u.pathname) !== account(location.pathname) ||
              u.searchParams.has("authuser") || !/^\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)\/?$/.test(u.pathname)) return;
          const url = u.origin + u.pathname.replace(/\/$/, "");
          if (!chats.get(url)) chats.set(url, normalize(title).slice(0,120));
        };
        for (const link of sidebarLinks()) {
          if (chats.size >= 199) break;
          if (!link.closest("user-query, model-response, message-content") && URL.canParse(link.href, location.href))
            add(link.href, linkTitle(link));
        }
        if (queries().length) add(here(), pageTitle());
        return {pageVersion, chats:Array.from(chats, ([url,title]) => ({url,title}))};
      }
      if (m.op === "ping") {
        if (!m.fresh && !queries().length && !document.querySelectorAll("model-response").length &&
            find(document, 'main [role="alert"], [data-test-id="conversation-error"]').some(el =>
              !el.closest('user-query, model-response, message-content, rich-textarea') &&
              /^(?:this (?:chat|conversation) (?:was|has been) deleted|(?:此|该|这段)(?:对话|聊天)已被删除)[.!。！]?$/i.test(normalize(el.innerText))))
          return {deletedUrl:m.url, attention:"page", error:"Gemini 网页显示此对话已删除。"};
        const editors = composers();
        if (!editors.length) return { error: "未识别到可编辑的 Gemini 聊天输入框，请打开原页确认输入框已出现" };
        const input = composer(editors);
        if (!input) {
          choosingOn = here();
          return {error: editors.some(el => ownsControls(el, editors))
            ? "请在原 Gemini 页单击要使用的聊天输入框，再回 Bridge 点「重新打开」"
            : "同一发送区有多个可编辑输入框，无法确认发送位置；请关闭其他输入面板后重试"};
        }
        choosingOn = null;
        const count = queries().length;
        if (m.fresh) {
          if (busy()) return { error: "所选网页正在生成回答，请等待本轮结束" };
          if (count || document.querySelectorAll("model-response").length)
            return { error: "新对话页已出现消息，无法作为空白对话发送；请从 Bridge 另选新对话" };
        } else if (!count) return { error: "尚未识别到所选旧对话的历史提问，请确认打开的是有消息的原对话" };
        if (attachments()) return {attention:"page", error:"Gemini 网页输入区已有附件，请先在原页处理并重试"};
        const blocker = existingMention(input) ? null : draftBlocker(input);
        if (blocker) return blocker;
        if (!m.fresh) watchTitle(m.url);
        return { ok: true, nonce: m.nonce, title: pageTitle() };
      }
      if (m.op === "model_menu") {
        try { return {options:await modelMenu(m.url,m.change),pageVersion}; }
        catch(e) { return {error:e.message,pageVersion}; }
      }
      if (m.op === "check_draft") return {...inspectDraft(m.url,m.turn),pageVersion};
      if (m.op === "prepare") return prepare(m.url, m.turn);
      if (m.op === "commit") return commit(m.url, m.turn);
      if (m.op === "inspect") return m.turn.anchor?.id ? readConfirmed(m.url,m.turn) : inspect(m.url,m.turn);
      return { error: "无效操作" };
    };
    // Exceptions after a possible click always leave delivery indeterminate.
    handle().then(respond).catch(err => reply({status:"unknown",
      error:"页面脚本未能完成本次读取或操作 (" + (err?.name || "Error") + ")", pageVersion}));
    return true;
  });
})();
