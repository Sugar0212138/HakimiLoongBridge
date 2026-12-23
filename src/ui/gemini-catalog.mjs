// A provisional URL alone only records that the user opened a blank page.
export function savedGeminiDrafts(state, readDraft) {
  const profile = state.catalogProfile || state.binding?.profile;
  return (state.drafts || []).flatMap(draft => {
    const local = readDraft(profile, draft.url);
    const title = (local.text?.trim() || draft.title || "").trim().replace(/\s+/g, " ").slice(0, 48);
    if (title || local.request || draft.requestId) return [{url:draft.url, title:title || "已记录的轮次"}];
    return draft.folder ? [{url:draft.url, title:(draft.folder.split(/[\\/]/).filter(Boolean).at(-1) || draft.folder) + " · 新对话"}] : [];
  });
}

export function geminiChatFolder(chat, projectFolders = {}) {
  return chat?.folder || (chat?.project && Object.hasOwn(projectFolders, chat.project) && projectFolders[chat.project]) || "";
}

export function geminiSidebarChats(state, readDraft) {
  const profile = state.catalogProfile || state.binding?.profile;
  const records = new Map((state.drafts || []).map(d => [d.url, d]));
  const latest = new Map((state.turns || []).filter(t => t.profile === profile).map(t => [t.conversation,t]));
  const drafts = savedGeminiDrafts(state, readDraft).map(d => {
    const turn = latest.get(d.url);
    return {...d, folder:records.get(d.url)?.folder, requestId:records.get(d.url)?.requestId, project:turn?.project, lastUsedAt:turn?.createdAt,
      draftStatus:turn?.status || "draft"};
  });
  return [...drafts, ...(state.conversations || [])];
}

export function filterGeminiChats(chats, query, folders = {}) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return chats;
  return chats.filter(c => {
    const date = c.lastUsedAt ? new Date(c.lastUsedAt) : null;
    const searchable = [c.title, c.url, c.requestId, geminiChatFolder(c, folders), c.project, date?.toLocaleDateString(),
      date && [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-")].join(" ").toLowerCase();
    return words.every(w => searchable.includes(w));
  });
}

export function geminiFolderGroups(conversations, projectFolders = {}) {
  const groups = new Map();
  for (const chat of conversations) {
    const folder = geminiChatFolder(chat, projectFolders);
    const normalized = folder.replaceAll("\\", "/").replace(/\/+$/, "") || (folder ? "/" : "");
    const key = /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
    if (!groups.has(key)) groups.set(key, {
      key, name: folder ? folder.split(/[\\/]/).filter(Boolean).at(-1) || folder : "未关联目录",
      path: folder || "", chats: [],
    });
    groups.get(key).chats.push(chat);
  }
  return [...groups.values()];
}
