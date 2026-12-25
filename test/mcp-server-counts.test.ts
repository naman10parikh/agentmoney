/**
 * cost_query must refuse a token count that is not a number of 0 or more, never answer it with a null or negative cost.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const TSX = createRequire(import.meta.url).resolve("tsx/cli");
const SERVER = fileURLToPath(new URL("../src/mcp-server.ts", import.meta.url));

interface Reply {
  id: number;
  result?: { content: Array<{ text: string }> };
  error?: { code: number };
}

function costQuery(calls: Array<Record<string, unknown>>): Reply[] {
  const input = calls
    .map((args, id) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "cost_query", arguments: { model: "a-model-nobody-priced", ...args } },
      }),
    )
    .join("\n");
  const out = execFileSync(process.execPath, [TSX, SERVER], { input: input + "\n", encoding: "utf8" });
  return out.trim().split("\n").map((line) => JSON.parse(line) as Reply);
}

describe("cost_query token counts", () => {
  it("refuses text, null and negative counts, and still prices plain numbers", () => {
    const bad = [
      { input_tokens: "5,000", output_tokens: 1000 },
      { input_tokens: null, output_tokens: 1000 },
      { input_tokens: 5000, output_tokens: -1000 },
      { input_tokens: 5000, output_tokens: 1000, cache_read_tokens: "3k" },
    ];
    const replies = costQuery([...bad, { input_tokens: 5000, output_tokens: 1000 }]);
    for (const reply of replies.slice(0, bad.length)) {
      expect(reply.result).toBeUndefined();
      expect(reply.error?.code).toBe(-32602);
    }
    const good = JSON.parse(replies[bad.length].result!.content[0].text) as { totalCost: number };
    expect(good.totalCost).toBeCloseTo(0.03, 10);
  }, 30_000);
});
