import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("proxy: a streamed reply the app cancels", () => {
  it("closes the provider's stream and still prices what arrived", async () => {
    let providerClosed = false;
    let held: http.ServerResponse | undefined;
    const upstream = await listen((_req, res) => {
      held = res;
      res.on("close", () => { providerClosed = true; });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // The first event only: the rest of the reply never ends by itself.
      res.write(
        'data: {"type":"message_start","message":{"id":"msg_1","model":"test-model","usage":{"input_tokens":20,"output_tokens":1}}}\n\n',
      );
    });
    const tracker = new CostTracker();
    const proxy = await listen(createProxy(tracker, upstream, 0) as unknown as http.RequestListener);

    await new Promise<void>((resolve) => {
      const req = http.request(`${proxy}/v1/messages`, { method: "POST" }, (res) => {
        res.on("error", () => {}); // the app hangs up on purpose
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => {});
      req.end("{}");
    });

    try {
      await vi.waitFor(() => expect(providerClosed).toBe(true), { timeout: 2000 });
      await vi.waitFor(() => expect(tracker.getTotalCalls()).toBe(1), { timeout: 2000 });
      expect(tracker.getCurrentSession()!.calls[0].inputTokens).toBe(20);
    } finally {
      held?.end();
    }
  });
});
