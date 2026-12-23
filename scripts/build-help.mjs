// Build the small Markdown subset used in docs/user-manual.md. Only this
// renderer supplies markup. Documentation links are offline file references.
function inline(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const file = href.split("#")[0];
      if (file === "../README.md") return label;
      return /^[\w-]+\.md$/.test(file) ? label + "（docs/" + file + "）" : label;
    })
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

export function buildHelp(manual) {
  const topics = manual.split(/^#{2,3} +/m).slice(1);
  if (!topics.length) throw new Error("No help topics found in docs/user-manual.md");
  return topics.map(topic => {
    const [title, ...lines] = topic.trim().split(/\r?\n/);
    const html = ["<section><h3>" + inline(title) + "</h3>"];
    let list = "";
    for (const [index, raw] of lines.entries()) {
      const line = raw.trim();
      if (!line) continue;
      const item = line.match(/^(\d+\.|-)\s+(.+)$/);
      const next = item ? item[1] === "-" ? "ul" : "ol" : "";
      if (list !== next) {
        if (list) html.push("</" + list + ">");
        if (next === "ol") html.push('<ol start="' + parseInt(item[1], 10) + '">');
        if (next === "ul") html.push("<ul>");
        list = next;
      }
      if (item) html.push("<li>" + inline(item[2]) + "</li>");
      else if (line.startsWith("> ")) html.push("<blockquote>" + inline(line.slice(2)) + "</blockquote>");
      else if (line.startsWith("|")) {
        // Display two-column answers vertically, including in a narrow HUD.
        if (/^\|\s*-{3}/.test(lines[index + 1] || "") || /^\|\s*-{3}/.test(line)) continue;
        const [question, answer] = line.slice(1, -1).split("|").map(s => inline(s.trim()));
        html.push("<p><strong>" + question + "</strong><br>" + answer + "</p>");
      } else html.push("<p>" + inline(line) + "</p>");
    }
    if (list) html.push("</" + list + ">");
    return html.join("") + "</section>";
  }).join("");
}
