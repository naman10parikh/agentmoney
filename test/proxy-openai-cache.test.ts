/** OpenAI counts cached tokens inside the prompt count, so the proxy must not charge them twice. */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect } from "vitest";
import { calculateCost, detectProvider, listModels } from "../src/pricing.js";
import { createProxy } from "../src/proxy.js";
import { CostTracker } from "../src/tracker.js";

function startServer(handler: http.RequestListener): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

/** Send one call through the real proxy to an upstream that answers with this usage block. */
async function record(model: string, usage: unknown) {
  const upstream = await startServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ model, usage }));
  });
  const tracker = new CostTracker();
  const proxy = await startServer(createProxy(tracker, upstream.url, 0) as unknown as http.RequestListener);
  try {
    const res = await fetch(`${proxy.url}/v1/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    await res.text();
  } finally {
    proxy.close();
    upstream.close();
  }
  return tracker.getCurrentSession()!.calls[0]!;
}

// Any listed OpenAI model whose cache rate is below its input rate.
const model = listModels().find(
  (m) =>
    detectProvider(m) === "openai" &&
    calculateCost(m, 0, 0, 1_000_000).cacheCost < calculateCost(m, 1_000_000, 0).inputCost,
)!;
const expected = calculateCost(model, 2_000, 100, 8_000).totalCost;

describe("OpenAI cached tokens through the proxy", () => {
  it("charges a chat reply's cached tokens once, at the cache rate", async () => {
    const call = await record(model, {
      prompt_tokens: 10_000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 8_000 },
    });
    expect(call.inputTokens).toBe(2_000);
    expect(call.cacheReadTokens).toBe(8_000);
    expect(call.totalCost).toBeCloseTo(expected, 10);
  });

  it("does the same for a Responses API reply", async () => {
    const call = await record(model, {
      input_tokens: 10_000,
      output_tokens: 100,
      input_tokens_details: { cached_tokens: 8_000 },
    });
    expect(call.outputTokens).toBe(100);
    expect(call.totalCost).toBeCloseTo(expected, 10);
  });

  it("keeps charging an unknown model for its whole prompt", async () => {
    const call = await record("a-model-nobody-priced", {
      prompt_tokens: 10_000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 8_000 },
    });
    expect(call.totalCost).toBeCloseTo(calculateCost("a-model-nobody-priced", 10_000, 100).totalCost, 10);
  });
});
