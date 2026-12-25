import path from "node:path";
import {createHash} from "node:crypto";
import {atomicJSON,readJSON,withLock} from "../backend/storage.mjs";
import {contentCard,contentShelf} from "../shared/content-sdk.mjs";

const digest=card=>createHash("sha256").update(JSON.stringify(card)).digest("hex");
const stale=()=>Error("清单或确认版本已变化，请重新查看");
// Only this declarative schema is admitted, identically on every platform.
// The accepted text is never executed, fetched, shared or sent to a model.
export function inspectContent(text) {
  if(typeof text!=="string"||Buffer.byteLength(text)>16384)throw Error("清单须在 16 KiB 内");
  let card;
  try {card=contentCard.parse(JSON.parse(text));}
  catch {throw Error("仅接受符合 bridge.checklist/1 的无权限纯文本清单");}
  return {card,digest:digest(card)};
}

export function openViewer(dir) {
  const file=path.join(dir,"bridge-checklists-v1.json");
  async function read() {
    const parsed=contentShelf.safeParse(await readJSON(file,{revision:0,entries:[]}).catch(()=>null));
    if(!parsed.success||parsed.data.entries.some(entry=>digest(entry.card)!==entry.digest)||
        new Set(parsed.data.entries.map(e=>e.card.id)).size!==parsed.data.entries.length)
      throw Error("本机清单库损坏，已保留原文件");
    return parsed.data;
  }
  return {async handle(_,a,ctx) {
    if(a.action==="list")return read();
    return withLock(file,async()=>{
      const shelf=await read();
      if(a.revision!==shelf.revision)throw stale();
      if(a.action==="remove") {
        const index=shelf.entries.findIndex(e=>e.card.id===a.id&&e.digest===a.confirm);
        if(index<0)throw stale();
        shelf.entries.splice(index,1);
      } else {
        const entry=inspectContent(a.text);
        const old=shelf.entries.find(e=>e.card.id===entry.card.id);
        if(old&&old.card.version>=entry.card.version)throw Error("同名清单只接受更高版本，请核对来源");
        if(!old&&shelf.entries.length>=20)throw Error("最多保留 20 份清单");
        if(a.action==="preview")return entry;
        if(entry.digest!==a.confirm)throw stale();
        shelf.entries=[entry,...shelf.entries.filter(e=>e.card.id!==entry.card.id)];
      }
      shelf.revision++;
      await ctx.check();
      await atomicJSON(file,contentShelf.parse(shelf));
      return shelf;
    });
  }};
}
