import fs from "node:fs/promises";
import { parseArgs } from "node:util";
import { dataDirectory } from "../src/backend/storage.mjs";
import { configureHarness } from "../src/backend/harness-profile.mjs";
import { manageGoal } from "../src/backend/autonomy.mjs";
import { manageTeam } from "../src/backend/team.mjs";
import { JobService } from "../src/backend/job-service.mjs";
import { localAdmin } from "../src/backend/harness-admin.mjs";
import { LongTaskPolicySchema } from "../src/shared/schemas.mjs";

const {values:v,positionals:[action]}=parseArgs({allowPositionals:true,options:{
  "data-dir":{type:"string"},project:{type:"string"},file:{type:"string"},query:{type:"string"},
  expected:{type:"string"},hard:{type:"string"},id:{type:"string"},revision:{type:"string"},
  left:{type:"string"},right:{type:"string"},version:{type:"string"},
}});
async function input() {
  if (!v.file) throw Error("请用 --file 指定本机 JSON 文件");
  return JSON.parse((await fs.readFile(v.file,"utf8")).replace(/^\uFEFF/,""));
}
async function run() {
  const dir=dataDirectory();
  const call=args=>localAdmin(dir)(v.project,args);
  if (action==="help" || !action) return {
    commands:["status --project ID","optimize --project ID --file study.json","spec --project ID --file action.json","team --project ID --file request.json","goal --project ID --file action.json","experience --project ID --file action.json","workspace --project ID --file action.json","configure --project ID --file policy.json",
      "timing --project ID --expected 240 --hard 480|none","timing --project ID --expected off",
      "memory --project ID [--query words] [--version version]","save --project ID --file record.json [--id ID --revision N]",
      "delete --project ID --id ID --revision N","compare --project ID --left ID --right ID"],
    store:"--data-dir DIR",
  };
  if (!v.project) throw Error("请指定 --project");
  switch(action) {
    case "configure": return configureHarness(dir,v.project,await input());
    case "goal":
    case "team": {
      const service=new JobService(dir,{autoStart:false});
      try {return await (action==="goal"?manageGoal:manageTeam)(service,v.project,await input());}
      finally {await service.dispose();}
    }
    case "workspace": return call({op:"workspace",request:await input()});
    case "experience": return call({op:"experience",request:await input()});
    case "spec": return call({op:"spec",request:await input()});
    case "optimize": return call({op:"optimize",plan:await input()});
    case "timing": {
      const policy=v.expected==="off"?null:LongTaskPolicySchema.parse({expectedMinutes:Number(v.expected),hardLimitMinutes:v.hard==="none"?null:Number(v.hard)});
      return call({op:"timing",target:"project",policy});
    }
    case "status":return call({op:action});
    case "memory":return call({op:action,query:v.query,version:v.version});
    case "save":return call({op:action,item:await input(),id:v.id,expected:v.revision?Number(v.revision):undefined});
    case "delete":return call({op:action,id:v.id,expected:Number(v.revision)});
    case "compare":return call({op:action,left_id:v.left,right_id:v.right});
    default:throw Error("未知操作，请运行 npm run harness -- help");
  }
}
try {console.log(JSON.stringify(await run(),null,2));}
catch(e) {console.error(e.message);process.exitCode=1;}
