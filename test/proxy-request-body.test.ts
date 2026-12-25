/** The proxy must hand the provider the same bytes the app sent, whatever their type. */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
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

describe("request bodies through the proxy", () => {
  let upstream: { url: string; close: () => void };
  let proxy: { url: string; close: () => void };
  let got = Buffer.alloc(0);
  let gotHeaders: http.IncomingHttpHeaders = {};

  beforeAll(async () => {
    upstream = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        got = Buffer.concat(chunks);
        gotHeaders = req.headers;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });
    });
    proxy = await startServer(createProxy(new CostTracker(), upstream.url, 0) as unknown as http.RequestListener);
  });

  afterAll(() => {
    proxy.close();
    upstream.close();
  });

  /** Send the body; with no Content-Length, `write` then `end` makes Node send it in chunks. */
  function post(body: Buffer, headers: Record<string, string | number>): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(`${proxy.url}/v1/files`, { method: "POST", headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      });
      req.on("error", reject);
      req.write(body);
      req.end();
    });
  }

  const upload = Buffer.concat([
    Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\n\r\n'),
    Buffer.from([0x00, 0xff, 0x89, 0x0a]),
    Buffer.from("\r\n--x--\r\n"),
  ]);

  it("forwards a multipart upload byte for byte", async () => {
    const type = "multipart/form-data; boundary=x";
    expect(await post(upload, { "Content-Type": type, "Content-Length": upload.length })).toBe(200);
    expect(gotHeaders["content-type"]).toBe(type);
    expect(got.equals(upload)).toBe(true);
  });

  it("forwards a binary body sent in chunks", async () => {
    expect(await post(upload, { "Content-Type": "application/octet-stream" })).toBe(200);
    expect(got.equals(upload)).toBe(true);
  });

  it("does not label an unzipped body as gzip", async () => {
    const json = Buffer.from('{"a": 1}');
    const zipped = gzipSync(json);
    expect(
      await post(zipped, {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Content-Length": zipped.length,
      }),
    ).toBe(200);
    expect(gotHeaders["content-encoding"]).toBeUndefined();
    expect(got.equals(json)).toBe(true);
  });
});
