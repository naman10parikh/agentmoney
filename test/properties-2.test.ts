/** More rules for any input, each tried on 1,000 made from a fixed seed. A failure prints its input. No key or network. */

import { readFileSync } from "node:fs";
import http from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderDashboard } from "../src/dashboard.js";
import { calculateCost, listModels, matchModel } from "../src/pricing.js";
import { createProxy } from "../src/proxy.js";
import { printDashboard, printSummary } from "../src/reporter.js";
import { CostTracker } from "../src/tracker.js";

const RUNS = 1_000;
let seed = 0;
const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647; // a small seeded generator
const int = (max: number): number => Math.floor(random() * (max + 1));
const pick = <T>(...list: T[]): T => list[int(list.length - 1)];
const holds = (ok: boolean, input: unknown): void => void (ok || expect.fail(JSON.stringify(input)));
const modelName = (): string =>
  pick("", "openai/", "us.anthropic.") + pick(...listModels(), "gpt-9", "constructor", "модель 🤖", "") + pick("", "", "-20260301", "-9");

/** Send one request through the proxy without a socket, and give back what the app would get. */
const send = (proxy: http.RequestListener, method: string, url: string): Promise<string> =>
  new Promise((done) => {
    const req = Object.assign(new http.IncomingMessage(new Socket()), { method, url, headers: { host: "localhost" } });
    proxy(req, Object.assign(new http.ServerResponse(req), { end: (body?: unknown) => done(String(body)) }));
  });

let printed = "";
/** Every screen a person can look at, each as it stands: the terminal keeps nothing from before its last refresh. */
async function screens(tracker: CostTracker, proxy: http.RequestListener): Promise<Record<string, string>> {
  printed = "";
  printDashboard(tracker);
  const terminal = printed;
  printed = "";
  printSummary(tracker);
  const web = renderDashboard(tracker).replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  return { terminal, summary: printed, web, costs: await send(proxy, "GET", "/costs"), health: await send(proxy, "GET", "/health") };
}

const proxyFor = (tracker: CostTracker): http.RequestListener =>
  createProxy(tracker, "http://provider.invalid", 0) as unknown as http.RequestListener;

beforeEach(() => {
  seed = 4;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "clear").mockImplementation(() => void (printed = ""));
  vi.spyOn(console, "log").mockImplementation((line: unknown = "") => void (printed += `${String(line)}\n`));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("every screen says so while the cost is over the alert, and marks each price that is not a listed one", async () => {
  for (let i = 0; i < RUNS; i++) {
    const threshold = pick(0, 0.01, 0.05, 0.5, int(500) / 100);
    const tracker = new CostTracker([{ type: "session", threshold, action: "warn" }]);
    const proxy = proxyFor(tracker);
    const calls = Array.from({ length: int(3) }, () => ({ model: modelName(), inputTokens: int(9_000), outputTokens: pick(0, int(9_000)) }));
    for (const call of calls) tracker.recordCall({ ...call, cacheReadTokens: pick(0, int(1e5)) });
    const cost = tracker.getTotalCost();
    for (const [screen, text] of Object.entries(await screens(tracker, proxy))) {
      const over = text.includes(`exceeded $${threshold} threshold`);
      holds(over === (cost > 0 && cost >= threshold), { screen, threshold, cost, calls });
      for (const { model } of calls) {
        const match = matchModel(model);
        const note = match ? `priced at the rate of ${match.key},` : "Unknown model";
        holds(match?.exact || text.includes(note), { screen, model, note, calls });
      }
    }
  }
}, 30_000);

const ERROR = { error: { type: "overloaded_error" } };
/** A provider's reply: what it holds, whether each count in it can be read, and what it costs then. */
function reply() {
  const model = modelName();
  const [input, output] = [int(9_000), int(9_000)];
  const count = (n: number): unknown => pick(n, n, String(n)); // some gateways send numbers as text
  const names = pick(["input_tokens", "output_tokens"], ["prompt_tokens", "completion_tokens"]);
  const usage: Record<string, unknown> = { [names[0]]: count(input), [names[1]]: count(output) };
  const cost = calculateCost(model, input, output).totalCost;
  const kind = pick("whole", "whole", "damaged", "none", "seconds", "gemini", "bytes", "refused");
  if (kind === "damaged") usage[pick(...names)] = pick<unknown>("n/a", "1,200", " ", -5, {}, [7], true);
  const bodies: Record<string, unknown> = {
    none: { id: `r${int(1e9)}`, model, choices: [] }, // for one, a stream that was not asked to include its usage
    seconds: { text: "hello", usage: { type: "duration", seconds: 9 } },
    gemini: { candidates: [], usageMetadata: { promptTokenCount: input, candidatesTokenCount: output } },
    refused: ERROR,
  };
  const json = JSON.stringify(bodies[kind] ?? { id: `r${int(1e9)}`, model, usage });
  const streamed = kind !== "bytes" && kind !== "refused" && random() < 0.4;
  const text = kind === "bytes" ? "\u{0}audio" : streamed ? `data: ${json}\n\ndata: [DONE]\n\n` : json;
  const headers = { "content-type": streamed ? "text/event-stream" : kind === "bytes" ? "audio/mpeg" : "application/json" };
  return { kind, text, status: kind === "refused" ? pick(400, 429, 529) : 200, headers, cost };
}

it("a reply is priced from counts that can be read, or every screen says that it is not in the total", async () => {
  let answer = reply();
  vi.stubGlobal("fetch", async () => new Response(answer.text, { status: answer.status, headers: answer.headers }));
  const tracker = new CostTracker();
  const proxy = proxyFor(tracker);
  let [total, unpriced] = [0, 0];
  for (let i = 0; i < RUNS; i++) {
    answer = reply();
    const before = tracker.getTotalCost();
    await send(proxy, "POST", pick("/v1/messages", "/v1/chat/completions", "/v1beta/models/gemini-2.0-flash:generateContent"));
    total += answer.kind === "whole" ? answer.cost : 0;
    unpriced += answer.kind === "whole" || answer.kind === "refused" ? 0 : 1;
    const now = tracker.getTotalCost();
    holds(now >= before && Math.abs(now - total) < 1e-6, { answer, before, now, expected: total }); // false for NaN, too
    if (i > 20 && i % 50 > 0) continue; // the screens get slower with every call
    for (const [screen, text] of Object.entries(await screens(tracker, proxy))) {
      const said = Number(/(\d+) (reply|replies) carried no token count/.exec(text)?.[1] ?? 0);
      holds(said === unpriced, { screen, answer, said, unpriced });
    }
  }
}, 30_000);

it("counting tokens is free and a background reply is priced when it is read, so neither is named as not priced", async () => {
  let body: unknown;
  vi.stubGlobal("fetch", async () => Response.json(body));
  const tracker = new CostTracker();
  const proxy = proxyFor(tracker);
  body = { input_tokens: 12 };
  await send(proxy, "POST", "/v1/messages/count_tokens?beta=true");
  body = { id: "resp_1", model: "gpt-4o", status: "queued", usage: null };
  await send(proxy, "POST", "/v1/responses");
  body = { id: "resp_1", model: "gpt-4o", status: "completed", usage: { input_tokens: 1_000_000, output_tokens: 0, input_tokens_details: {} } };
  await send(proxy, "GET", "/v1/responses/resp_1");
  expect(tracker.getTotalCost()).toBeCloseTo(2.5, 10);
  expect(await send(proxy, "GET", "/costs")).not.toContain("carried no token count");
});

it("a job without usage, counts that are all 0 and a stream that is cut off are named as not priced", async () => {
  const start = { type: "message_start", message: { id: "m", model: "claude-opus-4-6", usage: { input_tokens: 25, output_tokens: 1 } } };
  for (const [text, type] of [
    [JSON.stringify({ id: "video_1", model: "sora-2", status: "queued" }), "application/json"],
    [JSON.stringify({ id: "c1", model: "gpt-4o", usage: { prompt_tokens: 0, completion_tokens: 0 } }), "application/json"],
    [`data: ${JSON.stringify(start)}\n\n`, "text/event-stream"],
  ]) {
    vi.stubGlobal("fetch", async () => new Response(text, { headers: { "content-type": type } }));
    const proxy = proxyFor(new CostTracker());
    await send(proxy, "POST", "/v1/messages");
    expect(await send(proxy, "GET", "/costs")).toContain("1 reply carried no token count");
  }
});

it("the budget gate passes only a total that is within the budget that was typed", () => {
  // The gate is a script, so it runs here as a function whose files, arguments and exit are stand-ins.
  const source = readFileSync("scripts/cost-watch.mjs", "utf8").replace(/^(#!|import ).*$/gm, "");
  const gate = new Function("existsSync", "readdirSync", "readFileSync", "join", "process", "console", source);
  const exit = (): never => { throw new Error("stopped"); };
  for (let i = 0; i < RUNS; i++) {
    const [amount, budget] = pick<[string, number]>(
      ["0.50", 0.5], ["1.00", 1], ["2", 2], [".25", 0.25], ["0,50", NaN], ["1,000", NaN], ["$5", NaN], ["5k", NaN], ["-1", NaN], ["0", NaN], ["", NaN],
    );
    const [words, limit] = pick<[string[], number]>(
      [["--budget", amount], budget], [[`--budget=${amount}`], budget], [["--budget"], NaN], [[amount], NaN], [["--budget", amount, "2"], NaN], [[], 1],
    );
    const totalCost = pick<unknown>(0, int(300) / 100, int(300) / 100, int(300) / 100, null, undefined, "0.4");
    const report = JSON.stringify({ totalCost, totalCalls: 1, costByModel: {} });
    const argv = ["node", "cost-watch.mjs", ...words];
    let passed = true;
    try {
      gate(() => true, () => ["report-2026-12-28.json"], () => report, () => "report", { argv, exit }, { log() {}, error() {} });
    } catch (err) {
      passed = false;
      if ((err as Error).message !== "stopped") throw err;
    }
    holds(passed === (typeof totalCost === "number" && totalCost <= limit), { words, totalCost, passed });
  }
});
