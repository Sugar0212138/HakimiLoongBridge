import { z } from "zod";
import { categories, areas, impacts, setups } from "./feedback-fields.mjs";

const fields = {
  category:z.enum(Object.keys(categories)), area:z.enum(Object.keys(areas)),
  impact:z.enum(Object.keys(impacts)), setup:z.enum(Object.keys(setups)),
};
export const feedbackDraft = z.object({...fields, description:z.string().trim().min(1).max(800),
  diagnostics:z.boolean()}).strict();
export const feedbackReport = z.object({
  schema:z.literal(1), report_id:z.string().uuid(), ...fields,
  description:z.string().min(1).max(1200),
  environment:z.object({
    version:z.string().regex(/^\d+\.\d+\.\d+([-+][a-z0-9.-]+)?$/i).max(64),
    platform:z.enum(["win32","darwin","linux"]),
    arch:z.enum(["x64","arm64","ia32","arm","riscv64"]),
  }).strict().optional(),
}).strict();

const id={id:z.string().uuid()};
const action=(op,fields={})=>z.object({op:z.literal(op),...fields}).strict();
const history=[action("list"),action("get",id),action("delete",id)];
export const feedbackHistory=z.discriminatedUnion("op",history);
export const feedbackOperations=z.discriminatedUnion("op",[
  action("preview",{draft:feedbackDraft}),action("save",id),...history,
]);
export const feedbackResult=z.union([feedbackReport,z.object({deleted:z.literal(true)}).strict(),
  z.array(z.object({...id,area:fields.area,category:fields.category}).strict()).max(100)]);
