/** A reply that is not text (audio, a downloaded file) must reach the app byte for byte. */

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

describe("binary replies through the proxy", () => {
  it("arrive unchanged", async () => {
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x80, 0x0a]);
    const upstream = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": audio.length });
      res.end(audio);
    });
    const proxy = await startServer(
      createProxy(new CostTracker(), upstream.url, 0) as unknown as http.RequestListener,
    );
    try {
      const res = await fetch(`${proxy.url}/v1/files/f1/content`);
      const body = Buffer.from(await res.arrayBuffer());
      expect(res.headers.get("content-type")).toBe("audio/mpeg");
      expect(body.toString("hex")).toBe(audio.toString("hex"));
    } finally {
      proxy.close();
      upstream.close();
    }
  });
});
