import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "./harness-profile.mjs";

const builtins=fileURLToPath(new URL("../../skills/",import.meta.url));
const maxSize=128*1024;
export const validSkillId=id=>typeof id==="string" && id.length<=64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|codex-collab)$/.test(id);
export const skillDirectory=dir=>path.join(dir,"skills");

async function safeDirectory(folder) {
  const stat=await fs.lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Skill 目录必须为本机真实目录");
}

export async function discoverSkills(dir,builtinIds) {
  const folder=skillDirectory(dir);
  const names=new Set(builtinIds);
  const entries=[...names].map(id=>({id,external:false}));
  let children;
  try {
    await safeDirectory(folder);
    children=await fs.readdir(folder,{withFileTypes:true});
  } catch(e) {
    if (e.code==="ENOENT") return entries;
    throw e;
  }
  for (const item of children) {
    if (item.isDirectory() && !item.isSymbolicLink() && validSkillId(item.name) && !names.has(item.name))
      entries.push({id:item.name,external:true});
  }
  if (entries.length>4096) throw Error("Skill 目录超过 4096 项，请缩小范围");
  return entries;
}

const signature=s=>[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join("-");
async function inspect(dir,{id,external}) {
  if (!validSkillId(id)) throw Error("无效的 Skill 标识");
  const root=external?skillDirectory(dir):builtins;
  const folder=path.join(root,id);
  if (external) await safeDirectory(root);
  await safeDirectory(folder);
  const file=path.join(folder,"SKILL.md");
  const stat=await fs.lstat(file,{bigint:true});
  if (!stat.isFile() || stat.isSymbolicLink() || (external && stat.nlink!==1n) || stat.size>maxSize)
    throw Error("Skill 文件无效");
  if (external && path.relative(await fs.realpath(root),await fs.realpath(file))!==path.join(id,"SKILL.md"))
    throw Error("Skill 路径不在授权目录");
  return {file,signature:signature(stat)};
}

// Parse the limited, non-executable front matter used by SKILL.md. Unknown
// fields are inert. In particular, they cannot request other files or tools.
export function parseSkill(text,id) {
  const source=text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const header=source.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n/);
  if (!header || !validSkillId(id) || source.includes("\0")) throw Error("无效的 Skill 文件头");
  function field(name) {
    const rows=header[1].split("\n");
    const index=rows.findIndex(l=>l.startsWith(name+":"));
    if (index===-1 || rows.some((l,i)=>i>index && l.startsWith(name+":"))) return "";
    let value=rows[index].slice(name.length+1).trim();
    if (/^[>|][-+]?$/.test(value)) {
      const lines=[];
      for (const l of rows.slice(index+1)) {
        if (l && !/^\s/.test(l)) break;
        lines.push(l.trim());
      }
      value=lines.join(" ").trim();
    }
    return value.replace(/^(["'])(.*)\1$/,"$2");
  }
  const description=field("description");
  const guide=source.slice(header[0].length).trim();
  if (field("name")!==id || !description || description.length>1024 || !guide)
    throw Error("目录名、名称、描述或正文无效");
  const title=guide.match(/^#\s+([^\n]+)/m)?.[1].trim().slice(0,120) || id;
  const sections=[];
  let lines=[],heading=title,fence="";
  function flush() {
    const content=lines.join("\n").trim();
    if (content) {
      // Overlap keeps identifiers at a window boundary searchable.
      for (let start=0;start<content.length;start+=560) {
        sections.push({heading,text:content.slice(start,start+640)});
        if (start+640>=content.length) break;
      }
    }
    lines=[];
  }
  for (const line of guide.split("\n")) {
    const marker=line.match(/^ {0,3}(\x60{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence=marker;
      else if (marker.startsWith(fence)) fence="";
    }
    const match=!fence && line.match(/^ {0,3}#{1,6}\s+(.+)$/);
    if (match) {flush();heading=match[1].trim().slice(0,100);}
    lines.push(line);
  }
  flush();
  if (sections.length>512) throw Error("Skill 章节过多");
  const hash=digest(text);
  return {id,title,description,hash,version:hash.slice(0,12),bytes:Buffer.byteLength(guide),guide,sections};
}

export async function readSkill(dir,entry,previous) {
  const {file,signature:stamp}=await inspect(dir,entry);
  if (previous?.stamp===stamp && !!previous.external===entry.external) return null;
  const handle=await fs.open(file,"r");
  try {
    const stat=await handle.stat({bigint:true});
    if (signature(stat)!==stamp) throw Error("Skill 文件已变化");
    const data=Buffer.alloc(Number(stat.size));
    let offset=0;
    while (offset<data.length) {
      const {bytesRead}=await handle.read(data,offset,data.length-offset,offset);
      if (!bytesRead) throw Error("Skill 文件已变化");
      offset+=bytesRead;
    }
    if (signature(await handle.stat({bigint:true}))!==stamp) throw Error("Skill 文件已变化");
    return {...parseSkill(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(data),entry.id),
      stamp,external:entry.external};
  } finally {await handle.close();}
}
