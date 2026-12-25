import fs from "node:fs/promises";
import path from "node:path";
import { readJSON } from "../backend/storage.mjs";

export async function openGeminiDB(dir) {
  const { DatabaseSync } = await import("node:sqlite").catch(() => {
    throw Error("Gemini 网页恢复需要支持 node:sqlite 的 Node 运行时");
  });
  await fs.mkdir(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "gemini-web.sqlite"));
  try {
    // Keep the lock for the lifetime of this worker. A second writer must fail closed.
    db.exec("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE");
    db.exec("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS turns (seq INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, record TEXT NOT NULL)");
    const getConfig = db.prepare("SELECT value FROM config WHERE key=?");
    const putConfig = db.prepare("INSERT OR REPLACE INTO config(key,value) VALUES(?,?)");
    const put = db.prepare("INSERT INTO turns(request_id,record) VALUES(?,?) ON CONFLICT(request_id) DO UPDATE SET record=excluded.record");
    const get = db.prepare("SELECT record FROM turns WHERE request_id=?");
    const recent = db.prepare("SELECT record FROM turns ORDER BY seq DESC LIMIT 8");
    const tracked = db.prepare("SELECT record FROM turns WHERE seq IN (SELECT seq FROM turns ORDER BY seq DESC LIMIT 8) " +
      "OR coalesce(json_extract(record,'$.status'),'') NOT IN ('closed','completed','rejected','interrupted') ORDER BY seq");
    if (!getConfig.get("v1-imported")) {
      const old = await readJSON(path.join(dir, "gemini-web-turns.json"), []);
      for (const row of old) {
        const done = ["completed", "rejected", "closed"].includes(row.status);
        const record = done ? row : { ...row, status: "review", manualOnly: true, detail: "旧版记录缺少点击凭据，请在原对话核对" };
        put.run(row.request_id, JSON.stringify(record));
      }
      putConfig.run("v1-imported", "true");
    }
    db.exec("CREATE TABLE IF NOT EXISTS conversations (profile TEXT, url TEXT, title TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY(profile,url))");
    db.exec("CREATE TABLE IF NOT EXISTS chat_folders (profile TEXT, url TEXT, folder TEXT NOT NULL, PRIMARY KEY(profile,url))");
    const assignFolder = db.prepare("INSERT OR REPLACE INTO chat_folders(profile,url,folder) VALUES(?,?,?)");
    const promoteFolder = db.prepare("UPDATE chat_folders SET url=? WHERE profile=? AND url=?");
    const dropFolder = db.prepare("DELETE FROM chat_folders WHERE profile=? AND url=?");
    db.exec("CREATE TABLE IF NOT EXISTS hidden_conversations (profile TEXT, url TEXT, PRIMARY KEY(profile,url))");
    const hide = db.prepare("INSERT OR IGNORE INTO hidden_conversations VALUES(?,?)");
    const unhide = db.prepare("DELETE FROM hidden_conversations WHERE profile=? AND url=?");
    const hidden = db.prepare("SELECT 1 FROM hidden_conversations WHERE profile=? AND url=?");
    const touch = db.prepare("INSERT INTO conversations VALUES(?,?,?,?) ON CONFLICT(profile,url) DO UPDATE SET " +
      "title=coalesce(nullif(excluded.title,''),conversations.title), used=max(conversations.used,excluded.used)");
    const binding = () => JSON.parse(getConfig.get("binding")?.value ?? "null");
    const bind = value => putConfig.run("binding", JSON.stringify(value));
    const list = db.prepare("SELECT c.url,c.title,c.used AS lastUsedAt,f.folder, (SELECT json_extract(t.record,'$.project') FROM turns t " +
      "WHERE json_extract(t.record,'$.profile')=c.profile AND json_extract(t.record,'$.conversation')=c.url " +
      "AND nullif(json_extract(t.record,'$.project'),'') IS NOT NULL ORDER BY t.seq DESC LIMIT 1) AS project " +
      "FROM conversations c LEFT JOIN chat_folders f USING(profile,url) WHERE c.profile=? AND NOT EXISTS " +
      "(SELECT 1 FROM hidden_conversations h WHERE h.profile=c.profile AND h.url=c.url) ORDER BY c.used DESC,c.url");
    db.exec("CREATE TABLE IF NOT EXISTS drafts (profile TEXT, url TEXT, landing TEXT NOT NULL, PRIMARY KEY(profile,url))");
    const draft = db.prepare("SELECT landing FROM drafts WHERE profile=? AND url=?");
    const drafts = db.prepare("SELECT d.url,f.folder,t.request_id AS requestId, substr(coalesce(json_extract(t.record,'$.draft'),json_extract(t.record,'$.prompt')),1,48) AS title " +
      "FROM drafts d LEFT JOIN chat_folders f USING(profile,url) LEFT JOIN turns t ON t.seq=(SELECT s.seq FROM turns s " +
      "WHERE json_extract(s.record,'$.profile')=d.profile AND json_extract(s.record,'$.conversation')=d.url ORDER BY s.seq DESC LIMIT 1) " +
      "WHERE d.profile=? ORDER BY d.rowid DESC");
    const keepDraft = db.prepare("INSERT OR IGNORE INTO drafts VALUES(?,?,?)");
    const dropDraft = db.prepare("DELETE FROM drafts WHERE profile=? AND url=?");
    const known = db.prepare("SELECT title FROM conversations WHERE profile=? AND url=?");
    const rename = db.prepare("UPDATE conversations SET title=? WHERE profile=? AND url=?");
    db.exec("CREATE INDEX IF NOT EXISTS turns_by_chat ON turns(json_extract(record,'$.profile'),json_extract(record,'$.conversation'),seq)");
    db.exec("CREATE INDEX IF NOT EXISTS turns_with_project_by_chat ON turns(json_extract(record,'$.profile'),json_extract(record,'$.conversation'),seq) " +
      "WHERE nullif(json_extract(record,'$.project'),'') IS NOT NULL");
    const scoped = db.prepare("SELECT record FROM turns WHERE json_extract(record,'$.profile')=? AND json_extract(record,'$.conversation')=? ORDER BY seq DESC LIMIT 8");
    const previous = db.prepare("SELECT request_id,json_extract(record,'$.confirmedAt') AS confirmedAt," +
      "json_extract(record,'$.status') AS status FROM turns WHERE json_extract(record,'$.profile')=? " +
      "AND json_extract(record,'$.conversation')=? AND request_id<>? ORDER BY seq DESC LIMIT 1");
    // A retry in another chat can share a receipt without creating another job.
    const dispatches = db.prepare("WITH refs AS (SELECT request_id, json_extract(record,'$.project') AS project, " +
      "json_extract(record,'$.dispatchKey') AS dispatchKey, json_extract(record,'$.profile') AS profile, " +
      "json_extract(record,'$.conversation') AS url FROM turns WHERE json_extract(record,'$.dispatchKey') IS NOT NULL) " +
      "SELECT a.request_id,a.project,a.dispatchKey,EXISTS(SELECT 1 FROM refs b WHERE b.project=a.project AND b.dispatchKey=a.dispatchKey " +
      "AND (b.profile IS NOT a.profile OR b.url IS NOT a.url)) AS shared FROM refs a WHERE a.profile=? AND a.url=?");
    const clicked = db.prepare("SELECT 1 FROM turns WHERE json_extract(record,'$.profile')=? AND json_extract(record,'$.conversation')=? AND json_extract(record,'$.clickIntentAt') IS NOT NULL LIMIT 1");
    const usedDraft = db.prepare("SELECT 1 FROM chat_folders WHERE profile=? AND url=? UNION ALL " +
      "SELECT 1 FROM turns WHERE json_extract(record,'$.profile')=? AND json_extract(record,'$.conversation')=? LIMIT 1");
    if (!getConfig.get("catalog-imported")) {
      for (const {record} of db.prepare("SELECT record FROM turns ORDER BY seq").iterate()) {
        const t = JSON.parse(record);
        if (t.profile && t.conversation?.startsWith("https://gemini.google.com/")) {
          touch.run(t.profile, t.conversation, (t.draft || t.prompt || "").slice(0, 80), t.createdAt || 0);
        }
      }
      const b = binding();
      if (b?.url?.startsWith("https://gemini.google.com/")) touch.run(b.profile, b.url, "", 0);
      putConfig.run("catalog-imported", "true");
    }
    db.exec("COMMIT");
    return {
      getBinding: binding, bind,
      detachedScope: () => JSON.parse(getConfig.get("detached-scope")?.value ?? "null"),
      quota: key => JSON.parse(getConfig.get("quota:" + key)?.value ?? "null"),
      saveQuota: (key, value) => putConfig.run("quota:" + key, JSON.stringify(value)),
      history: b => JSON.parse(getConfig.get("history:" + JSON.stringify([b.profile,b.url]))?.value ?? "null"),
      saveHistory: (b, rows) => putConfig.run("history:" + JSON.stringify([b.profile,b.url]), JSON.stringify(rows)),
      list: profile => list.all(profile),
      drafts: profile => drafts.all(profile),
      landing: (profile, url) => draft.get(profile, url)?.landing,
      keepDraft: (profile, url, landing) => keepDraft.run(profile, url, landing),
      assignFolder: (profile, url, folder) => assignFolder.run(profile, url, folder),
      known: (profile, url) => !!known.get(profile, url),
      syncCatalog(profile, chats) {
        // Refreshing the sidebar must never import, unhide or reorder chats.
        // One transaction for changed titles avoids a FULL sync per row.
        const remote=[], changed=[];
        for (const chat of chats) {
          const existing=known.get(profile,chat.url);
          if (!existing) remote.push(chat);
          else if (chat.title && existing.title!==chat.title && !hidden.get(profile,chat.url)) changed.push(chat);
        }
        if (changed.length) {
          db.exec("BEGIN IMMEDIATE");
          try {
            for (const {url,title} of changed) rename.run(title,profile,url);
            db.exec("COMMIT");
          } catch (e) { db.exec("ROLLBACK"); throw e; }
        }
        return remote;
      },
      hasClickIntent: (profile, url) => !!clicked.get(profile, url),
      hasDraftActivity: (profile, url) => !!usedDraft.get(profile, url, profile, url),
      touch: (profile, url, title = "", used = Date.now()) => touch.run(profile, url, title, used),
      scoped: b => scoped.all(b.profile, b.url).reverse().map(r => JSON.parse(r.record)),
      previousReceipt: (b,except) => previous.get(b.profile,b.url,except || ""),
      dispatches: b => dispatches.all(b.profile,b.url),
      promote(turn, selected, title) {
        db.exec("BEGIN IMMEDIATE");
        try {
          touch.run(turn.profile, turn.conversation, title, Date.now());
          put.run(turn.request_id, JSON.stringify(turn));
          promoteFolder.run(turn.conversation, turn.profile, turn.newKey);
          dropDraft.run(turn.profile, turn.newKey);
          if (selected) bind(selected);
          db.exec("COMMIT");
        } catch (e) { db.exec("ROLLBACK"); throw e; }
      },
      get: id => JSON.parse(get.get(id)?.record ?? "null"),
      recent: () => recent.all().reverse().map(r => JSON.parse(r.record)),
      tracked: () => tracked.all().map(r => JSON.parse(r.record)),
      save: turn => put.run(turn.request_id, JSON.stringify(turn)),
      close: () => db.close(),
      hidden: (profile, url) => !!hidden.get(profile, url),
      unhide: (profile, url) => unhide.run(profile, url),
      forget(profile, url, closedTurn) {
        db.exec("BEGIN IMMEDIATE");
        try {
          // Keep canonical identities and request receipts for duplicate detection.
          if (known.get(profile, url)) hide.run(profile, url);
          dropDraft.run(profile, url);
          dropFolder.run(profile, url);
          db.prepare("DELETE FROM config WHERE key=?").run("history:" + JSON.stringify([profile,url]));
          if (closedTurn) put.run(closedTurn.request_id, JSON.stringify(closedTurn));
          const selected = binding();
          if (selected?.profile === profile && selected.url === url) {
            const account = (selected.landing || url).match(/^https:\/\/gemini\.google\.com(\/u\/\d+)\//)?.[1] || "";
            putConfig.run("detached-scope", JSON.stringify({profile, landing:"https://gemini.google.com" + account + "/app"}));
            bind(null);
          }
          db.exec("COMMIT");
        } catch (e) { db.exec("ROLLBACK"); throw e; }
      },
    };
  } catch (e) { db.close(); throw e; }
}
