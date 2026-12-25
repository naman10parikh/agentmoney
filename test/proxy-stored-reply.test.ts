import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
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

describe("proxy: reading a stored reply back", () => {
  it("prices one call once, and a background reply on its first finished read", async () => {
    const usage = { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } };
    const upstream = await listen((req, res) => {
      const background = req.url!.includes("background");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: background ? "resp_background" : "resp_1",
          model: "test-model",
          usage: background && req.method === "POST" ? null : usage,
        }),
      );
    });
    const tracker = new CostTracker();
    const proxy = await listen(createProxy(tracker, upstream, 0) as unknown as http.RequestListener);
    const call = async (method: string, path: string): Promise<void> => {
      await (await fetch(`${proxy}${path}`, { method, body: method === "POST" ? "{}" : undefined })).text();
    };

    await call("POST", "/v1/responses");
    await call("GET", "/v1/responses/resp_1");
    await call("GET", "/v1/responses/resp_1");
    expect(tracker.getTotalCalls()).toBe(1);

    await call("POST", "/v1/responses?background");
    expect(tracker.getTotalCalls()).toBe(1);
    await call("GET", "/v1/responses/background");
    await call("GET", "/v1/responses/background");
    expect(tracker.getTotalCalls()).toBe(2);
  });
});
