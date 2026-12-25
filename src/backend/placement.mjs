import os from "node:os";
import {z} from "zod";

export const needs=z.object({
  cores:z.number().int().min(1).max(65536),
  memoryMiB:z.number().int().min(1).max(2**30),
  gpu:z.boolean(),tool:z.string().trim().max(60)
}).strict();
export function capacity() {
  return {cores:os.availableParallelism(),memoryMiB:Math.floor(os.freemem()/1048576)};
}
export function fits(cap,requirements,gpu,tools) {
  return cap?.cores>=requirements.cores&&cap.memoryMiB>=requirements.memoryMiB&&
    (!requirements.gpu||!!gpu&&!gpu.reserved)&&(!requirements.tool||tools.includes(requirements.tool));
}
