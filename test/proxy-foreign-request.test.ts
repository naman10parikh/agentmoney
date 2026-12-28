/** The proxy serves the programs of this machine and its own page: no other website, and no other computer. */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { connect, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProxy } from "../src/proxy.js";
import { CostTracker } from "../src/tracker.js";

type Headers = Record<string, string>;
const seen: string[] = [];
const servers: http.Server[] = [];
let port = 0;

async function listen(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  const provider = await listen((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end("{}");
  });
  const proxy = createProxy(new CostTracker(), `http://127.0.0.1:${provider}`, 0);
  port = await listen(proxy as unknown as http.RequestListener);
});
afterAll(() => {
  for (const server of servers) server.close();
});

/** http.request sends Host and Origin as written; fetch would not. */
function send(method: string, path: string, headers: Headers): Promise<http.IncomingMessage> {
  return new Promise((done, fail) => {
    const all = { host: `localhost:${port}`, ...headers };
    http.request({ host: "127.0.0.1", port, method, path, headers: all }, (res) => done(res.resume())).on("error", fail).end();
  });
}

describe("proxy: who may use it", () => {
  it("refuses another website's requests before they reach the provider", async () => {
    const foreign: Headers[] = [
      { host: `evil.example:${port}` }, // a website that points its own name at this machine
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: "http://localhost:3000" }, // a page on another port of this machine
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ];
    for (const headers of foreign) {
      for (const call of ["GET /costs", "GET /health", "GET /v1/models", "POST /v1/messages", "OPTIONS /v1/messages", "POST /dashboard"]) {
        const [method, path] = call.split(" ");
        expect((await send(method, path, headers)).statusCode, `${call} ${JSON.stringify(headers)}`).toBe(403);
      }
      const page = await send("GET", "/dashboard", headers);
      expect(page.statusCode, JSON.stringify(headers)).toBe(headers.host ? 403 : 200); // a link may open the page
    }
    expect(seen).toEqual([]);
  });

  it("serves programs and its own page, and lets no website read a reply", async () => {
    const own = { origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" };
    const local: Headers[] = [{}, own, { "sec-fetch-site": "none" }, { host: "127.0.0.1" }, { host: `[::1]:${port}` }];
    for (const headers of local) {
      const reply = await send("POST", "/v1/messages", headers);
      expect(reply.statusCode, JSON.stringify(headers)).toBe(200);
      expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
      expect((await send("GET", "/costs", headers)).statusCode, JSON.stringify(headers)).toBe(200);
    }
    expect(seen).toHaveLength(local.length);
  });

  it("cannot be reached at this machine's address on the network", async () => {
    const spare = http.createServer().listen(0, "127.0.0.1");
    await once(spare, "listening");
    const free = (spare.address() as AddressInfo).port;
    spare.close();
    await once(spare, "close");

    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const cli = ["--import", tsx, resolve("src/index.ts"), "proxy", "--port", String(free), "--target", "http://127.0.0.1:9"];
    const cwd = mkdtempSync(join(tmpdir(), "agentmoney-listen-"));
    const proxy = spawn(process.execPath, cli, { cwd, stdio: ["ignore", "pipe", "inherit"] });
    const opens = (host: string): Promise<boolean> =>
      new Promise((done) => {
        const socket = connect(free, host, () => {
          socket.destroy();
          done(true);
        });
        socket.on("error", () => done(false));
      });
    try {
      for await (const chunk of proxy.stdout) if (String(chunk).includes("running")) break;
      expect(await opens("127.0.0.1")).toBe(true);
      const outside = Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter((a) => !a.internal && a.family === "IPv4");
      for (const { address } of outside) expect(await opens(address), address).toBe(false);
    } finally {
      proxy.kill("SIGKILL");
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20_000);
});
