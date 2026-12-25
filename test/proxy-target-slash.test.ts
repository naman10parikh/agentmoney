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

describe("proxy: target address", () => {
  it("asks for the same path when the target ends in a slash", async () => {
    const paths: string[] = [];
    const upstream = await listen((req, res) => {
      paths.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const proxy = await listen(
      createProxy(new CostTracker(), `${upstream}/`, 0) as unknown as http.RequestListener,
    );

    await (await fetch(`${proxy}/v1/messages?beta=true`, { method: "POST", body: "{}" })).text();

    expect(paths).toEqual(["/v1/messages?beta=true"]);
  });
});
