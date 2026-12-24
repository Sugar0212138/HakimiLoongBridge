import { mkdtemp,rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { projectFolder } from "./harness-profile.mjs";
import { explorationLimits } from "../shared/requirement-exploration.mjs";

function checkImage(url) {
  if (url===undefined) return;
  const match=/^data:image\/(png|jpeg);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(url);
  if (!match) throw Error("请使用 PNG 或 JPEG 截图");
  const bytes=Buffer.from(match[2],"base64");
  const signature=Buffer.from(match[1]==="png" ? "89504e470d0a1a0a" : "ffd8ff","hex");
  if (bytes.length>explorationLimits.imageBytes || !bytes.subarray(0,signature.length).equals(signature) ||
      bytes.toString("base64")!==match[2]) throw Error("截图无效或超过 2 MiB");
}

export async function askExploration(service,engine,args) {
  const {project_id,registration,image}=args.exploration;
  if (args.target!=="codex" || args.board_ticket || args.thread_id || args.work_order_id ||
      args.overseer_thread_id || args.include_context || args.cwd || args.prompt.length>12000)
    throw Error("需求探索只使用独立的只读支线");
  checkImage(image);
  const checkProject=async()=>{
    const {project}=await service.projects.resolve(project_id);
    if (path.basename(projectFolder(service.dir,project))!==registration) throw Error("项目登记已变化，请重新打开任务上下文。");
  };
  await checkProject();
  // No project working directory, thread fork, board receipt or job. Use
  // rmdir so that an unexpected nonempty directory is never deleted.
  const cwd=await mkdtemp(path.join(os.tmpdir(),"bridge-explore-"));
  try {
    const result=await engine.askBtw({cwd,prompt:args.prompt,exploration:{image}});
    await checkProject();
    return result;
  } finally {await rmdir(cwd).catch(()=>{});}
}
