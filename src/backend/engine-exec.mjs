import {
  buildCodexExecArgs,
  eventType,
  runCodexExec,
  windowsSandbox,
} from "./codex-runner.mjs";

export { windowsSandbox, eventType };

export function execArgs(job, cap, file, options = {}) {
  return buildCodexExecArgs(job, cap, file, options);
}

export async function runExec(job, prompt, ctx) {
  const result = await runCodexExec(job, prompt, ctx);
  return result.response;
}
