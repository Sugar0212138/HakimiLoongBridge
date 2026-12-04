import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { childEnvironment, discover, probe, launch } from "../../src/backend/capabilities.mjs";
import { ToolCapabilitySchema } from "../../src/shared/schemas.mjs";

test("separate probes retain subcommand-specific flags and invalidate on path or mtime change", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cap-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "codex.cmd"), env = { CODEX_BINARY_PATH: file, PATH: "" };
  await fs.writeFile(file, "test", { mode: 0o700 });
  const calls = [];
  const run = async (_binary, args) => {
    calls.push(args.join(" "));
    const flags = { "app-server --help": "--listen <URL> stdio://", "exec --help": "--json -o --sandbox --cd",
      "exec resume --help": "--json -o", "resume --help": "--cd --sandbox --include-non-interactive",
      "queue --help": "--thread --message", "--version": "codex-test" };
    return { stdout: flags[args.join(" ")] ?? "help", stderr: "" };
  };
  const cap = ToolCapabilitySchema.parse(await probe("codex", { env, run }));
  assert.equal(cap.binaryKind, "cmd"); assert.equal(cap.version, "codex-test");
  assert.equal(cap.flags["exec --sandbox"], true); assert.equal(cap.flags["exec resume --sandbox"], false);
  assert.equal(cap.flags["app-server stdio://"], true); assert.equal(cap.flags["app-server --stdio"], false);
  assert.equal(cap.flags["resume --include-non-interactive"], true);
  assert.equal(cap.flags["exec resume --include-non-interactive"], false);
  assert.equal(calls.length, 7);
  await probe("codex", { env, run }); assert.equal(calls.length, 7);
  const stamp = new Date(Date.now() + 10000); await fs.utimes(file, stamp, stamp);
  await probe("codex", { env, run }); assert.equal(calls.length, 14);
  const other = path.join(dir, "other.js"); await fs.writeFile(other, "", { mode: 0o700 });
  env.CODEX_BINARY_PATH = other;
  assert.equal((await probe("codex", { env, run })).binaryKind, "script");
  assert.equal(calls.length, 21);
  await assert.rejects(launch(cap, ["arbitrary user data"]), /Unsupported batch shim/);
  env.CODEX_BINARY_PATH = other + ".missing";
  assert.equal(await discover("codex", env), null);
});
test("hop propagation is explicit, fails closed, and preserves the parent environment", () => {
  assert.deepEqual(childEnvironment("codex", { PATH: "x" }),
    { PATH: "x", AGY_CODEX_HOP: "1", AGY_CODEX_CALLER: "codex" });
  for (const value of ["1","2","bad","-1","0.5"]) assert.throws(() => childEnvironment("codex", { AGY_CODEX_HOP: value }));
});

