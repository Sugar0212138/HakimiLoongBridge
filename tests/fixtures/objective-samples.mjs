import fs from "node:fs/promises";
import path from "node:path";
import {digest} from "../../src/backend/harness-profile.mjs";
import {objectives} from "./objectives.mjs";

// Keep citations, versions, questions and expiration times identical on replay.
export async function workflowSample(t,purpose) {
  const f=await objectives(t,purpose);
  const {host,other,paper,attach,citation,run}=f;
  const career=purpose==="career";
  const files=[path.join(host.root,"code.txt"),path.join(other,"code.txt"),path.join(paper,"paper.md")];
  const lines=career?["CUDA simulated 42, counter by author, review 3","Delivery passing, tests by author, review 4","CUDA simulated 42"]:
    ["Candidate simulated latency 10 ms, log-2","Control simulated latency 20 ms, log-1","Earlier result"];
  for(const [i,file] of files.entries()) await fs.writeFile(file,lines[i]+"\n");
  for(const root of [host.root,other]) run(root,"-c","user.name=fixture","-c","user.email=test@example.invalid",
    "commit","-qam","Synthetic sample");
  const gpu=await attach(host.id,"GPU");
  const second=await attach("bridge",career?"Bridge":"Control");
  const doc=await attach("paper","Article");
  const metric={input:digest("fixture data"),device:"GPU fixture",toolchain:"test compiler",statistic:"median",
    metric:"latency",unit:"ms",exit:0,mode:"simulated",direction:"lower"};
  const specs=career?[
    citation(gpu,{contribution:"implemented counter",basis:"review 3"}),
    citation(doc),
    citation(second,{requirement:"delivery",question:"delivery?",claim:"test integration",limit:"fixture only",
      contribution:"integrated tests",basis:"review 4",experiment:"build",value:"passing"}),
  ]:[
    citation(second,{experimentVersion:"a",value:"20 ms",measurement:{...metric,receipt:"log-1",amount:20}}),
    citation(gpu,{experimentVersion:"b",value:"10 ms",measurement:{...metric,receipt:"log-2",amount:10}}),
  ];
  const change=([control,candidate])=>({control,candidate,paper:doc.id,path:"paper.md",line:1,approved:true});
  return {...f,files,specs,change};
}
