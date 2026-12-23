#!/usr/bin/env node
/**
 * Controllable fake Codex CLI process for deterministic subprocess testing on Windows & POSIX.
 * Supports:
 *   --version
 *   --help / exec --help / exec resume --help / app-server --help / resume --help / queue --help
 *   exec [--json] [-o <file>] [--sandbox <sb>] [--cd <dir>] [--model <m>] [-c <k=v>...] -- -
 *   exec resume [...] -- <thread_id> -
 *
 * Behavior can be controlled via FAKE_CODEX_* environment variables (test-only harness):
 *   FAKE_CODEX_VERSION        Version string (default: "codex-cli 0.0.0-fake")
 *   FAKE_CODEX_THREAD_ID      Thread/session ID to emit (default: resume id or "fake-thread-001")
 *   FAKE_CODEX_DELAY_MS       Delay before completion in ms (default: 0)
 *   FAKE_CODEX_CHUNKS         Number of segmented log events to emit (default: 2)
 *   FAKE_CODEX_EXIT_CODE      Process exit code (default: 0)
 *   FAKE_CODEX_HANG_MS        If > 0, hang for this long (simulating timeout / cancellation)
 *   FAKE_CODEX_RESPONSE       Custom final agent message (supports {{PROMPT}}, {{CWD}}, {{MODEL}}, {{THREAD_ID}})
 *   FAKE_CODEX_LEAK_SECRET    Optional fake secret string injected into output to verify redaction
 *   FAKE_CODEX_COUNTER_FILE   Append one JSON line per real invocation to prove exact execution count
 *   FAKE_CODEX_SPAWN_CHILD    If "1", spawns a sleeping child process to test Windows process-tree kill
 *   FAKE_CODEX_READ_FILE      Relative file path inside --cd to read and echo its first line (read-only smoke)
 *   FAKE_CODEX_RUN_TEST_CMD   Simulated test command event text (e.g. "npm test")
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (argv.includes("--version")) {
  process.stdout.write((process.env.FAKE_CODEX_VERSION || "codex-cli 0.0.0-fake") + "\n");
  process.exit(0);
}

if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
  const cmd = argv.filter((a) => !a.startsWith("-")).join(" ");
  if (cmd === "exec" || cmd === "exec resume") {
    process.stdout.write(
      `Usage: codex ${cmd} [OPTIONS]\n` +
        "  --json\n  -o, --output-last-message <FILE>\n  --sandbox <MODE>\n  --cd <DIR>\n" +
        "  -c, --config <KEY=VALUE>\n  --skip-git-repo-check\n  --model <MODEL>\n"
    );
  } else if (cmd === "app-server") {
    process.stdout.write("Usage: codex app-server --listen stdio:// --config <KEY=VALUE>\n");
  } else if (cmd === "resume") {
    process.stdout.write("Usage: codex resume --include-non-interactive --cd <DIR> --sandbox <MODE>\n");
  } else if (cmd === "queue") {
    process.stdout.write("Usage: codex queue --thread <ID> --message <TEXT> --resume\n");
  } else {
    process.stdout.write(
      "Usage: codex [COMMAND]\nCommands: exec, app-server, resume, queue\n" +
        "Options: --config, --model, --sandbox, --cd\n"
    );
  }
  process.exit(0);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseExecInvocation(args) {
  const isResume = args[0] === "exec" && args[1] === "resume";
  let outFile = null;
  let sandbox = null;
  let cd = process.cwd();
  let model = "";
  const configs = [];
  const positionals = [];
  let afterDoubleDash = false;

  for (let i = isResume ? 2 : 1; i < args.length; i++) {
    const a = args[i];
    if (!afterDoubleDash && a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash) {
      positionals.push(a);
      continue;
    }
    if (a === "-o" && i + 1 < args.length) {
      outFile = args[++i];
    } else if (a === "--sandbox" && i + 1 < args.length) {
      sandbox = args[++i];
    } else if (a === "--cd" && i + 1 < args.length) {
      cd = args[++i];
    } else if (a === "--model" && i + 1 < args.length) {
      model = args[++i];
    } else if ((a === "-c" || a === "--config") && i + 1 < args.length) {
      configs.push(args[++i]);
    }
  }

  let resumeThreadId = null;
  if (isResume && positionals.length >= 2) {
    resumeThreadId = positionals[0];
  }
  return { isResume, outFile, sandbox, cd, model, configs, positionals, resumeThreadId };
}

async function main() {
  if (argv[0] !== "exec") {
    process.stderr.write(`Fake codex unsupported subcommand: ${argv.join(" ")}\n`);
    process.exit(2);
  }

  const parsed = parseExecInvocation(argv);
  const prompt = await readStdin();
  const threadId = parsed.resumeThreadId || process.env.FAKE_CODEX_THREAD_ID || `fake-thread-${process.pid}`;

  if (process.env.FAKE_CODEX_COUNTER_FILE) {
    const rec = {
      ts: new Date().toISOString(),
      pid: process.pid,
      isResume: parsed.isResume,
      resumeThreadId: parsed.resumeThreadId,
      threadId,
      sandbox: parsed.sandbox,
      cd: parsed.cd,
      model: parsed.model,
      promptLength: prompt.length,
    };
    await fsp.mkdir(path.dirname(process.env.FAKE_CODEX_COUNTER_FILE), { recursive: true });
    await fsp.appendFile(process.env.FAKE_CODEX_COUNTER_FILE, JSON.stringify(rec) + "\n", "utf8");
  }

  let spawnedChild = null;
  if (process.env.FAKE_CODEX_SPAWN_CHILD === "1") {
    spawnedChild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (process.env.FAKE_CODEX_CHILD_PID_FILE && spawnedChild.pid) {
      fs.writeFileSync(process.env.FAKE_CODEX_CHILD_PID_FILE, String(spawnedChild.pid), "utf8");
    }
  }

  emit({ type: "thread.started", thread_id: threadId });

  const chunks = Math.max(1, Number(process.env.FAKE_CODEX_CHUNKS || 2));
  const delayMs = Math.max(0, Number(process.env.FAKE_CODEX_DELAY_MS || 0));
  const hangMs = Math.max(0, Number(process.env.FAKE_CODEX_HANG_MS || 0));

  for (let i = 1; i <= chunks; i++) {
    emit({
      type: "item.completed",
      item: {
        type: i === 1 ? "reasoning" : "command_execution",
        text: `chunk-${i}/${chunks} for ${threadId}`,
        ...(i > 1 ? { command: process.env.FAKE_CODEX_RUN_TEST_CMD || `echo step-${i}` } : {}),
      },
    });
    if (delayMs > 0) await sleep(Math.ceil(delayMs / chunks));
  }

  if (hangMs > 0) {
    await sleep(hangMs);
  }

  const exitCode = Number(process.env.FAKE_CODEX_EXIT_CODE || 0);
  if (exitCode !== 0) {
    emit({ type: "turn.failed", error: { message: `Fake codex forced failure (exit ${exitCode})` } });
    if (spawnedChild?.pid) {
      try { spawnedChild.kill("SIGKILL"); } catch {}
    }
    process.exit(exitCode);
  }

  let fileExcerpt = "";
  const readRel = process.env.FAKE_CODEX_READ_FILE;
  if (readRel) {
    const full = path.resolve(parsed.cd, readRel);
    if (fs.existsSync(full)) {
      fileExcerpt = fs.readFileSync(full, "utf8").split(/\r?\n/)[0].trim();
    }
  }

  const template =
    process.env.FAKE_CODEX_RESPONSE ||
    `FAKE_OK thread=${threadId} sandbox=${parsed.sandbox} model=${parsed.model || "default"} prompt_len=${prompt.length}` +
      (fileExcerpt ? ` excerpt=${fileExcerpt}` : "");

  let finalText = template
    .replaceAll("{{PROMPT}}", prompt.trim().slice(0, 120))
    .replaceAll("{{CWD}}", parsed.cd)
    .replaceAll("{{MODEL}}", parsed.model || "default")
    .replaceAll("{{THREAD_ID}}", threadId);

  if (process.env.FAKE_CODEX_LEAK_SECRET) {
    finalText += `\nDEBUG_SECRET=${process.env.FAKE_CODEX_LEAK_SECRET}\nDEBUG_URL=https://alice:topsecretpass@example.com/private\nDEBUG_PATH=${parsed.cd}`;
  }

  emit({
    type: "item.completed",
    item: { type: "agent_message", text: finalText },
  });
  emit({
    type: "turn.completed",
    usage: { input_tokens: 120, cached_input_tokens: 20, output_tokens: 45, total_tokens: 165 },
  });

  if (parsed.outFile) {
    await fsp.mkdir(path.dirname(parsed.outFile), { recursive: true });
    await fsp.writeFile(parsed.outFile, finalText, "utf8");
  }

  if (spawnedChild?.pid) {
    try { spawnedChild.kill("SIGKILL"); } catch {}
  }
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write((err?.stack || String(err)) + "\n");
  process.exit(1);
});
