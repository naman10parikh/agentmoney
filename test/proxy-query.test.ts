/** The proxy must pass the query string on: it carries paging cursors and filters. */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect } from "vitest";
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

describe("query strings through the proxy", () => {
  it("reach the provider unchanged", async () => {
    const seen: Array<string | undefined> = [];
    const upstream = await startServer((req, res) => {
      seen.push(req.url);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const proxy = await startServer(
      createProxy(new CostTracker(), upstream.url, 0) as unknown as http.RequestListener,
    );
    try {
      await (await fetch(`${proxy.url}/v1/models?limit=2&after_id=a%2Fb`)).text();
      await (await fetch(`${proxy.url}/v1/models`)).text();
    } finally {
      proxy.close();
      upstream.close();
    }
    expect(seen).toEqual(["/v1/models?limit=2&after_id=a%2Fb", "/v1/models"]);
  });

  it.each(["no-scheme.example", "http://bob:made-up-login@127.0.0.1:9"])(
    "stay out of the error when fetch refuses the target %s, and so does its login",
    async (target) => {
      const proxy = await startServer(createProxy(new CostTracker(), target, 0) as unknown as http.RequestListener);
      try {
        const res = await fetch(`${proxy.url}/v1/models?key=made-up-value`);
        expect(res.status).toBe(502);
        expect(await res.text()).not.toContain("made-up");
      } finally {
        proxy.close();
      }
    },
  );
});
