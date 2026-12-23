// Both manual and Bridge-initiated deletion require a specific sidebar URL.
(() => {
  if (window.top !== window || location.origin !== "https://gemini.google.com") return;
  const version = chrome.runtime.getManifest().version;
  if (window.__acBridgeGeminiDeletion === version) return;
  window.__acBridgeGeminiDeletion = version;
  const sidebar = 'nav, [role="navigation"], aside, bard-sidenav, side-navigation-v2, mat-sidenav, [data-test-id="side-nav"], [data-test-id="conversation-list"]';
  const containers = 'li, [role="listitem"], conversation-item, .conversation-item, .conversation-items-container, .conversation-item-container, .conversation-list-item, [data-test-id="conversation"], [data-test-id="conversation-container"]';
  const row = 'a[href], ' + containers;
  const controls = 'button, [role="button"], [role="menuitem"]';
  const dialogs = '[role="dialog"],[role="alertdialog"],mat-dialog-container';
  const menus = '[role="menu"],.mat-mdc-menu-panel';
  const notices = '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"], mat-snack-bar-container, .mat-mdc-snack-bar-label';
  const excluded = 'user-query, model-response, message-content, rich-textarea, [contenteditable="true"], [role="menu"], [role="dialog"], [role="alertdialog"]';
  const success = /^(?:(?:chat|conversation) (?:was |has been )?deleted(?: successfully)?|已(?:成功)?删除(?:该|此|这段)?(?:对话|聊天)(?:记录)?|(?:对话|聊天)(?:记录)?已(?:被|成功)?删除)[.!。！]?(?:\s+(?:undo|dismiss|close|撤销|关闭))?$/i;
  const text = el => (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
  const label = el => (el.getAttribute("aria-label") || text(el)).trim();
  const action = /^(?:delete(?: (?:this )?(?:chat|conversation))?|删除(?:(?:该|此|这段|这个|这条)?(?:对话|聊天)(?:记录)?)?)$/i;
  const isDelete = el => action.test(label(el).replace(/^(?:delete|delete_outline|delete_forever)\s+(?=delete|删除)/i,""));
  const isConfirmation = el => {
    const message=text(el);
    return !/delete (?:all|multiple)|删除(?:全部|所有|多条)/i.test(message) &&
      /(?:delete (?:this )?(?:chat|conversation)\b|删除(?:该|此|这段|这条|这个)?(?:对话|聊天))/i.test(message);
  };
  const moreAction = el => el.getAttribute("aria-haspopup") === "menu" ||
    /more|options|更多|对话选项|聊天选项/i.test(label(el)) ||
    el.getAttribute("data-test-id") === "conversation-actions-menu-button";
  const account = path => path.match(/^\/u\/(\d+)\//)?.[1];
  const sameAccount = (url, path) => url.origin === location.origin && !url.username && !url.password &&
    account(url.pathname) === account(path) && url.searchParams.getAll("authuser").every(v => v === account(path));

  function chat(link) {
    if (!URL.canParse(link.href, location.href)) return "";
    const url = new URL(link.href, location.href);
    if (!sameAccount(url,location.pathname) || !/^\/(?:u\/\d+\/)?(?:app\/[\w-]+|gem\/[\w-]+\/[\w-]+)\/?$/.test(url.pathname)) return "";
    return url.origin + url.pathname.replace(/\/$/, "");
  }
  function deletedNotices() {
    return Array.from(document.querySelectorAll(notices)).filter(el =>
      el.getClientRects().length && !el.closest(excluded) && success.test(text(el)));
  }
  let candidate, observer, timeout;
  function reset() {
    candidate = null;
    observer?.disconnect();
    clearTimeout(timeout);
  }
  function watchResult(dialog) {
    const {url, list} = candidate;
    observer?.disconnect();
    const existing = new Set(deletedNotices());
    const links = () => Array.from(list.querySelectorAll('a[href]'));
    // Some layouts confirm deletion in a dialog and update the same list without a toast.
    const confirmed = candidate.menuDelete && dialog && isConfirmation(dialog);
    const peers = confirmed && links().some(el => chat(el) === url)
      ? links().filter(el => chat(el) && chat(el) !== url) : [];
    observer = new MutationObserver(() => {
      const remaining = list.isConnected ? links() : [];
      if (remaining.some(link => chat(link) === url)) return;
      const confirmedRemoval = dialog && !dialog.isConnected && peers.some(el => remaining.includes(el));
      if (!confirmedRemoval && !deletedNotices().some(el => !existing.has(el))) return;
      reset();
      chrome.runtime.sendMessage({op:"chat_deleted", url, pageVersion:chrome.runtime.getManifest().version}).catch(() => {});
    });
    observer.observe(document.body, {subtree:true, childList:true, characterData:true});
    clearTimeout(timeout);
    timeout = setTimeout(reset, 30000);
  }
  document.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const control = event.target.closest?.(controls);
    if (candidate && control?.closest('[role="menu"], [role="dialog"], [role="alertdialog"], mat-dialog-container') &&
        isDelete(control)) {
      const dialog = control.closest('[role="dialog"], [role="alertdialog"], mat-dialog-container');
      if (!dialog) candidate.menuDelete = true;
      watchResult(dialog);
      return;
    }
    reset();
    const list = control?.closest(sidebar);
    if (!list || control.closest(excluded) || !moreAction(control)) return;
    const item = control.closest(row);
    if (!item || !list.contains(item)) return;
    const links = item.matches("a[href]") ? [item] : Array.from(item.querySelectorAll("a[href]"));
    const urls = [...new Set(links.map(chat).filter(Boolean))];
    if (urls.length === 1) {
      candidate = {url:urls[0], list};
      timeout = setTimeout(reset, 30000);
    }
  }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape") reset(); }, true);

  let removing = false;
  const rendered = (root, selector) => [...root.querySelectorAll(selector)].filter(el => el.getClientRects().length);
  const shown = (root, selector) => rendered(root,selector).filter(el => !el.closest('[hidden],[inert],[aria-hidden="true"]'));
  const only = nodes => nodes.length === 1 ? nodes[0] : null;
  const enabled = el => !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const deleteButton = root => only(shown(root,controls).filter(el => enabled(el) && isDelete(el)));
  const linksIn = item => [...item.querySelectorAll("a[href]")];
  const ownsLink = (item,link) => linksIn(item).every(a => a === link);
  const panels = selector => shown(document,selector).filter(el =>
    !el.closest("user-query,model-response,message-content") && !el.querySelector?.(selector));
  function expandControl() {
    const buttons = shown(document,'button[aria-label],button[data-test-id="side-nav-menu-button"],[role="button"][aria-expanded="false"]');
    return only(buttons.filter(el => {
      if (!enabled(el) || el.closest(excluded) || el.getAttribute("aria-expanded") === "true") return false;
      if (/^(?:(?:open|expand|show) (?:the )?(?:main menu|menu|side ?bar|navigation)|(?:展开|打开|显示)(?:主菜单|菜单|侧边栏|侧栏|导航))$/i.test(label(el))) return true;
      return el.getAttribute("aria-expanded") === "false" &&
        (el.getAttribute("data-test-id") === "side-nav-menu-button" || /^(?:main menu|主菜单)$/i.test(label(el)));
    }));
  }
  function rowAction(link) {
    // The menu trigger can be a sibling of the anchor, even when the anchor
    // itself has the conversation-item class. Never climb to the whole list.
    const list = link.closest(sidebar);
    for (let item=link.closest(containers) || link; item && item!==list; item=item.parentElement?.closest(containers)) {
      if ((list && !list.contains(item)) || !ownsLink(item,link)) return;
      const buttons=[...item.querySelectorAll(controls)].filter(el=>el!==link && enabled(el) && moreAction(el));
      if (buttons.length) return buttons.length===1 ? {item,more:buttons[0]} : undefined;
    }
  }
  // Watch only while a confirmed command is in progress. Background Chrome
  // tabs can throttle short polling timers enough to miss a transient toast.
  function until(check, ms) {
    const value = check();
    if (value || ms<=0) return value;
    return new Promise((resolve,reject) => {
      const finish = (value,error) => {
        observer.disconnect();
        clearTimeout(timer);
        if (error) reject(error); else resolve(value);
      };
      const inspect = final => {
        try { const value=check(); if (value || final) finish(value); } catch (e) { finish(null,e); }
      };
      const observer = new MutationObserver(() => inspect(false));
      const timer=setTimeout(()=>inspect(true),ms);
      observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,
        attributeFilter:["aria-hidden","aria-expanded","aria-disabled","disabled","href","hidden","inert","class","style"]});
    });
  }
  async function removeOriginal({url,expires}) {
    let intervened = false;
    const cancel = e => { if (e.isTrusted) intervened = true; };
    const events = ["pointerdown","keydown","beforeinput"];
    for (const name of events) document.addEventListener(name,cancel,true);
    const idle = () => !intervened && Date.now()<expires && chat(location)===url &&
      !rendered(document,'button.stop, button.stop-button, [data-test-id="stop-button"], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i], button[aria-label*="停止生成"], button[aria-label*="停止回答"], [data-state="awaiting-confirmation"], [data-generation-state="streaming"], model-response[aria-busy="true"], input-area-v2 .attachment-container, input-area-v2 .file-preview, uploader-file-preview').length &&
      !rendered(document,'rich-textarea [contenteditable], input-area-v2 [contenteditable], input-area-v2 textarea, .ql-editor')
        .some(el=>(el.value||el.textContent||"").trim() || el.querySelector('img,[contenteditable="false"]')) &&
      ![...document.querySelectorAll('input[type="file"]')].some(el=>el.files?.length);
    const visibleLinks = () => [...new Set(shown(document,sidebar).filter(list=>!list.closest(excluded))
      .flatMap(list=>linksIn(list)))].filter(a=>chat(a)===url && a.getClientRects().length && !a.closest(excluded+', [hidden],[inert],[aria-hidden="true"]'));
    const wait = (check,ms=1800) => until(check,Math.min(ms,expires-Date.now()));
    const changed = {error:"原对话或网页状态已变化，未确认删除。请检查是否有草稿、附件或生成中的回复。"};
    try {
      const ready = () => idle() && !shown(document,menus+","+dialogs).length;
      if (!ready()) return changed;
      await wait(()=>visibleLinks().length || expandControl(),2200);
      if (!ready()) return changed;
      const toggle=!visibleLinks().length && expandControl();
      if (toggle) {
        toggle.click();
        await wait(()=>visibleLinks().length,2200);
      }
      const matches=visibleLinks();
      const link=only(matches);
      if (!link) return {error:matches.length ? "网页侧栏有多条相同地址，未执行删除。" :
        "网页侧栏尚未加载这段对话的链接，未执行删除。请在 Gemini 侧栏找到原对话后重试。"};
      link.scrollIntoView?.({block:"nearest"});
      if (!rowAction(link) && ready()) {
        // Some sidebars mount the actions only on entering a conversation.
        link.dispatchEvent(new MouseEvent("mouseover",{bubbles:true}));
      }
      const trigger=await wait(()=>rowAction(link),1000);
      if (!trigger) return {error:"已找到原对话，但没有唯一的更多菜单，未执行删除。"};
      const {item,more}=trigger;
      const list=link.closest(sidebar);
      const exact=()=>idle() && link.isConnected!==false && chat(link)===url && item.contains(link) &&
        ownsLink(item,link) && (!list || (list.contains(item) && only(linksIn(list).filter(a=>chat(a)===url))===link));
      if (!ready() || !exact() || only(visibleLinks())!==link || !item.contains(more)) return changed;
      more.click();
      const menu=await wait(()=>{
        const panel=only(panels(menus));
        return panel && deleteButton(panel) && panel;
      });
      const menuId=more.getAttribute("aria-controls");
      const del=menu && deleteButton(menu);
      if (!del || !exact() || !item.contains(more) || (menuId && menu.id!==menuId) || shown(document,dialogs).length)
        return {error:"没有找到原对话的唯一删除菜单，已停止。"};
      del.click();
      const dialog=await wait(()=>{
        const panel=only(panels(dialogs));
        return panel && isConfirmation(panel) && deleteButton(panel) && panel;
      });
      const confirm=dialog && deleteButton(dialog);
      // A modal makes the rest of the app inert/aria-hidden. Recheck the
      // pinned DOM nodes and href, without requiring an interactive sidebar.
      if (!confirm || !exact() || !isConfirmation(dialog))
        return {error:"无法确认原对话的删除提示，请在原网页核对。"};
      const prior=new Set(deletedNotices());
      const peers=new Map((list ? linksIn(list) : []).map(a=>[a,chat(a)]).filter(([,u])=>u && u!==url));
      confirm.click();
      let notified=false;
      const ok=await wait(()=>{
        const live=new URL(location.href), path=new URL(url).pathname;
        if (intervened || !sameAccount(live,path)) return false;
        const landing=live.pathname.replace(/\/$/,"")===path.slice(0,path.lastIndexOf("/"));
        if (!landing && chat(location)!==url) return false;
        notified ||= deletedNotices().some(el=>!prior.has(el));
        if (dialog.isConnected || visibleLinks().length) return false;
        const remaining=list?.isConnected ? linksIn(list) : [];
        if (remaining.some(a=>chat(a)===url)) return false;
        return notified || (landing && remaining.some(a=>peers.has(a) && peers.get(a)===chat(a)));
      },3200);
      return ok ? {deleted:true,url} : {error:"已点击网页确认，但无法核实删除结果。Bridge 记录已保留，请先核对原页，勿重复删除。"};
    } finally {
      for (const name of events) document.removeEventListener(name,cancel,true);
    }
  }
  chrome.runtime.onMessage?.addListener((m,sender,reply)=>{
    if (m?.op!=="delete_chat" || sender.id!==chrome.runtime.id || m.version!==chrome.runtime.getManifest().version) return;
    if (removing || !m.url || chat(location)!==m.url || !Number.isSafeInteger(m.expires) || m.expires<=Date.now() || m.expires>Date.now()+10000) {
      reply({error:"原对话或删除请求已变化"}); return;
    }
    removing=true;
    removeOriginal(m).finally(()=>{removing=false;}).then(reply,()=>reply({error:"无法核对原对话的删除状态"}));
    return true;
  });
})();
