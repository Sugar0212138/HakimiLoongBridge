import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { collect } from "../../src/backend/capabilities.mjs";
import { createWorktree, cleanupWorktree, worktreeDiff } from "../../src/backend/worktree.mjs";

test("detached worktree isolates edits, reports untracked files, and protects dirty and foreign paths", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tree-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo"), sub = path.join(repo,"sub");
  await fs.mkdir(sub, { recursive: true });
  const git = async args => (await collect({ path: "git" }, ["-C", repo, ...args])).stdout;
  await git(["init","-q"]); await fs.writeFile(path.join(sub, "a.txt"), "original\n"); await git(["add","."]);
  await git(["-c","user.email=bridge@example.invalid","-c","user.name=Bridge","-c","commit.gpgSign=false","commit","-qm","initial"]);
  const job = { cwd: sub, jobId: "j", status: "completed" };
  Object.assign(job, await createWorktree(dir, job));
  assert.equal(path.basename(job.executionCwd), "sub");
  await fs.writeFile(path.join(job.executionCwd, "a.txt"), "new\n");
  await fs.writeFile(path.join(job.executionCwd, "new.txt"), "added");
  assert.equal(await fs.readFile(path.join(sub,"a.txt"), "utf8"), "original\n");
  const diff = await worktreeDiff(job);
  assert.deepEqual(diff.changedFiles.map(f => f.path), ["sub/a.txt","sub/new.txt"]); assert.match(diff.diffText, /\+new/);
  await assert.rejects(cleanupWorktree(dir, job), /modified|untracked|dirty/i);
  await assert.rejects(cleanupWorktree(dir, { ...job, worktreePath: repo }, true), /Unrecognized/);
  await assert.rejects(cleanupWorktree(dir, { ...job, status: "running" }, true), /active/);
  await cleanupWorktree(dir, job, true);
  assert.doesNotMatch(await git(["worktree", "list"]), /worktrees[\\/]j/);
  assert.equal(await createWorktree(dir, { cwd: dir, jobId: "x" }), null);
});

