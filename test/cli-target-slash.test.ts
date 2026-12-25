/** A proxy target that ends with a slash must still reach the path the app asked for. */

import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

function listen(server: http.Server): Promise<number> {
  return new Promise((done, fail) => {
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port));
  });
}

describe("proxy --target", () => {
  it("forwards to the asked path when the target ends with a slash", async () => {
    const seen: Array<string | undefined> = [];
    const upstream = http.createServer((req, res) => {
      seen.push(req.url);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const upstreamPort = await listen(upstream);
    // Borrow a free port for the proxy, which prints only the port it was given.
    const spare = http.createServer();
    const port = await listen(spare);
    await new Promise((done) => spare.close(done));

    const proxy = spawn(
      process.execPath,
      ["--import", TSX, resolve("src/index.ts"), "proxy", "--port", String(port), "--target", `http://127.0.0.1:${upstreamPort}/`],
      { cwd: mkdtempSync(join(tmpdir(), "agentmoney-target-")), stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((done, fail) => {
        let out = "";
        proxy.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString();
          if (out.includes("running")) done();
        });
        proxy.on("exit", () => fail(new Error("the proxy stopped before it was ready")));
      });
      await (await fetch(`http://localhost:${port}/v1/models`)).text();
    } finally {
      proxy.kill("SIGKILL");
      upstream.close();
    }
    expect(seen).toEqual(["/v1/models"]);
  }, 20_000);
});
