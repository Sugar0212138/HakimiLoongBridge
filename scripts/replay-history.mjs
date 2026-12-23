#!/usr/bin/env node
// Re-run fixed, reviewed snapshots without touching this checkout or installing
// a plugin. These are present-day reproductions, not historical CI records.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const revisions = [
  ["0a9de20872022b2304ee16c1cbed8e3178343837", "contract/contract", "backend/board-store", "backend/engine-manager"],
  ["f81f55063474ec72d88eb83318f4165b88c42cce", "contract/contract"],
  ["3863216c58027bd3375cbe08512518787791edf3", "contract/contract", "backend/codex-server"],
  ["b79386e2eefe2e5fee916fbbf40aaa2c5027b826", "contract/contract"],
  ["c9a09d97080d8712a8b4a91450a35f48bcbf0c99", "backend/work-orders"],
  ["2ac8959edf7164d519f5161d39be7e19c4f66947", "backend/terminal-launcher"],
  ["60f029dffeaded0f9e4fe6ea1894996cf40134a6", "backend/friction-store"],
  ["770a6c36f58809cebfb9792a95569e74e5dc65bd", "contract/contract"],
  ["d5f64989362c6364ef43de20208586cd5d41810f", "backend/*", "contract/*"],
];
const root=await realpath(fileURLToPath(new URL("..",import.meta.url)));
const scratch=path.join(root,".tmp");
await mkdir(scratch,{recursive:true});
if (await realpath(scratch)!==scratch) throw Error("Expected a real .tmp directory");
const concurrency=process.argv.includes("--default-concurrency") ? [] : ["--test-concurrency=3"];
const allTests=process.argv.includes("--full");
const ids=process.argv.slice(2).filter(arg=>arg!=="--default-concurrency" && arg!=="--full");
const selected=revisions.filter(([hash])=>!ids.length || ids.includes(hash.slice(0,7)));
if (ids.length && ids.length!==selected.length) throw Error("Choose one or more known revisions: "+revisions.map(r=>r[0].slice(0,7)).join(", "));

function run(cwd,cmd,args,options={}) {
  const child=spawnSync(cmd,args,{cwd,windowsHide:true,timeout:180000,maxBuffer:64*1024*1024,...options});
  if (child.error) throw child.error;
  if (child.status!==0) {
    const output=String(child.stdout)+"\n"+String(child.stderr);
    const failures=output.split(/(?=^# Subtest: )/m).filter(s=>/^not ok /m.test(s));
    const detail=failures.length ? failures.map(s=>s.slice(0,900)).join("\n") : output.slice(-2000);
    throw Error(detail.trim() || "退出码 "+child.status);
  }
  return child.stdout;
}
for (const [hash,...targeted] of selected) {
  const cases=allTests ? ["backend/*","contract/*"] : targeted;
  const dir=await mkdtemp(path.join(scratch,"replay-"));
  const replay={hash,node:process.version,concurrency:concurrency.length ? 3 : "default",cases};
  try {
    const tar=run(root,"git",["--no-replace-objects","archive","--format=tar",hash]);
    run(dir,"tar",["-xf","-"],{input:tar});
    const home=path.join(dir,"test-home");
    await mkdir(home);
    // A synthetic non-repository must not discover the parent checkout.
    const env={GIT_CEILING_DIRECTORIES:[dir,scratch].join(path.delimiter),HOME:home,USERPROFILE:home,TMP:home,TEMP:home,TMPDIR:home,
      CODEX_HOME:path.join(home,".codex"),APPDATA:home,LOCALAPPDATA:home,NO_COLOR:"1"};
    for (const k of ["PATH","PATHEXT","ComSpec","SystemRoot","WINDIR","LANG","LC_ALL"])
      if (process.env[k]) env[k]=process.env[k];
    for (const cwd of [dir,home]) {
      const check=spawnSync("git",["rev-parse","--show-toplevel"],{cwd,env,windowsHide:true,encoding:"utf8"});
      if (check.error || check.status===0 || !/not a git repository/i.test(check.stderr))
        throw Error("无法确认临时目录已与上级仓库隔离");
    }
    run(dir,process.execPath,["scripts/build-ui.mjs"],{env});
    replay.built=true;
    const output=String(run(dir,process.execPath,["--test",...concurrency,"--test-reporter=tap",...cases.map(c=>"tests/"+c+".test.mjs")],{env}));
    for (const key of ["tests","pass","fail","skipped"])
      replay[key]=Number(output.match(new RegExp("^# "+key+" ([0-9]+)","m"))?.[1] ?? NaN);
    if (!replay.tests || replay.fail!==0 || replay.pass+replay.skipped!==replay.tests) throw Error("缺少有效的 TAP 汇总");
  } catch (err) {
    replay.error=err.message;
    process.exitCode=1;
  } finally {
    if (path.dirname(dir)!==scratch || await realpath(dir)!==dir || !path.basename(dir).startsWith("replay-"))
      throw Error("Unexpected replay directory");
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  }
  console.log(JSON.stringify(replay));
}
