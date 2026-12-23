import path from "node:path";
import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ProjectRegistry, isPathInside, normalizeComparePath } from "./project-registry.mjs";
import { atomicJSON, readJSON, withLock } from "./storage.mjs";

export function digest(value) {
  return createHash("sha256").update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");
}

export const keySchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/);
export const pathSchema = z.string().min(1).max(400);
const hidden = /^(?:\.|node_modules$|__pycache__$|vendor$|appdata$|windows$|system32$|id_rsa|id_ed25519|credentials?|secrets?|private(?:[._-]|$)|config(?:[._-]|$)|settings(?:[._-]|$)|auth(?:[._-]|$)|tokens?(?:[._-]|$)|password|passwd|web-auth|service-jobs|jobs\.json|projects\.json|work-orders\.json)/i;
const unsafe = /(?:^|[-_.])(?:env|secrets?|credentials?|private[-_]?key|apikey|api_key|password|passwd|kubeconfig|local|pem|p12|pfx|key|keystore|db|sqlite)(?:[._-]|$)/i;
const device = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
export function relativePath(input, {root = false} = {}) {
  if (root && input === ".") return ".";
  const p = pathSchema.parse(input).replaceAll("\\","/");
  if (p.split("/").some(s => !s || s !== s.trim() || hidden.test(s) || unsafe.test(s) || device.test(s) ||
    /[:<>"|?*\x00-\x1f\x7f]|[. ]$|~[0-9]/.test(s))) throw Error("路径未获授权或包含私有配置");
  return p;
}
export function within(paths, value) {
  return paths.some(p => p === "." || value === p || value.startsWith(p + "/"));
}
const paths = z.array(pathSchema.transform((p,ctx) => {
  try { return relativePath(p, {root:true}); }
  catch { ctx.addIssue({code:"custom",message:"请使用授权目录内的相对路径"}); return z.NEVER; }
})).max(64);
const int = (max, value) => z.number().int().min(0).max(max).default(value);
const line=z.string().trim().min(1).max(180).regex(/^[^\r\n]+$/);
const entrySchema=z.object({
  path:pathSchema.refine(p=>{try {return relativePath(p)===p;} catch {return false;}}),
  operation:line,scenario:line,caseName:line.optional(),expectedFailure:line.optional(),
}).strict();
const check = z.object({
  id:keySchema, label:z.string().trim().min(1).max(100),
  executable:z.string().max(600).refine(v => path.isAbsolute(v) && !v.includes("\0"), "检查程序需要本机绝对路径"),
  args:z.array(z.string().max(1024).refine(v => !v.includes("\0"))).max(64).default([]),
  timeoutSeconds:z.number().int().min(1).max(86400).default(300),
  toolchain:z.enum(["cmake","cuda","python","node","custom"]).optional(),
  format:z.enum(["node-test","marker","build","ctest","python-unittest"]), marker:z.string().trim().min(1).max(150).optional(),
  entry:entrySchema.optional(),
  inputs:paths.default([]), remote:z.boolean().default(false), required:z.boolean().default(true),
}).strict().refine(v => v.format !== "marker" || !!v.marker, "自定义检查需要明确的成功标志")
  .refine(v=>!v.entry || (v.format==="node-test" ? !!v.entry.caseName : v.format==="marker" && !v.entry.expectedFailure),
    "入口测试需指定唯一用例名，预期失败限 Node 断言");
const limit=z.number().int().min(0).max(10000000).optional();
const quality=z.object({
  mode:z.enum(["warn","block"]), maxNewFiles:limit,maxAdded:limit,maxComplexity:limit,maxInterfaces:limit,
  planned:z.array(line).max(128).default([])
}).strict();
const review=z.object({
  port:z.number().int().min(1).max(65535),model:line,timeoutSeconds:z.number().int().min(1).max(600).default(60),
}).strict();
export const TeamRole=z.enum(["planning","exploration","architecture","development","testing","review","research","experiment","acceptance"]);
const capacity=z.number().int().min(1).max(10000000);
const team=z.object({
  cpu:capacity,memoryMiB:capacity,gpus:z.array(keySchema).max(64),parallel:capacity.max(32),maxCalls:capacity.max(128),
  roles:z.record(TeamRole,keySchema),
  models:z.array(z.object({id:keySchema,adapter:z.string().max(600).refine(p=>path.isAbsolute(p) && p.endsWith(".mjs")),
    sha256:z.string().regex(/^[0-9a-f]{64}$/),timeoutSeconds:capacity.max(86400).default(300)}).strict()).min(1).max(32)
}).strict().refine(v=>new Set(v.models.map(m=>m.id)).size===v.models.length,"模型标识不可重复");
export const HarnessPolicySchema = z.object({
  enabled:z.boolean().default(false),
  callers:z.array(z.string().regex(/^[a-zA-Z0-9._:@-]{1,120}$/)).max(64).default([]),
  read:paths.default([]), write:paths.default([]),
  checks:z.array(check).max(20).default([]),
  autonomy:z.object({maxLevel:z.number().int().min(0).max(3),switchModels:z.array(keySchema).max(32).default([])}).strict().nullable().optional(),
  workspace:z.boolean().optional(),
  experience:z.boolean().optional(),
  team:team.nullable().optional(),
  research:z.object({
    runner:check.refine(c=>c.format==="marker" && !c.remote && !c.entry,"实验程序仅允许本机固定参数和完整行标记"),
    costPerPhase:z.number().int().nonnegative().max(1000000000)
  }).strict().nullable().optional(),
  codeIndex:z.object({git:z.string().max(600).refine(p=>path.isAbsolute(p) && /^git(?:\.exe)?$/i.test(path.basename(p))).optional()}).strict().nullable().optional(),
  quality:quality.nullable().optional(),review:review.nullable().optional(),
  shareMemory:z.boolean().default(false), shareRelay:z.boolean().default(false),
  saveFailures:z.boolean().optional(),
  approvalMinutes:z.number().int().min(1).max(10080).default(1440),
  skills:z.array(keySchema).max(20).default([]),
  disabledSkills:z.array(keySchema).max(20).optional(),
  budget:z.object({
    maxJobs:int(1000,10), maxReworks:int(100,2), maxRepeatFailures:int(10,2),
    maxToolCalls:int(100000,200), maxVerifications:int(1000,12),
    maxTokens:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    maxExecutionMinutes:z.number().int().positive().max(525600).nullable().default(null),
    maxReviews:int(10,1),
  }).strict().default({}),
}).strict().superRefine((p,ctx) => {
  if (new Set(p.checks.map(c => c.id)).size !== p.checks.length) ctx.addIssue({code:"custom",message:"检查 ID 不可重复"});
  if (p.write.some(v => !within(p.read,v))) ctx.addIssue({code:"custom",message:"可申请修改的范围必须包含在可读范围内"});
  if (p.enabled && !p.read.length) ctx.addIssue({code:"custom",message:"启用前请选择可读范围"});
});

export function projectFolder(dir, project) {
  // A registration, not just a display ID, owns the records. Removing a
  // project and registering another with the same ID does not revive grants.
  const key = digest([project.id, normalizeComparePath(project.realRootDir), project.registrationId ?? project.createdAt]);
  return path.join(dir, "harness", key);
}
export const workspaceLedger=dir=>path.join(dir,"workspace-references.json");
export function policyFile(dir, project) {
  return path.join(projectFolder(dir, project), "policy.json");
}
export async function readPolicy(dir, project) {
  return HarnessPolicySchema.parse(await readJSON(policyFile(dir,project),{}));
}
export async function configureHarness(dir, projectId, options, expectedVersion) {
  const {project} = await new ProjectRegistry(dir).resolve(projectId);
  const file = policyFile(dir,project);
  return withLock(file, async () => {
    const current = await readPolicy(dir, project);
    if (expectedVersion && digest(current) !== expectedVersion) throw Error("项目设置已变化，请重新读取");
    const policy = HarnessPolicySchema.parse({...current,...options});
    if (policy.enabled && policy.write.length && !project.allowedSandboxes.includes("workspace-write")) {
      throw Error("当前注册项目仅允许只读，请先在本机明确授权 workspace-write");
    }
    for (const check of [...policy.checks,...(policy.research?[policy.research.runner]:[])]) {
      if (!policy.enabled) break;
      const exe = await fs.realpath(check.executable).catch(err=>{
        throw Error(check.id+(["EPERM","EACCES"].includes(err.code)?" 检查程序权限不足":" 缺少已配置工具链或程序"));
      });
      if (isPathInside(project.realRootDir,exe) || !(await fs.stat(exe)).isFile() || /\.(?:cmd|bat|ps1)$/i.test(exe)) {
        throw Error("请选择项目外的受信任检查程序");
      }
    }
    if ((current.workspace || policy.workspace) && digest(current)!==digest(policy)) {
      // A disable/enable cycle must never revive a previous sharing approval.
      return withLock(workspaceLedger(dir),async()=>{
        await atomicJSON(path.join(projectFolder(dir,project),"workspace-epoch.json"),randomUUID());
        await atomicJSON(file,policy);
        return policy;
      });
    }
    await atomicJSON(file,policy);
    return policy;
  });
}

export function denied(reason = "当前项目或调用方未获授权") {
  return Object.assign(new Error(reason), {code:"FORBIDDEN"});
}
export async function projectScope(service,project,policy) {
  const folder = projectFolder(service.dir,project);
  const nested = (await service.projects.list())
    .filter(p=>p.id!==project.id && isPathInside(project.realRootDir,p.realRootDir))
    .map(p=>normalizeComparePath(p.realRootDir)).sort();
  // Local cross-project consent has its own epoch. Toggling it must not
  // change file versions or invalidate existing single-project orders.
  const {workspace,...filePolicy}=policy;
  const revision = digest([folder,filePolicy,project.allowedSandboxes,project.allowedCallers,
    project.allowCrossEntryRead,project.markerFile,project.expectedMarkerText,nested]);
  return {folder,revision,nested};
}
export async function accessProject(service, principal, projectId, {writable = false} = {}) {
  if (!principal?.id || !principal.allowedProjects?.some(p => p === projectId || p === "*")) throw denied();
  const {project,cwd} = await service.projects.resolve(projectId, {callerId:principal.id,
    requiredSandbox:writable ? "workspace-write" : "read-only"}).catch(() => {throw denied();});
  const policy = await readPolicy(service.dir,project);
  if (!policy.enabled || !policy.callers.includes(principal.id) || (writable && !policy.write.length)) throw denied();
  const {folder,revision,nested} = await projectScope(service,project,policy);
  return {project, root:cwd, policy, folder, revision, nested, service, principal,
    async recheck() {
      const current = await accessProject(service,principal,projectId,{writable});
      if (current.revision !== revision) throw denied("项目版本或授权已变化，请重新核对");
    }};
}

export async function harnessCapabilities(service, principal) {
  const ids = new Set();
  for (const project of await service.projects.list()) {
    if (!principal.allowedProjects?.some(p => p === project.id || p === "*")) continue;
    const access = await accessProject(service,principal,project.id).catch(() => null);
    if (!access) continue;
    ids.add("read");
    if (access.policy.codeIndex) ids.add("index");
    if (access.policy.write.length && project.allowedSandboxes.includes("workspace-write")) {
      ids.add("change");
      if (access.policy.checks.some(c => c.remote)) ids.add("verify");
    }
    if (access.policy.shareMemory) ids.add("memory");
  }
  return ids;
}
