// The wire contract remains available independently of local sampling.
import {z} from "zod";
import {roomId} from "./collaboration-room.mjs";

const count=z.number().int().nonnegative().safe();
const cursor=z.object({offset:count,revision:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
export const observeRequest=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("metrics")}).strict(),
  z.object({kind:z.literal("logs"),job:roomId,cursor:cursor.optional(),tail:z.boolean().optional()}).strict(),
]);
export const observation=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("metrics"),at:count,cpu:z.number().min(0).max(100).nullable(),
    total:count,free:count,gpu:z.boolean(),utilization:z.number().min(0).max(100).nullable()}).strict(),
  z.object({kind:z.literal("logs"),job:roomId,body:z.string().max(32768),start:count,cursor,
    length:count,rotated:z.boolean(),incomplete:z.boolean(),pending:z.boolean()}).strict(),
]);
