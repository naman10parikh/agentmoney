/**
 * The daily report covers the whole day: a second run on the same day must not overwrite the first one's spend.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CostTracker } from "../src/tracker.js";
import { logCall, logUnpriced, writeMarkdownReport, writeReport } from "../src/logger.js";

describe("the daily report", () => {
  const home = process.cwd();
  beforeEach(() => process.chdir(mkdtempSync(join(tmpdir(), "agentmoney-report-"))));
  afterEach(() => process.chdir(home));

  /** One proxy run: a fresh tracker, one logged call, then the reports it writes when it stops. */
  function run(sessionId: string, inputTokens: number): { cost: number; tracker: CostTracker } {
    const tracker = new CostTracker();
    tracker.startSession(sessionId);
    const call = tracker.recordCall({ model: "a-model-nobody-priced", inputTokens, outputTokens: 0 });
    logCall(call);
    return { cost: call.totalCost, tracker };
  }

  it("keeps the spend of an earlier run on the same day", () => {
    const first = run("morning", 1_000_000);
    writeReport(first.tracker);
    const second = run("afternoon", 10_000);
    const path = writeReport(second.tracker);

    const report = JSON.parse(readFileSync(path, "utf8")) as {
      totalCost: number;
      totalCalls: number;
      sessions: Array<{ id: string }>;
    };
    expect(report.totalCalls).toBe(2); // each run's own logged calls are counted once
    expect(report.totalCost).toBeCloseTo(first.cost + second.cost, 10);
    expect(report.sessions.map((s) => s.id)).toEqual(["morning", "afternoon"]);
    expect(readFileSync(writeMarkdownReport(second.tracker), "utf8")).toContain("| Total calls | 2 |");
  });

  it("still says what an earlier run could not price", () => {
    logUnpriced("/v1/chat/completions", "morning");
    const path = writeReport(run("afternoon", 10_000).tracker);
    expect(readFileSync(path, "utf8")).toContain("Other runs on this day: 1 reply carried no token count");
  });
});
