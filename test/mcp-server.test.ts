/**
 * cost_query must say when a rate is only a near match. This runs the real MCP server from source over stdio
 * (no build, no network) and reads what it answers for listed, dated, prefixed, newer and unknown model names.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

interface CostAnswer {
  model: string;
  known: boolean;
  matchedModel: string | null;
  totalCost: number;
  note: string;
}

const TSX = createRequire(import.meta.url).resolve("tsx/cli");
const SERVER = fileURLToPath(new URL("../src/mcp-server.ts", import.meta.url));

/** Price one million input tokens on each model, in one server run. */
function costQuery(models: string[]): CostAnswer[] {
  const input = models
    .map((model, id) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "cost_query", arguments: { model, input_tokens: 1_000_000, output_tokens: 0 } },
      }),
    )
    .join("\n");
  const out = execFileSync(process.execPath, [TSX, SERVER], { input: input + "\n", encoding: "utf8" });
  return out
    .trim()
    .split("\n")
    .map((line) => {
      const reply = JSON.parse(line) as { result: { content: Array<{ text: string }> } };
      return JSON.parse(reply.result.content[0].text) as CostAnswer;
    });
}

it("sends a long answer whole before it leaves", () => {
  const method = "y".repeat(200_000);
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method }) + "\n";
  const out = execFileSync(process.execPath, [TSX, SERVER], { input, encoding: "utf8" });
  expect(JSON.parse(out)).toMatchObject({ id: 1, error: { message: `Method not found: ${method}` } });
}, 30_000);

describe("cost_query", () => {
  it("calls a match exact only when the name is a listed model", () => {
    const exact: Array<[string, string]> = [
      ["claude-sonnet-4-6", "claude-sonnet-4-6"],
      ["claude-sonnet-4-6-20260301", "claude-sonnet-4-6"],
      ["anthropic/claude-haiku-4-5-20251001", "claude-haiku-4-5"],
      ["us.anthropic.claude-opus-4-20250514-v1:0", "claude-opus-4"],
      ["gpt-4o-2024-08-06", "gpt-4o"],
    ];
    const near: Array<[string, string]> = [
      ["claude-opus-4-8", "claude-opus-4"],
      ["anthropic/claude-opus-4-8-20260901", "claude-opus-4"],
      ["gpt-4.5", "gpt-4"],
    ];
    const names = [...exact, ...near].map(([model]) => model);
    const answers = costQuery([...names, "a-model-nobody-priced"]);
    expect(answers).toHaveLength(names.length + 1);

    exact.forEach(([model, key], i) => {
      expect(answers[i]).toMatchObject({ model, known: true, matchedModel: key, note: "Exact pricing match." });
    });
    near.forEach(([model, key], i) => {
      const answer = answers[exact.length + i];
      expect(answer).toMatchObject({ model, known: false, matchedModel: key });
      expect(answer.note).toContain(`priced at the rate of ${key},`);
    });

    // The rate itself does not change: a near match still takes the closest listed rate.
    expect(answers[exact.length].totalCost).toBe(15);
    const unknown = answers[answers.length - 1];
    expect(unknown).toMatchObject({ known: false, matchedModel: null, totalCost: 3 });
    expect(unknown.note).toContain("Unknown model");
  }, 30_000);
});
