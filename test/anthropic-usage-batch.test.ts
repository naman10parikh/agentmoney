/** `agentmoney usage` prices Batch API tokens at half the rate. A local stand-in answers; no key or network is needed. */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { fetchAnthropicUsage } from "../src/anthropic-usage.js";

// Like the real API: one row per tier when the request groups by service_tier, else one row with the tiers added up.
const server = http.createServer((req, res) => {
  const row = (service_tier: string | null, tokens: number) => ({
    model: "usage-test-model",
    service_tier,
    uncached_input_tokens: tokens,
    output_tokens: 0,
  });
  const results = (req.url ?? "").includes("group_by[]=service_tier")
    ? [row("standard", 1_000_000), row("batch", 1_000_000)]
    : [row(null, 2_000_000)];
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      data: [{ starting_at: "2026-10-01T00:00:00Z", ending_at: "2026-10-02T00:00:00Z", results }],
      has_more: false,
      next_page: null,
    }),
  );
});

afterAll(() => {
  server.close();
});

describe("agentmoney usage with the Batch API", () => {
  it("charges batch tokens half the rate and keeps one entry per model", async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const before = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const [day] = await fetchAnthropicUsage("sk-ant-" + "admin01-test", 1);
      // An unlisted model is priced at $3 per million in: $3.00 standard + $1.50 batch.
      expect(day.totalCost).toBeCloseTo(4.5, 8);
      expect(day.totalInputTokens).toBe(2_000_000);
      expect(day.byModel["usage-test-model"].tokens).toBe(2_000_000);
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = before;
    }
  });
});
