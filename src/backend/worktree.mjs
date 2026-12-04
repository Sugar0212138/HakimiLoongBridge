import fs from "node:fs/promises";
import path from "node:path";
import { collect } from "./capabilities.mjs";
import { safeId } from "./storage.mjs";

const git = async (cwd, args) => (await collect({ path: "git", binaryKind: "exe" }, ["-C", cwd, ...args], { timeout: 60000 })).stdout;
export async function createWorktree(dir, job) {
  let root;
  try { root = (await git(job.cwd, ["rev-parse", "--show-toplevel"])).trim(); }
  catch (e) { if (/not a git repository/i.test(e.message)) return null; throw e; }
  const worktreePath = path.resolve(dir, "worktrees", safeId(job.jobId));
  await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  await git(root, ["worktree", "add", "--detach", worktreePath, "HEAD"]);
  return { worktreePath, executionCwd: path.resolve(worktreePath, path.relative(root, job.cwd)) };
}
export async function cleanupWorktree(dir, job, force = false) {
  const expected = path.resolve(dir, "worktrees", safeId(job.jobId));
  if (!job.worktreePath || path.resolve(job.worktreePath) !== expected) throw new Error("Unrecognized worktree path");
  if (job.status === "running") throw new Error("Worktree has an active turn");
  await git(job.cwd, ["worktree", "remove", ...(force ? ["--force"] : []), expected]);
}
export async function worktreeDiff(job, includeText = true) {
  if (!job.worktreePath) return {};
  const cwd = job.worktreePath;
  const status = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]);
  const changedFiles = status.split("\0").filter(Boolean).map(line => ({ status: line.slice(0,2).trim(), path: line.slice(3) }));
  const args = ["diff", "--no-ext-diff", "--no-textconv", "HEAD"];
  const diffStat = await git(cwd, [...args, "--stat"]);
  const diffText = includeText ? (await git(cwd, args)).slice(0, 120000) : undefined;
  return { changedFiles, diffStat, diffText, isLiveWorktreeDiff: true };
}

