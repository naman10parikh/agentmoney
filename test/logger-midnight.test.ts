/**
 * A run that passes midnight: each day's report holds that day's calls and no others.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CostTracker } from "../src/tracker.js";
import { logCall, reportDates, writeMarkdownReport, writeReport } from "../src/logger.js";

interface Report {
  date: string;
  totalCost: number;
  totalCalls: number;
}

describe("the daily report of a run that passes midnight", () => {
  const home = process.cwd();
  beforeEach(() => {
    process.chdir(mkdtempSync(join(tmpdir(), "agentmoney-midnight-")));
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    process.chdir(home);
  });

  it("counts each call on the day it was made", () => {
    const tracker = new CostTracker();
    vi.setSystemTime(new Date("2026-12-24T23:50:00Z"));
    tracker.startSession("overnight");
    expect(reportDates(tracker)).toEqual(["2026-12-24"]); // no calls yet: today
    const before = tracker.recordCall({ model: "a-model-nobody-priced", inputTokens: 1_000_000, outputTokens: 0 });
    logCall(before);
    vi.setSystemTime(new Date("2026-12-25T00:10:00Z"));
    // Stopped now, the run must not leave a newer $0 report for the budget gate to read.
    expect(reportDates(tracker)).toEqual(["2026-12-24"]);
    const after = tracker.recordCall({ model: "a-model-nobody-priced", inputTokens: 10_000, outputTokens: 0 });
    logCall(after);

    const today = JSON.parse(readFileSync(writeReport(tracker), "utf8")) as Report;
    expect(today).toMatchObject({ date: "2026-12-25", totalCalls: 1 });
    expect(today.totalCost).toBeCloseTo(after.totalCost, 10);
    expect(readFileSync(writeMarkdownReport(tracker), "utf8")).toContain("| Total calls | 1 |");

    // The proxy writes a report for each of these days when it stops.
    expect(reportDates(tracker)).toEqual(["2026-12-24", "2026-12-25"]);
    const yesterday = JSON.parse(readFileSync(writeReport(tracker, "2026-12-24"), "utf8")) as Report;
    expect(yesterday).toMatchObject({ date: "2026-12-24", totalCalls: 1 });
    expect(yesterday.totalCost).toBeCloseTo(before.totalCost, 10);
  });
});
