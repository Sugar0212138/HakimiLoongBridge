interface AgySelection {
  threadId?: string | null;
  creating?: boolean;
  resume?: {id: string; title: string; cwd?: string} | null;
}

export function readAgySelection(view: string): AgySelection {
  try {
    return JSON.parse(localStorage.getItem("bridge.agy.selection." + view) || "{}") || {};
  } catch { return {}; }
}

export function saveAgySelection(view: string, choice: AgySelection) {
  const key = "bridge.agy.selection." + view;
  try {
    const value = JSON.stringify(choice);
    if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
  } catch { /* In restricted previews the current window still remembers the selection. */ }
}
