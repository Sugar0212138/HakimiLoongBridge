import {execFile} from "node:child_process";
import {promisify} from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import {normalizeComparePath} from "./project-registry.mjs";
import {oid} from "./board-code-protocol.mjs";
import {digest} from "./harness-profile.mjs";

const exec=promisify(execFile);
export async function git(root,args,{codes=[0],env={},network=false}={}) {
  const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  const flags=["-c","core.fsmonitor=false","-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),
    "-c","submodule.recurse=false","-c","credential.interactive=false","-c","protocol.ext.allow=never"];
  const options={cwd:root,shell:false,windowsHide:true,timeout:network?16000:10000,maxBuffer:2097152,
    env:{...clean,LC_ALL:"C",GIT_OPTIONAL_LOCKS:"0",GIT_NO_LAZY_FETCH:"1",GIT_NO_REPLACE_OBJECTS:"1",
      GIT_TERMINAL_PROMPT:"0",GIT_ALLOW_PROTOCOL:network?"file:https:ssh":"",...env}};
  try {
    const {stdout}=await exec("git",[...flags,...args],options);
    return {code:0,out:stdout};
  } catch(e) {
    if(e.code==="ENOENT") throw Error("未找到 Git 或登记目录，请核对本机安装");
    if(codes.includes(e.code)) return {code:e.code,out:e.stdout};
    throw Error(network?"Git 远端操作未确认，请先核对远端分支和本机登录":"Git 核对失败，请检查仓库、权限、版本和文件数量");
  }
}
export const value=async(root,args,options)=>(await git(root,args,options)).out.trim();
export async function hasCommit(root,hash) {
  const v=await git(root,["rev-parse","--verify","--quiet",oid.parse(hash)+"^{commit}"],{codes:[0,1]});
  return v.code===0 && v.out.trim()===hash && (await git(root,["cat-file","-t",hash],{codes:[0,1,128]})).out.trim()==="commit";
}

// No parent repository discovery, remote discovery or optional index writes.
// The local directory and its Git metadata identity never leave the device.
export async function inspectGit(root,baseline) {
  const metadata=await fs.lstat(path.join(root,".git")).catch(()=>null);
  if(!metadata || !(metadata.isFile()||metadata.isDirectory())) throw Error("当前登记目录不是 Git 工作区根目录");
  const top=await value(root,["rev-parse","--show-toplevel"]);
  if(normalizeComparePath(await fs.realpath(top))!==normalizeComparePath(await fs.realpath(root)))
    throw Error("请登记实际仓库根目录");
  const dir=await fs.realpath(await value(root,["rev-parse","--absolute-git-dir"]));
  const stat=await fs.stat(dir,{bigint:true});
  const identity=digest([dir,String(stat.dev),String(stat.ino),String(stat.birthtimeNs)]);
  const head=await value(root,["rev-parse","--verify","--quiet","HEAD^{commit}"],{codes:[0,1]});
  if(!oid.safeParse(head).success) throw Error("空仓库或 HEAD 不可读，请先准备基线提交");
  const localBranch=await value(root,["symbolic-ref","--short","-q","HEAD"],{codes:[0,1]});
  const shallow=await value(root,["rev-parse","--is-shallow-repository"])==="true";
  const status=(await git(root,["status","--porcelain=v1","-z","--no-renames","--ignore-submodules=all","--untracked-files=normal"])).out;
  const available=!baseline || await hasCommit(root,baseline);
  if(await value(root,["rev-parse","HEAD"])!==head) throw Error("读取期间 HEAD 已变化，请重新检查");
  return {head,branch:localBranch||null,dirty:!!status,shallow,available,identity,changes:digest(status)};
}
