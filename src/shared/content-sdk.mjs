import {z} from "zod";

// Opaque human-readable text. Never interpret as Markdown, tooling or URLs.
const line=max=>z.string().min(1).max(max).refine(text=>text.trim()===text&&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]|(?:https?|file|data|javascript):|:\/\//iu.test(text));
const id=z.string().regex(/^local\.[a-z][a-z0-9-]{0,47}$/);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const revision=z.number().int().nonnegative().safe();
export const contentCard=z.object({
  format:z.literal("bridge.checklist/1"),id,version:z.number().int().positive().max(999999),
  permissions:z.tuple([]),title:line(64),steps:z.array(line(240)).min(1).max(12),
}).strict();
export const signedOffCard=z.object({card:contentCard,digest}).strict();
export const contentShelf=z.object({revision,entries:z.array(signedOffCard).max(20)}).strict();
const change={revision,text:z.string().min(1).max(16384)};
export const contentAction=z.discriminatedUnion("action",[
  z.object({action:z.literal("list")}).strict(),
  z.object({action:z.literal("preview"),...change}).strict(),
  z.object({action:z.literal("save"),...change,confirm:digest}).strict(),
  z.object({action:z.literal("remove"),revision,id,confirm:digest}).strict(),
]);
export const contentResult=z.union([contentShelf,signedOffCard]);
