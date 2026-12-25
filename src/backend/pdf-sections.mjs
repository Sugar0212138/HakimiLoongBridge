export const normalize = s => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function sectionPages(index, title) {
  const term = normalize(title).replace(/^§\s*/, "");
  const outline = [];
  let roman = "";
  for (const [i, page] of index.pages.entries()) {
    for (const line of page.split("\n")) {
      const heading = line.trim();
      if (heading.length > 160 || !heading) continue;
      const major = /^([IVXLCDM]+)\.\s+(\S.*)/.exec(heading);
      const minor = /^([A-Z])\.\s+(\S.*)/.exec(heading);
      if (major) roman = major[1];
      if (major || (minor && roman)) {
        outline.push({ title: (major || minor)[2], key: major ? roman : roman + "-" + minor[1],
          level: major ? 0 : 1, page: i + 1 });
      }
    }
  }
  for (const headings of [index.sections, outline]) {
    const start = headings.findIndex(s => normalize(s.key || "") === term || normalize(s.title).includes(term));
    if (start < 0) continue;
    const section = headings[start];
    const next = headings.slice(start + 1).find(s => s.level <= section.level);
    // Adjacent sections often share a physical page in two-column papers.
    const end = Math.max(section.page, next?.page ?? index.pages.length);
    return Array.from({ length: end - section.page + 1 }, (_, i) => section.page + i);
  }
  const page = index.pages.findIndex(s => s.split("\n").some(line => normalize(line) === term));
  if (page < 0) throw new Error("Section not found. Specify a PDF page number.");
  return [page + 1];
}
