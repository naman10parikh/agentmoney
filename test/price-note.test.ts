/**
 * A price that is not the model's own listed rate must say so wherever it is shown: on every command, on the proxy's
 * screens, in the call log and the reports, in the session hook, in the budget gate and in the MCP server. An unknown
 * model's cache tokens cost $0 here, so without a word a long session can look free.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fetchAnthropicUsage, printUsageReport } from "../src/anthropic-usage.js";
import { renderDashboard } from "../src/dashboard.js";
import { logCall, writeMarkdownReport, writeReport } from "../src/logger.js";
import { printDashboard, printSummary } from "../src/reporter.js";
import { CostTracker } from "../src/tracker.js";

vi.mock("../src/sandbox-runner.js", () => ({
  runPricingInSandbox: async () => ({ sandboxId: "stand-in", bootMs: 1, runMs: 1, exitCode: 0, totalCost: 0 }),
  priceOnHost: () => 0,
}));

const ROOT = resolve(".");
const TSX = createRequire(import.meta.url).resolve("tsx/cli");
const { argv } = process;
let folder = "";
let said = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "agentmoney-note-"));
  process.chdir(folder); // the log and the reports go to the folder a command runs in
  said = "";
  vi.spyOn(console, "clear").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation((line: unknown = "") => void (said += `${String(line)}\n`));
});
afterEach(() => {
  process.argv = argv;
  process.chdir(ROOT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** What a command prints, run inside this test. */
async function command(...args: string[]): Promise<string> {
  said = "";
  process.argv = ["node", "agentmoney", ...args];
  vi.resetModules();
  await import("../src/index.js");
  await vi.waitFor(() => expect(said).toMatch(/Total:|Estimated:|Host check:|hostTotal|totalCost/));
  return said;
}

/** What a script of this repository prints when it runs in the folder of the test. */
const script = (path: string): string => {
  const run = spawnSync(process.execPath, [join(ROOT, path)], { cwd: folder, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: folder } });
  return run.stdout + run.stderr;
};

// The second name is close to a listed one, claude-opus-4, but is another model.
describe.each([
  ["a-model-nobody-priced", "Unknown model"],
  ["claude-opus-4-99", "priced at the rate of claude-opus-4,"],
])("the price of %s", (model, note) => {
  it("comes with a note on the command line", async () => {
    const tokens = ["-i", "0", "-o", "0", "--cache-read", "9000000"];
    expect(await command("calc", "-m", model, ...tokens)).toContain(note);
    const json = JSON.parse(await command("calc", "-m", model, ...tokens, "--json")) as { note: string };
    expect(json.note).toContain(note);
    expect(await command("estimate", "-m", model, "-c", "3")).toContain(note);

    const calls = join(folder, "calls.json");
    writeFileSync(calls, JSON.stringify([{ model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 9_000_000 }]));
    expect(await command("sandbox-run", "--file", calls)).toContain(note);
    expect(await command("sandbox-run", "--file", calls, "--json")).toContain(note);
  });

  it("comes with a note on the proxy's screens, in its log and reports, in the hook and in the budget gate", () => {
    const tracker = new CostTracker();
    logCall(tracker.recordCall({ model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 9_000_000 }));
    printDashboard(tracker);
    expect(said).toContain(note);
    said = "";
    printSummary(tracker);
    expect(said).toContain(note);
    expect(renderDashboard(tracker)).toContain(note);
    expect(readFileSync(".agentmoney/calls.jsonl", "utf8")).toContain(note);
    expect(readFileSync(writeReport(tracker), "utf8")).toContain(note);
    expect(readFileSync(writeMarkdownReport(tracker), "utf8")).toContain(note);
    expect(script("hooks/spend-summary.mjs")).toContain(`not at a listed rate: ${model}`);
    expect(script("scripts/cost-watch.mjs")).toContain(note);
  });

  it("comes with a note in the usage report", async () => {
    const results = [{ model, cache_read_input_tokens: 9_000_000 }];
    const page = { data: [{ starting_at: "2026-10-01T00:00:00Z", ending_at: "2026-10-02T00:00:00Z", results }], has_more: false };
    vi.stubGlobal("fetch", async () => Response.json(page));
    const days = await fetchAnthropicUsage("made-up-key", 1);
    expect(JSON.stringify(days)).toContain(note);
    printUsageReport(days);
    expect(said).toContain(note);
  });
});

it("a listed model, dated or with a provider's prefix, gets no note", async () => {
  for (const model of ["claude-opus-4-6", "claude-sonnet-4-6-20260301", "openai/gpt-4o"]) {
    expect(await command("calc", "-m", model, "-i", "1", "-o", "1", "--json")).not.toContain("note");
    const tracker = new CostTracker();
    tracker.recordCall({ model, inputTokens: 1, outputTokens: 1 });
    said = "";
    printSummary(tracker);
    expect(said + renderDashboard(tracker)).not.toMatch(/Unknown model|Not in the rate table/);
  }
});

it("cost_query says that an unknown model's cache reads count as $0", () => {
  const params = { name: "cost_query", arguments: { model: "a-model-nobody-priced", input_tokens: 0, output_tokens: 0, cache_read_tokens: 9_000_000 } };
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
  const run = spawnSync(process.execPath, [TSX, join(ROOT, "src/mcp-server.ts")], { input: `${input}\n`, encoding: "utf8" });
  const reply = JSON.parse(run.stdout) as { result: { content: Array<{ text: string }> } };
  const { note, totalCost } = JSON.parse(reply.result.content[0].text) as { note: string; totalCost: number };
  expect(totalCost).toBe(0);
  expect(note).toContain("cache reads");
}, 30_000);
