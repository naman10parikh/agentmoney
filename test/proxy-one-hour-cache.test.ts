import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { calculateCost, listModels } from "../src/pricing.js";
import { createProxy } from "../src/proxy.js";
import { CostTracker } from "../src/tracker.js";

const servers: http.Server[] = [];

function listen(handler: http.RequestListener): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    );
  });
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

describe("proxy: one-hour cache writes", () => {
  it("charges a one-hour cache write twice the input rate and a five-minute one the table rate", async () => {
    const model = listModels()[0];
    const upstream = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_1",
          model,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 3_000_000,
            cache_creation: {
              ephemeral_5m_input_tokens: 1_000_000,
              ephemeral_1h_input_tokens: 2_000_000,
            },
          },
        }),
      );
    });
    const tracker = new CostTracker();
    const proxy = await listen(createProxy(tracker, upstream, 0) as unknown as http.RequestListener);

    await (await fetch(`${proxy}/v1/messages`, { method: "POST", body: "{}" })).text();

    const inputRate = calculateCost(model, 1_000_000, 0).inputCost;
    const fiveMinuteRate = calculateCost(model, 0, 0, 0, 1_000_000).cacheCost;
    expect(tracker.getTotalCost()).toBeCloseTo(fiveMinuteRate + 2 * inputRate * 2, 9);
    expect(tracker.getCurrentSession()!.calls[0].cacheWriteTokens).toBe(3_000_000);
  });
});
