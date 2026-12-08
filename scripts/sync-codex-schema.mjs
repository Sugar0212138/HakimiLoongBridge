import { execFileSync } from "node:child_process";
import path from "node:path";
import { discover, resolveExecutable } from "../src/backend/capabilities.mjs";
import { detectProtocolDrift, generateProtocolIndex } from "../src/backend/codex-protocol.mjs";

async function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== "--ts" || !args[1].trim())) {
    throw new Error("Usage: npm run sync:codex-schema -- [--ts <outDir>]");
  }
  const binary = await discover("codex");
  if (!binary) throw new Error("Codex executable not found");
  const { command, prefixArgs } = await resolveExecutable(binary);
  const generate = argv => execFileSync(command, [...prefixArgs, ...argv], {
    stdio: "inherit", windowsHide: true, timeout: 30000,
  });
  const index = await generateProtocolIndex(binary, { run: (_binary, argv) => generate(argv) });
  console.log(`Codex RPC methods: ${Object.keys(index.methods).length}`);
  console.table(Object.entries(index.capabilities).map(([capability, supported]) => ({ capability, supported })));
  console.log("Protocol drift", JSON.stringify(detectProtocolDrift(index), null, 2));
  if (args.length) generate(["app-server", "generate-ts", "--out", path.resolve(args[1])]);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
