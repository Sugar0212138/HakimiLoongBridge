import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {digest,relativePath,denied} from "./harness-profile.mjs";
import {inspectPath,readText} from "./project-reader.mjs";
import {redactText} from "./redactor.mjs";
import {normalizeComparePath,isPathInside} from "./project-registry.mjs";
import {roleInput} from "./team-worktree.mjs";

export function clean(ctx,text,maxChars=3000) {
  return redactText(text,{projectRoot:ctx.root,extraSecrets:ctx.service.getSecrets?.() || [],maxChars});
}

// A redacted or re-encoded snapshot is useful for reading, never for
// replacing the source file. Require a byte-exact round trip for this flow.
export async function original(ctx,p) {
  const info=await inspectPath(ctx,p);
  if(info.bytes>192000) throw Error("请缩小单个文件范围");
  let raw;
  const text=await readText(ctx,info,{onBytes:bytes=>{raw=digest(bytes);}});
  if(text.length>64000 || digest(text)!==raw)
    throw Error("仅接收未脱敏且可原样写回的 UTF-8 文本，每个文件最多 64000 字符");
  return {...info,text};
}

export async function baseline(ctx,run) {
  const files=[];
  for(const p of Object.keys(run.versions)) {
    const info=await original(ctx,p);
    if(info.version!==run.versions[p] || digest(info.text)!==run.hashes[p]) throw Error("原文件已变化，请重新核对并创建新任务");
    files.push({path:p,text:info.text});
  }
  return files;
}

// Give each CLI a disposable workspace. It never receives the path of the
// real checkout, the task ledger or another worker's persistent candidate.
export async function inCopy(ctx,files,fn) {
  const root=await fs.realpath(os.tmpdir());
  if(isPathInside(ctx.root,root) || isPathInside(ctx.service.dir,root)) throw Error("临时目录必须独立于项目和数据目录");
  const dir=await fs.mkdtemp(path.join(root,"bridge-codex-"));
  let keep=false;
  try {
    for(const f of files) {
      const file=path.join(dir,relativePath(f.path));
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,f.text,{flag:"wx",mode:0o600});
    }
    const result=await fn(dir);
    keep=!!result?.unconfirmed;
    return result;
  } catch(e) {
    keep=e.cancelConfirmed===false;
    throw e;
  } finally {
    if(!keep) await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

export async function collectEdits(ctx,dir,files,allowed) {
  const expected=new Map(files.map(f=>[f.path,f.text]));
  const edits=[];
  async function walk(here,prefix) {
    if(normalizeComparePath(await fs.realpath(here))!==normalizeComparePath(here)) throw denied();
    for(const entry of await fs.readdir(here,{withFileTypes:true})) {
      const p=prefix+entry.name,file=path.join(here,entry.name);
      if(entry.isDirectory() && files.some(f=>f.path.startsWith(p+"/"))) {
        await walk(file,p+"/");
        continue;
      }
      if(!entry.isFile() || !expected.has(p)) throw Error("候选包含范围外的文件或链接");
      const stat=await fs.lstat(file);
      if(!stat.isFile() || stat.nlink!==1 || stat.size>192000 ||
        normalizeComparePath(await fs.realpath(file))!==normalizeComparePath(file)) throw denied();
      const bytes=await fs.readFile(file);
      const text=bytes.toString("utf8");
      if(bytes.includes(0) || text.length>64000 || digest(text)!==digest(bytes) || clean(ctx,text,200000)!==text)
        throw Error("候选文件包含敏感内容或格式不受支持");
      if(text!==expected.get(p)) {
        if(!allowed.includes(p)) throw Error("候选修改了未批准的文件");
        edits.push({path:p,text});
      }
      expected.delete(p);
    }
  }
  await walk(dir,"");
  if(expected.size) throw Error("候选删除了输入文件");
  return edits;
}

// Re-open only the sealed result of the last writer. In pipeline mode
// an older version from A must not be accepted in place of B's result.
export async function candidates(ctx,run) {
  const base=await baseline(ctx,run);
  const workers=run.tasks.filter(t=>t.role==="development" && t.status==="completed");
  const drafts=new Map();
  for(const t of workers) {
    const id=run.desktop.plan.mode==="race"?t.id:"AB";
    if(!drafts.has(id)) drafts.set(id,new Map());
    const edits=drafts.get(id);
    for(const edit of t.result.edits) edits.set(edit.path,{...edit,task:t});
  }
  const options=[];
  for(const [id,edits] of drafts) {
    const sources=new Map(),files=[],diff=[];
    for(const before of base) {
      const edit=edits.get(before.path);
      let next=before;
      if(edit) {
        if(!sources.has(edit.task.id)) sources.set(edit.task.id,(await roleInput(ctx,run,edit.task)).files);
        next=sources.get(edit.task.id).find(f=>f.path===before.path);
        if(!next || digest(next.text)!==edit.version) throw Error("候选已变化，禁止采纳");
        if(before.text!==next.text) diff.push(hunk(before,next));
      }
      files.push(next);
    }
    options.push({id,files,diff,hash:digest([run.key,id,run.baseline,files])});
  }
  return options;
}

function hunk(before,next) {
  const a=before.text.split("\n"),b=next.text.split("\n");
  let start=0,end=0;
  while(start<a.length && start<b.length && a[start]===b[start]) start++;
  while(end<a.length-start && end<b.length-start && a[a.length-end-1]===b[b.length-end-1]) end++;
  return {path:before.path,line:start+1,removed:a.slice(start,a.length-end),added:b.slice(start,b.length-end)};
}

// Stage siblings before switching any original. Keep the originals until all
// replacements succeed. Never overwrite a newly appeared file on rollback.
export async function install(ctx,run,selected,guard) {
  const rows=[];
  const lock=await ctx.service.workspaceLocks.acquire({workspaceDir:ctx.root,jobId:"apply-"+run.key,controller:"local-cli"});
  try {
    await guard();
    await baseline(ctx,run);
    for(const {path:p} of selected.diff) {
      const {file,stat}=await original(ctx,p);
      const temp=file+".bridge-"+randomUUID();
      const next=selected.files.find(f=>f.path===p).text;
      const handle=await fs.open(temp,"wx",Number(stat.mode&0o777n));
      rows.push({p,file,temp,backup:temp+".original",next});
      try {await handle.writeFile(next);} finally {await handle.close();}
      // A filesystem without hard links must fail before the first rename.
      await fs.link(temp,temp+".probe");
      await fs.unlink(temp+".probe");
    }
    await guard();
    await baseline(ctx,run);
    for(const row of rows) {
      const info=await original(ctx,row.p);
      if(info.version!==run.versions[row.p]) throw Error("采纳期间原文件已变化");
      await fs.rename(row.file,row.backup);
      row.moved=true;
      if(digest(await fs.readFile(row.backup))!==run.hashes[row.p]) throw Error("写入前文件已变化");
      await fs.link(row.temp,row.file);
      row.installed=true;
      await fs.unlink(row.temp);
    }
    for(const row of rows) await fs.unlink(row.backup).catch(()=>{});
  } catch(error) {
    let incomplete=false;
    for(const row of rows.reverse()) {
      if(row.moved) try {
        if(row.installed) {
          if(digest(await fs.readFile(row.file))!==digest(row.next)) throw Error();
          await fs.unlink(row.file);
        }
        try {await fs.link(row.backup,row.file);}
        catch(e) {
          if(e.code==="EEXIST") throw e;
          await fs.copyFile(row.backup,row.file,fs.constants.COPYFILE_EXCL);
        }
        await fs.unlink(row.backup);
      } catch {incomplete=true;}
      await fs.unlink(row.temp).catch(()=>{});
    }
    if(incomplete) throw Error("恢复未完成，请检查项目中的 .bridge-*.original 备份，勿重复操作");
    throw error;
  } finally {await ctx.service.workspaceLocks.release({lockId:lock.lockId});}
}
