// Runs only in the top Gemini document. The worker addresses only its own temporary tab.
(() => {
  if (window.top !== window || location.origin !== "https://gemini.google.com") return;
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const nodes = (root, selector) => [...root.querySelectorAll(selector)].filter(el =>
    visible(el) && !el.closest("user-query, model-response, message-content, [contenteditable=true]"));
  const usage = /^(?:usage limits?|usage|用量限制|使用限[制额額]|使用量限制|用量上限)$/i;
  const settings = /^(?:settings(?: (?:and|&) help)?|设置(?:和帮助)?|設定(?:和說明|與說明)?)$/i;
  const name = el => (el.getAttribute("aria-label") || el.innerText || el.title || "").trim();
  function readPanel() {
    const panels = nodes(document, '[role="dialog"],[role="region"],main,mat-dialog-container,[data-test-id*="usage-limit"]');
    const matches = panels.filter(p => {
      if (p.querySelector("user-query,model-response,rich-textarea,[contenteditable=true]")) return false;
      return usage.test(nameFromLabel(p)) || nodes(p, 'h1,h2,h3,[role="heading"],[mat-dialog-title]').some(h => usage.test(name(h)));
    });
    const inner = matches.filter(p => !matches.some(other => other !== p && p.contains(other)));
    if (inner.length !== 1) return;
    const panel = inner[0];
    const lines = (panel.innerText || "").split(/\n/).map(s => s.trim()).filter(Boolean);
    let hasNumericMeter = false;
    for (const meter of nodes(panel, '[role="progressbar"],meter,progress')) {
      const label = nameFromLabel(meter);
      const value = meter.getAttribute("aria-valuetext") || meter.getAttribute("aria-valuenow") || meter.getAttribute("value");
      if (label && value && /\d/.test(value)) {
        hasNumericMeter = true;
        lines.push(label + " " + value);
      }
    }
    const text = [...new Set(lines)].join("\n").trim();
    // Keep labels, units, reset times and whether the site says "used" or "remaining".
    const numericUsage = /\d[\d.,]*\s*(?:[%％]|\/\s*\d|credits?\b|requests?\b|prompts?\b|次|点|點)|(?:used|remaining|left|已用|剩余|剩餘)\s*[:：]?\s*\d/i;
    if (text && text.length <= 4000 && (numericUsage.test(text) || hasNumericMeter))
      return {status: "ok", text};
  }
  function nameFromLabel(el) {
    return (el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") || "").split(/\s+/)
      .map(id => id && document.getElementById(id)?.innerText).filter(Boolean).join(" ")).trim();
  }
  function control(pattern) {
    const controls = nodes(document, 'button,a,[role="button"],[role="menuitem"]');
    const found = controls.filter(el => !el.disabled && pattern.test(name(el)));
    return found.length === 1 ? found[0] : null;
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id || m?.op !== "usage_step") return;
    const data = readPanel();
    if (data) { reply(data); return; }
    if (nodes(document, 'a[href^="https://accounts.google.com/"]').some(el => /^(sign in|log in|登录|登入)$/i.test(name(el)))) {
      reply({status: "login"}); return;
    }
    const item = !m.openedUsage && control(usage);
    if (item) { item.click(); reply({status: "openedUsage"}); return; }
    const menu = !m.openedSettings && !m.openedUsage && control(settings);
    if (menu) { menu.click(); reply({status: "openedSettings"}); return; }
    reply({status: "waiting"});
  });
})();
