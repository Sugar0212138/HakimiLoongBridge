import os from "node:os";
import path from "node:path";
import { accessSync, constants } from "node:fs";

// The Electron executable has been renamed and is not a Node CLI. macOS
// Finder and Linux app menus also need not inherit an interactive shell PATH.
export function configurePackage(resources, env=process.env, home=os.homedir()) {
  const bin=path.join(resources,"bin");
  const node=path.join(bin,"node");
  accessSync(node,constants.X_OK);
  env.CODEX_BRIDGE_NODE=node;
  env.PATH=[...new Set([bin,...(env.PATH||"").split(":"),
    "/opt/homebrew/bin","/usr/local/bin","/usr/bin","/bin",path.join(home,".local/bin"),
    path.join(home,".npm-global/bin")].filter(p=>p.startsWith("/")))].join(":");
  env.ACBRIDGE_UNIX_CHANNEL="1";
}
