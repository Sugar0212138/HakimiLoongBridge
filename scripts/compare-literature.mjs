import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { dataDirectory, isMain, readJSON } from "../src/backend/storage.mjs";

// A response may include both text and structuredContent, or a base64 original page.
// Count the serialized tool result exactly as the MCP handler recorded it.
export async function compareLiterature(dir, baselineId, packetId, attachedPdf) {
  const { jobs } = await readJSON(path.join(dir, "service-jobs.json"), { jobs: [] });
  const [baseline, packet] = [baselineId, packetId].map(id => jobs.find(j => j.jobId === id));
  for (const job of [baseline, packet]) {
    if (job?.source !== "gemini-web" || job.status !== "succeeded" || !job.evidencePacket || !job.paperVersion) {
      throw new Error("Both IDs must identify completed Gemini web literature jobs");
    }
  }
  if (!baseline.literature?.full_paper_baseline || packet.literature?.full_paper_baseline ||
      baseline.paperVersion !== packet.paperVersion || baseline.projectId !== packet.projectId ||
      baseline.goal !== packet.goal || baseline.model !== packet.model ||
      baseline.reasoningEffort !== packet.reasoningEffort) {
    throw new Error("Expected full-paper and packet runs of the same question, project, PDF version and Codex settings");
  }
  let attachedBytes = null;
  if (attachedPdf) {
    const hash = createHash("sha256");
    attachedBytes = 0;
    for await (const chunk of createReadStream(attachedPdf)) { hash.update(chunk); attachedBytes += chunk.length; }
    if (hash.digest("hex") !== baseline.paperVersion) throw new Error("Gemini attachment differs from the PDF read by Codex");
  }
  const stats = new Map([baseline, packet].map(j => [j.jobId, {
    job_id: j.jobId, inspected_pages: j.evidencePages, execution_count: j.executionCount,
    codex_input_tokens: j.codexInputTokens ?? null,
    successful_tool_result_bytes: 0, result_packets: 0, supplementary_page_reads: 0, successful_tool_calls: 0,
  }]));
  const audits = createReadStream(path.join(dir, "remote-audit.jsonl"), { encoding: "utf8" });
  try {
    for await (const line of createInterface({ input: audits, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      const row = stats.get(event.jobId);
      if (!row || event.status !== "ok" || event.method !== "MCP") continue;
      row.successful_tool_calls++;
      if (event.detail === "evidence:reread") row.supplementary_page_reads++;
      if (event.detail === "evidence:packet") row.result_packets++;
      if (!Number.isSafeInteger(event.payloadBytes)) row.successful_tool_result_bytes = null;
      else if (row.successful_tool_result_bytes !== null) row.successful_tool_result_bytes += event.payloadBytes;
    }
  } finally { audits.destroy(); }
  if ([...stats.values()].some(row => !row.result_packets)) throw new Error("Each arm needs a recorded evidence packet fetch");
  return { paper_sha256: baseline.paperVersion, project: baseline.projectId, question: baseline.goal,
    baseline: { ...stats.get(baselineId), user_confirmed_attachment_bytes: attachedBytes },
    packet: stats.get(packetId) };
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      baseline: { type: "string" }, packet: { type: "string" },
      "data-dir": { type: "string" }, "attached-pdf": { type: "string" },
    } });
    if (!values.baseline || !values.packet) throw new Error("Required: --baseline <job_id> --packet <job_id>");
    const result = await compareLiterature(dataDirectory(), values.baseline, values.packet, values["attached-pdf"]);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
