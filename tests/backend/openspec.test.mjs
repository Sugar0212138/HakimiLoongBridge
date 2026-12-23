import test from "node:test";
import assert from "node:assert/strict";

const artifacts={"proposal.md":"## Why\r\nPreserve zero.\r\n","design.md":"## Decisions\nKeep old signature.\n",
  "tasks.md":"## 1. Migrate\n- [ ] 1.1 Update core\n- [x] 1.2 Test\n",
  "specs/core/spec.md":"## MODIFIED Requirements\n### Requirement: Zero\nThe API MUST return zero.\n#### Scenario: Null input\n- **WHEN** input is zero\n- **THEN** output is zero\n"};
const source={schema:"spec-driven",version:1,artifacts};
test("OpenSpec subset round-trips original artifacts and flags conflicting or unknown data",async()=>{
  const {importOpenSpec,exportOpenSpec}=await import("../../src/backend/openspec.mjs");
  const spec=importOpenSpec(source);
  assert.deepEqual(exportOpenSpec(spec),source);
  assert.equal(spec.requirements[0].name,"Zero");
  assert.equal(spec.requirements[0].scenarios[0].then,"output is zero");
  assert.equal(spec.tasks[1].done,true);
  for(const patch of [{extra:1},{version:2},{artifacts:{...artifacts,"extra.md":"unrecognized"}},
    {artifacts:{...artifacts,"specs/core/spec.md":"## RENAMED Requirements\n### Requirement: Other"}},
    {artifacts:{...artifacts,"specs/core/spec.md":artifacts["specs/core/spec.md"].repeat(2)}}])
    assert.throws(()=>importOpenSpec({...source,...patch}),/重复|冲突|支持|未知|unrecognized|Invalid literal/i);
  spec.tasks[0].done=true;
  assert.throws(()=>exportOpenSpec(spec),/冲突/);
});
