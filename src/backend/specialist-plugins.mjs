// Shared between headless services and desktop. Only the caller in Core
// binds an authorized source, file version and environment for a single use.
import {z} from "zod";
import {createPluginHost,officialPlugin} from "./plugin-runtime.mjs";
import {LiteratureQuerySchema} from "../shared/schemas.mjs";
import {loaders} from "./plugin-loaders.mjs";

const hash=z.string().regex(/^[\da-f]{64}$/);
const page=z.number().int().positive();
const index=z.object({version:hash,pages:z.array(z.string()).min(1).max(500),
  sections:z.array(z.object({title:z.string(),page,level:z.number().int(),key:z.string().optional()}))});
const readPage=z.object({op:z.literal("page"),page:page.optional(),format:z.enum(["text","image"]).optional(),
  section:z.string().min(1).max(120).optional()}).strict();
const pageResult=z.object({
  meta:z.object({version:hash,page,total_pages:page,section_pages:z.array(page).optional()}).strict(),
  content:z.discriminatedUnion("type",[
    z.object({type:z.literal("text"),text:z.string()}).strict(),
    z.object({type:z.literal("image"),mimeType:z.literal("image/png"),data:z.string()}).strict(),
  ]),
}).strict();
const docInput=z.discriminatedUnion("op",[
  z.object({op:z.literal("index")}).strict(),readPage,z.object({op:z.literal("image"),page}).strict(),
]);
const evidenceInput=z.object({goal:z.string(),prompt:z.string(),literature:LiteratureQuerySchema}).strict();
const evidenceOutput=z.object({prompt:z.string(),images:z.array(z.string()).max(12),pages:z.array(page).max(12),version:hash}).strict();
const string=z.string();
const contribution=z.object({
  id:string,revision:string,identity:string,entry:z.object({
    date:string,skills:z.array(string),role:string,action:string,alias:string,authors:string,
    status:string,result:string,basis:string,reason:string,limit:string,
  }),
  choice:z.object({showAuthors:z.boolean(),showMetrics:z.boolean(),showAlias:z.boolean().optional(),showResult:z.boolean()}),
  comparison:z.object({sentence:string,calculation:string}).nullish(),
});
const materialInput=z.object({target:z.object({direction:string,requirements:z.array(string).max(32)}),
  items:z.array(contribution).max(32)});
const materialOutput=z.object({body:string,rows:z.array(z.object({line:page,text:string,refs:z.array(string)})),
  gaps:z.array(string),sentences:z.array(z.object({id:string,revision:string,line:string,related:z.array(page),
    basis:string,limit:string,reason:string,question:string,calculation:string.optional()}))}).strict();

export function specialistDefinitions(bound) {
  return [
    officialPlugin("bridge.pdf","PDF 阅读","pdf.read","pdf.source","关闭后停止新的 PDF 读取和原页补读，依赖它的文献证据包暂停。普通文本不受影响。",
      docInput,z.union([index,pageResult,z.string().min(1)]),async()=>{
        const {openDocument}=await loaders["bridge.pdf"]();
        return openDocument(bound);
      },{},true),
    officialPlugin("bridge.evidence","文献证据包","evidence.prepare","evidence.pages","关闭后停止新证据工单。已有工单、证据和引用仍保留。",
      evidenceInput,evidenceOutput,async()=>{
        const {prepare}=await loaders["bridge.evidence"]();
        return {handle:(_,job,ctx)=>prepare(job,args=>ctx.require("pdf.read",args))};
      },{"pdf.read":1},true),
    officialPlugin("bridge.materials","个人档案材料","materials.compose","profile.approved","暂停申请材料生成与导出。个人档案、已存草稿、来源管理和撤回仍可用。",
      materialInput,materialOutput,async rules=>{
        const {compose}=await loaders["bridge.materials"]();
        return {handle:(_,{target,items})=>compose(target,items,rules)};
      }),
  ];
}

export function specialistHost(dir,bound={}) {
  const {source,registration,recheck,coreOnly,continuation}=bound;
  const host=createPluginHost({dir,coreOnly,continuation,definitions:specialistDefinitions({...bound,dir}),
    async authorize({id,permissions}) {
      if(permissions.length!==1)return false;
      if(id==="bridge.materials")return source==="profile"&&permissions[0]==="profile.approved";
      if(id==="bridge.evidence"&&!(source==="job"&&permissions[0]==="evidence.pages"))return false;
      if(id==="bridge.pdf"&&!(["job","document"].includes(source)&&permissions[0]==="pdf.source"))return false;
      if(id!=="bridge.evidence"&&id!=="bridge.pdf")return false;
      await recheck?.();
      return true;
    }});
  const scope={source,registration};
  return {
    admission:name=>host.admission(name,scope),
    // Evidence can index and render up to twelve pages. Each Python call
    // retains its own 60s timeout. No plugin timer wraps Codex execution.
    invoke:(name,input)=>host.invoke(name,input,{scope,signal:bound.signal,timeoutMs:name==="evidence.prepare"?900000:120000}),
    close:host.close,
  };
}
