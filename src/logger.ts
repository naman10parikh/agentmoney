import { writeFileSync, appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { CostTracker } from "./tracker.js";
import type { ApiCall } from "./types.js";

const LOG_DIR = ".agentmoney";

function ensureLogDir(): void {
  if (!existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true });
  }
}

export function logCall(call: ApiCall): void {
  ensureLogDir();
  const line = JSON.stringify(call) + "\n";
  appendFileSync(`${LOG_DIR}/calls.jsonl`, line);
}

// The report is the day's, not the run's: add the calls that other runs logged on this date, so a second run on the
// same day does not overwrite the first one's spend.
function withOtherRuns(current: CostTracker, date: string): CostTracker {
  const logPath = `${LOG_DIR}/calls.jsonl`;
  if (!existsSync(logPath)) return current;
  const own = new Set(current.getAllSessions().map((s) => s.id));
  const day = new CostTracker();
  for (const line of readFileSync(logPath, "utf8").split("\n")) {
    let call: ApiCall;
    try {
      call = JSON.parse(line) as ApiCall;
    } catch {
      continue; // a blank or cut line should not hide the rest
    }
    if (!call?.timestamp?.startsWith(date) || typeof call.totalCost !== "number" || own.has(call.sessionId)) continue;
    let session = day.getAllSessions().find((s) => s.id === call.sessionId);
    if (!session) {
      session = day.startSession(call.sessionId);
      session.startedAt = call.timestamp;
    }
    session.calls.push(call);
    session.totalCost += call.totalCost;
    session.totalInputTokens += call.inputTokens;
    session.totalOutputTokens += call.outputTokens;
    session.totalCacheTokens += call.cacheReadTokens + call.cacheWriteTokens;
  }
  day.getAllSessions().push(...current.getAllSessions());
  return day;
}

export function writeReport(current: CostTracker): string {
  ensureLogDir();
  const date = new Date().toISOString().slice(0, 10);
  const tracker = withOtherRuns(current, date);
  const filename = `${LOG_DIR}/report-${date}.json`;

  const report = {
    date,
    generatedAt: new Date().toISOString(),
    totalCost: tracker.getTotalCost(),
    totalCalls: tracker.getTotalCalls(),
    costByModel: tracker.getCostByModel(),
    costByProvider: tracker.getCostByProvider(),
    sessions: tracker.getAllSessions().map((s) => ({
      id: s.id,
      startedAt: s.startedAt,
      totalCost: s.totalCost,
      callCount: s.calls.length,
      inputTokens: s.totalInputTokens,
      outputTokens: s.totalOutputTokens,
    })),
  };

  writeFileSync(filename, JSON.stringify(report, null, 2));
  return filename;
}

export function writeMarkdownReport(current: CostTracker): string {
  ensureLogDir();
  const date = new Date().toISOString().slice(0, 10);
  const tracker = withOtherRuns(current, date);
  const filename = `${LOG_DIR}/report-${date}.md`;
  const byModel = tracker.getCostByModel();

  let md = `# agentmoney report — ${date}\n\n`;
  md += `| Metric | Value |\n|--------|-------|\n`;
  md += `| Total cost | $${tracker.getTotalCost().toFixed(4)} |\n`;
  md += `| Total calls | ${tracker.getTotalCalls()} |\n`;
  md += `| Sessions | ${tracker.getAllSessions().length} |\n\n`;

  md += `## By model\n\n`;
  md += `| Model | Calls | Cost | Tokens |\n|-------|-------|------|--------|\n`;
  for (const [model, stats] of Object.entries(byModel)) {
    md += `| ${model} | ${stats.calls} | $${stats.cost.toFixed(4)} | ${stats.tokens.toLocaleString()} |\n`;
  }

  writeFileSync(filename, md);
  return filename;
}
