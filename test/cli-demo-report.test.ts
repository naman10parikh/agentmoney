/** The demo's simulated spend must never go into a daily report of real calls. */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CostTracker } from "../src/tracker.js";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

describe("agentmoney demo", () => {
  it("leaves the day's report alone when real calls were logged today", () => {
    const cwd = mkdtempSync(join(tmpdir(), "agentmoney-demo-"));
    mkdirSync(join(cwd, ".agentmoney"));
    const call = new CostTracker().recordCall({ model: "a-model-nobody-priced", inputTokens: 1_000_000, outputTokens: 0 });
    writeFileSync(join(cwd, ".agentmoney", "calls.jsonl"), JSON.stringify(call) + "\n");
    const report = join(cwd, ".agentmoney", `report-${call.timestamp.slice(0, 10)}.json`);
    const real = JSON.stringify({ totalCost: call.totalCost, totalCalls: 1 });
    writeFileSync(report, real);

    const run = spawnSync(process.execPath, ["--import", TSX, resolve("src/index.ts"), "demo"], { cwd, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(readFileSync(report, "utf8")).toBe(real);
  }, 30_000);
});
