import {setTimeout as delay} from "node:timers/promises";
import {JobService} from "../src/backend/job-service.mjs";
import {collaborationAction} from "../src/backend/collaboration.mjs";
import {roomId} from "../src/backend/collaboration-room.mjs";

const [dir,project,id,plan]=process.argv.slice(2);
if(!dir || !project || !roomId.safeParse(id).success || !roomId.safeParse(plan).success)
  throw Error("用法 node scripts/workspace-coordinate.mjs <数据目录> <发起项目> <工作空间编号> <已批准的计划编号>");
const service=new JobService(dir,{autoStart:false});
const stop=new AbortController();
process.once("SIGINT",()=>stop.abort());
process.once("SIGTERM",()=>stop.abort());
try {
  const call=a=>collaborationAction(service,project,a);
  const {registration}=await call({op:"list"});
  const act=action=>call({op:"objective",registration,action});
  const goal=(await act({kind:"list"})).find(g=>g.id===id);
  if(!goal) throw Error("未找到工作空间");
  const input={id,revision:goal.revision};
  let current=await act({...input,kind:"progress"});
  if(!current || current.id!==plan) throw Error("请核对原计划编号");
  let wait=2000,last="";
  while(!stop.signal.aborted) {
    const key=JSON.stringify([current.status,current.tasks.map(t=>[t.id,t.state,t.job,t.reason])]);
    if(key!==last) {console.log(new Date().toISOString(),key);last=key;wait=2000;}
    if(["complete","cancelled","stopped","paused"].includes(current.status) ||
      current.status==="waiting" && current.tasks.some(t=>t.reason==="human")) break;
    await delay(wait,undefined,{signal:stop.signal}).catch(()=>{});
    if(stop.signal.aborted) break;
    current=await act({...input,kind:"tick",plan});
    wait=Math.min(wait*2,60000);
  }
} finally {await service.dispose();}
