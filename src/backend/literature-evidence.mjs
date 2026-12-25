import fs from "node:fs/promises";
import { EvidencePacketSchema } from "../shared/schemas.mjs";
import { digestBlocks } from "./file-digest.mjs";

const maxPdfBytes = 64 * 1024 * 1024;

// Keep one bounded buffer even for a cache hit. On a miss the second pass
// hashes exactly what is written to the temporary copy, before publishing it.
export async function paperDigest(source,{expected,copy}={}) {
  const fd=await fs.open(source,"r");
  try {
    const stat=await fd.stat({bigint:true});
    const same=other=>["dev","ino","ctimeNs","mtimeNs","size","nlink"].every(k=>stat[k]===other[k]);
    if(!stat.isFile() || stat.size>maxPdfBytes) throw Error("PDF must be a file of at most 64 MiB");
    if(expected && !same(expected)) throw Error("PDF changed while reading");
    const size=Number(stat.size);
    if(!size) throw Error("Invalid PDF");
    const version=await digestBlocks(fd,size,{copy,changed:"PDF changed while reading",checkHeader(chunk) {
      if(!chunk.subarray(0,1024).includes("%PDF-")) throw Error("Invalid PDF");
    }});
    if(!same(await fs.lstat(source,{bigint:true}))) throw Error("PDF changed while reading");
    return {version,stat};
  } finally {await fd.close();}
}

export function parseEvidencePacket(response, evidence) {
  const json = response.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const packet = EvidencePacketSchema.parse(JSON.parse(json));
  if (packet.citations.some(c => !evidence.pages.includes(c.page))) throw new Error("Citation outside inspected PDF pages");
  return packet;
}

// Keep version checks and parsing of completed jobs in Core. Reader code
// and the Python runtime are absent from the ordinary conversation path.
async function use(dir,bound,name,input) {
  const {specialistHost}=await import("./specialist-plugins.mjs");
  const host=specialistHost(dir,bound);
  try {return await host.invoke(name,input);}
  finally {await host.close();}
}

export async function evidenceAdmission(dir,registration) {
  const {specialistHost}=await import("./specialist-plugins.mjs");
  const host=specialistHost(dir,{source:"job",registration});
  try {return (await host.admission("evidence.prepare")).bindings;}
  finally {await host.close();}
}

export function indexPaper(dir,root,relative,env,access={}) {
  return use(dir,{...access,source:"document",root,relative,env},"pdf.read",{op:"index"});
}

export function prepareEvidence(dir,job,env,access={}) {
  const {goal,prompt,literature}=job;
  return use(dir,{...access,source:"job",root:job.cwd,relative:literature.pdf,env,registration:job.registrationId,
    continuation:job.evidenceProviders},"evidence.prepare",{goal,prompt,literature});
}

function selectPage(dir,bound,{page,section,format}) {
  return use(dir,{...bound,source:"document"},"pdf.read",{op:"page",page,section,format});
}

export function readEvidencePage(dir,version,read,env,access={}) {
  return selectPage(dir,{...access,version,env},read);
}

export function readIndexedPage(dir,index,read,env,access={}) {
  return selectPage(dir,{...access,index,env},read);
}
