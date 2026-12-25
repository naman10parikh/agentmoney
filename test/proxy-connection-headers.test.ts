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

describe("proxy: connection headers", () => {
  it("forwards a request that says Expect: 100-continue, as curl does for a large body", async () => {
    let received = "";
    const upstream = await listen((req, res) => {
      req.on("data", (chunk: Buffer) => { received += chunk.toString(); });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });
    });
    const proxy = await listen(
      createProxy(new CostTracker(), upstream, 0) as unknown as http.RequestListener,
    );

    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        `${proxy}/v1/messages`,
        { method: "POST", headers: { "Content-Type": "application/json", Expect: "100-continue" } },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.end('{"large":true}');
    });

    expect(status).toBe(200);
    expect(received).toBe('{"large":true}');
  });
});
