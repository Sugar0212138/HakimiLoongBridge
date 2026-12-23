import test from "node:test";
import assert from "node:assert/strict";
import { HarnessPolicySchema } from "../../src/backend/harness-profile.mjs";
import { evaluateCheck,runCheck } from "../../src/backend/harness-checks.mjs";

test("project checks distinguish build success, nonempty suites, unavailable devices and permissions",()=>{
  const check=(format,toolchain,output,code=0)=>{
    const policy=HarnessPolicySchema.parse({checks:[{id:"gate",label:"check",executable:process.execPath,format,toolchain,
      ...(format==="marker" && {marker:"CORRECT"})}]});
    return evaluateCheck(policy.checks[0],{started:true,code,output});
  };
  assert.equal(check("build","cmake","Built target").status,"passed");
  assert.equal(check("build","cuda","nvcc fatal: no input",1).status,"failed");
  assert.equal(check("ctest","cmake","100% tests passed, 0 tests failed out of 2").status,"passed");
  assert.equal(check("ctest","cmake","100% tests passed, 0 tests failed out of 1\n1 - gpu (Skipped)").status,"insufficient");
  assert.equal(check("ctest","cmake","No tests were found!!!").status,"insufficient");
  assert.equal(check("python-unittest","python","Ran 1 test in 0.001s\n\nOK\n").status,"passed");
  assert.equal(check("python-unittest","python","Ran 0 tests in 0s\n\nOK").status,"insufficient");
  assert.equal(check("python-unittest","python","Ran 3 tests in 1s\n\nOK (skipped=1)").status,"insufficient");
  const gpu=check("marker","cuda","no CUDA-capable device is detected",77);
  assert.equal(gpu.blocker,"device");
  assert.equal(gpu.status,"insufficient");
  assert.equal(check("build","cmake","permission denied",1).blocker,"permission");
  assert.equal(check("build","cmake","CMake Error: Could not find compiler",1).blocker,"toolchain");
  assert.equal(check("marker","cuda","CORRECT").status,"passed");
  assert.throws(()=>HarnessPolicySchema.parse({checks:[{id:"gate",label:"check",executable:process.execPath,
    format:"build",entry:{path:"src/main.c",scenario:"CLI",operation:"main"}}]}));
});

test("incremental quality counts changes to a large existing module and its public surface",async()=>{
  const {measureQuality}=await import("../../src/backend/harness-quality.mjs");
  const bulk="// existing\n".repeat(30000);
  const before=[{path:"lib.ts",text:bulk+"export function read(n:number) {\nreturn n\n}"}];
  const after=[{path:"lib.ts",text:bulk+"export function read(n:number) {\nreturn n*2\n}"}];
  const policy={mode:"block",maxNewFiles:0,maxAdded:1,maxComplexity:0,maxInterfaces:0,planned:[]};
  const small=measureQuality(policy,before,after,["lib.ts"]);
  assert.equal(small.status,"passed");
  assert.equal(small.added,1);
  assert.equal(small.removed,1);
  after[0].text=after[0].text.replace("n:number","n:string");
  const changed=measureQuality(policy,before,after,["lib.ts"]);
  assert.ok(changed.interfaces.some(x=>x.includes("read")));
  assert.equal(changed.status,"blocked");
  assert.equal(measureQuality(policy,before,[{path:"lib.ts",truncated:true}],["lib.ts"]).status,"blocked");
});

test("a fixed Python suite runs outside Bridge data with bytecode writes disabled",async t=>{
  const {spawnSync}=await import("node:child_process");
  const fs=await import("node:fs/promises"),os=await import("node:os"),path=await import("node:path");
  const python=spawnSync(process.platform==="win32"?"py":"python3",[
    ...(process.platform==="win32"?["-3"]:[]),"-I","-c","import sys;print(sys.executable)"],{encoding:"utf8",windowsHide:true});
  if (python.status!==0) return t.skip("Python interpreter unavailable");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"bridge-python-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  await fs.writeFile(path.join(root,"check.py"),
    "import unittest\nclass Sample(unittest.TestCase):\n def test_sum(self): self.assertEqual(1+1,2)\nunittest.main()\n");
  const check={id:"python",label:"behavior",executable:python.stdout.trim(),args:["-I","-B","check.py"],
    format:"python-unittest",toolchain:"python",timeoutSeconds:8,inputs:["check.py"]};
  const row=await runCheck({root,service:{}},check);
  assert.equal(row.status,"passed",row.log);
  assert.equal(row.cases.passed,1);
  assert.deepEqual(await fs.readdir(root),["check.py"]);
});
