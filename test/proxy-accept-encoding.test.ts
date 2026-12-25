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

describe("proxy: reply compression", () => {
  it("does not ask the provider for a coding only the app can unpack", async () => {
    const reply = JSON.stringify({
      id: "msg_1",
      model: "test-model",
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    const upstream = await listen((req, res) => {
      if (String(req.headers["accept-encoding"]).includes("zstd")) {
        // Stands in for a zstd body: bytes that are not JSON.
        res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "zstd" });
        res.end(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(reply);
    });
    const tracker = new CostTracker();
    const proxy = await listen(createProxy(tracker, upstream, 0) as unknown as http.RequestListener);

    const res = await fetch(`${proxy}/v1/messages`, {
      method: "POST",
      headers: { "accept-encoding": "gzip, deflate, br, zstd" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(reply);
    expect(tracker.getTotalCalls()).toBe(1);
  });
});
