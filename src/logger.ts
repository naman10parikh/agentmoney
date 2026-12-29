import { writeFileSync, appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { CostTracker } from "./tracker.js";
import type { ApiCall, Session } from "./types.js";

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

/** A reply that could not be priced. Logged too, so a later run on the same day and the session-start hook still say so. */
export function logUnpriced(endpoint: string, sessionId: string): void {
  ensureLogDir();
  const line = JSON.stringify({ timestamp: new Date().toISOString(), endpoint, sessionId, unpriced: true }) + "\n";
  appendFileSync(`${LOG_DIR}/calls.jsonl`, line);
}

/** Whether the proxy logged a real call on this UTC date. */
export function hasLoggedCalls(date: string): boolean {
  const logPath = `${LOG_DIR}/calls.jsonl`;
  return existsSync(logPath) && readFileSync(logPath, "utf8").includes(`"timestamp":"${date}`);
}

const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * The UTC dates a run needs a report for: every day it made a call on (a run can pass midnight), or today if it made
 * none. A $0 report for a day with no calls would be the newest one, and the budget gate reads only the newest.
 */
export function reportDates(tracker: CostTracker): string[] {
  const dates = tracker.getAllSessions().flatMap((s) => s.calls.map((c) => c.timestamp.slice(0, 10)));
  return dates.length > 0 ? [...new Set(dates)].sort() : [today()];
}

function addCall(session: Session, call: ApiCall): void {
  session.calls.push(call);
  session.totalCost += call.totalCost;
  session.totalInputTokens += call.inputTokens;
  session.totalOutputTokens += call.outputTokens;
  session.totalCacheTokens += call.cacheReadTokens + call.cacheWriteTokens;
}

// The report is the day's, not the run's: add the calls that other runs logged on this date, so a second run on the
// same day does not overwrite the first one's spend.
function withOtherRuns(current: CostTracker, date: string): CostTracker {
  const logPath = `${LOG_DIR}/calls.jsonl`;
  const logged = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const own = new Set(current.getAllSessions().map((s) => s.id));
  const day = new CostTracker();
  for (const line of logged.split("\n")) {
    let call: ApiCall & { unpriced?: boolean };
    try {
      call = JSON.parse(line) as ApiCall & { unpriced?: boolean };
    } catch {
      continue; // a blank or cut line should not hide the rest
    }
    if (!call?.timestamp?.startsWith(date) || own.has(call.sessionId)) continue;
    if (call.unpriced) day.recordUnpriced(call.endpoint);
    if (typeof call.totalCost !== "number") continue;
    let session = day.getAllSessions().find((s) => s.id === call.sessionId);
    if (!session) {
      session = day.startSession(call.sessionId);
      session.startedAt = call.timestamp;
    }
    addCall(session, call);
  }
  // This run's own calls count on the day they were made, too.
  for (const mine of current.getAllSessions()) {
    const calls = mine.calls.filter((c) => c.timestamp.startsWith(date));
    if (calls.length === 0 && mine.calls.length > 0) continue;
    const session = day.startSession(mine.id);
    session.startedAt = mine.startedAt.startsWith(date) ? mine.startedAt : (calls[0]?.timestamp ?? mine.startedAt);
    for (const call of calls) addCall(session, call);
  }
  return day;
}

// What this run knows (alerts, replies it could not price) and the notes for every model of the day.
const dayWarnings = (current: CostTracker, day: CostTracker): string[] => [
  ...new Set([
    ...current.getWarnings(),
    ...day.getWarnings().map((w) => (w.includes("carried no token count") ? `Other runs on this day: ${w}` : w)),
  ]),
];

export function writeReport(current: CostTracker, date = today()): string {
  ensureLogDir();
  const tracker = withOtherRuns(current, date);
  const filename = `${LOG_DIR}/report-${date}.json`;

  const report = {
    date,
    generatedAt: new Date().toISOString(),
    totalCost: tracker.getTotalCost(),
    totalCalls: tracker.getTotalCalls(),
    warnings: dayWarnings(current, tracker),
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

export function writeMarkdownReport(current: CostTracker, date = today()): string {
  ensureLogDir();
  const tracker = withOtherRuns(current, date);
  const filename = `${LOG_DIR}/report-${date}.md`;
  const byModel = tracker.getCostByModel();

  let md = `# agentmoney report — ${date}\n\n`;
  md += `| Metric | Value |\n|--------|-------|\n`;
  md += `| Total cost | $${tracker.getTotalCost().toFixed(4)} |\n`;
  md += `| Total calls | ${tracker.getTotalCalls()} |\n`;
  md += `| Sessions | ${tracker.getAllSessions().length} |\n\n`;
  for (const warning of dayWarnings(current, tracker)) md += `> **Warning:** ${warning}\n\n`;

  md += `## By model\n\n`;
  md += `| Model | Calls | Cost | Tokens |\n|-------|-------|------|--------|\n`;
  for (const [model, stats] of Object.entries(byModel)) {
    md += `| ${model} | ${stats.calls} | $${stats.cost.toFixed(4)} | ${stats.tokens.toLocaleString()} |\n`;
  }

  writeFileSync(filename, md);
  return filename;
}
