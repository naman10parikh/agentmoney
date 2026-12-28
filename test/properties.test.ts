/** Rules for any input, each tried on 1,000 made from a fixed seed. A failure prints its input. No key or network. */

import http from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAnthropicUsage } from "../src/anthropic-usage.js";
import { calculateCost, listModels } from "../src/pricing.js";
import { createProxy } from "../src/proxy.js";
import { buildSandboxPricer } from "../src/sandbox-pricer.js";
import { priceOnHost, type SandboxCallInput } from "../src/sandbox-runner.js";
import { CostTracker } from "../src/tracker.js";

vi.mock("@e2b/sdk", () => ({ Sandbox: {} })); // only the host check is used here, never a sandbox

const RUNS = 1_000;
let seed = 0;
const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647; // a small seeded generator
const int = (max: number): number => Math.floor(random() * (max + 1));
const pick = <T>(...list: T[]): T => list[int(list.length - 1)];

// Names nobody expects: empty, very long, in another alphabet, or built into every object, such as "constructor".
const ODD = ["", " ", "a\nb", "модель", "模型 🤖", "x".repeat(3_000), ...Object.getOwnPropertyNames(Object.prototype)];
const modelName = (): string =>
  random() < 0.4
    ? pick(...ODD)
    : pick("", "openai/", "us.anthropic.") + pick(...listModels()) + pick("", "-20260301", "-next");

/** Equal, up to the rounding of adding the same parts in another order. */
const same = (a: unknown, b: number): boolean =>
  typeof a === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

/** An Anthropic reply as it is streamed, cut at any byte, with the price of the events that arrived whole. */
function streamedReply() {
  const model = modelName();
  const [input, read, write, output] = [int(2e5), int(2e6), int(1e5), 1 + int(9_000)];
  const oneHour = int(write);
  const event = (value: unknown): string => `data: ${JSON.stringify(value)}`;
  const text = `${event({ delta: { text: "데이터 🤖" } })}\r\n\r\n`;
  const noise = (): string => pick("", text, ": ping\n\n", "data: [DONE]\n\n", "data: null\n\n");
  const counts = { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write };
  const usage = { ...counts, cache_creation: { ephemeral_1h_input_tokens: oneHour }, output_tokens: 1 };
  const first = noise() + event({ type: "message_start", message: { model, usage } });
  // The counts are running totals: the last event may repeat an input count, leave it out, or give null or 0.
  const again = Object.fromEntries(Object.entries(counts).map(([name, n]) => [name, pick(n, undefined, null, 0)]));
  const last = event({ type: "message_delta", usage: { ...again, output_tokens: output } });
  const both = `${first}\n\n${noise()}${last}`;
  const all = Buffer.from(`${both}\n\n${pick("", `${last}\n\n`)}${noise()}`);
  const sent = all.subarray(0, pick(all.length, int(all.length)));
  const price = (out: number): number => calculateCost(model, input, out, read, write, oneHour).totalCost;
  const arrived = (part: string): boolean => sent.length >= Buffer.byteLength(part);
  return { sent, dropped: random() < 0.5, cost: arrived(both) ? price(output) : arrived(first) ? price(1) : 0 };
}

beforeEach(() => { seed = 1; });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("rules for any input", () => {
  it("a streamed reply costs what the events that arrived say, wherever and however it ends", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {}); // the proxy reports a dropped connection there
    let body: ReadableStream;
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const tracker = new CostTracker();
    const proxy = createProxy(tracker, "http://provider.invalid", 0) as unknown as http.RequestListener;
    for (let i = 0; i < RUNS; i++) {
      const { sent, dropped, cost } = streamedReply();
      const at = int(sent.length);
      const chunks = [sent.subarray(0, at), sent.subarray(at)];
      body = new ReadableStream({
        pull(stream) {
          if (chunks.length > 0) stream.enqueue(chunks.shift());
          else if (dropped) stream.error(new TypeError("terminated")); // as fetch does when the connection is lost
          else stream.close();
        },
      });
      const session = tracker.startSession();
      await new Promise((done) => {
        const call = { method: "POST", url: "/v1/messages", headers: { host: "localhost" } };
        const req = Object.assign(new http.IncomingMessage(new Socket()), call);
        proxy(req, Object.assign(new http.ServerResponse(req), { end: done }));
      });
      const total = tracker.getTotalCost();
      const split = Object.values(tracker.getCostByModel()).reduce((sum, model) => sum + model.cost, 0);
      const shown = { input: { sent: sent.toString(), dropped }, cost, got: session.totalCost, total, split };
      if (!same(session.totalCost, cost) || !same(split, total)) expect.fail(JSON.stringify(shown));
    }
  });

  it("a call costs the same in the sandbox and on the host, and never less for more tokens", () => {
    const count = (): number => pick(0, 1, -3, 0.5, int(5_000), int(1e9), Number.MAX_SAFE_INTEGER, 1e300);
    const calls = Array.from({ length: RUNS }, () => ({
      model: random() < 0.9 ? modelName() : pick<unknown>(null, undefined, 7, true, [], {}),
      inputTokens: count(), outputTokens: count(), cacheReadTokens: pick(count(), undefined), cacheWriteTokens: count(),
    })) as unknown as SandboxCallInput[];
    let printed = "";
    const program = new Function("require", "process", "console", buildSandboxPricer());
    program(() => ({ readFileSync: () => JSON.stringify(calls) }), { argv: [] }, { log: (line: string) => { printed = line; } });
    const sandbox = (JSON.parse(printed) as { calls: Array<{ totalCost: number | null }> }).calls;
    calls.forEach((call, i) => {
      const host = priceOnHost([call]);
      if (!same(sandbox[i].totalCost, host)) expect.fail(JSON.stringify({ input: call, host, sandbox: sandbox[i] }));
      const field = (["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const)[int(3)];
      const more = { ...call, [field]: (call[field] ?? 0) + int(1e6) };
      if (!(priceOnHost([more]) >= host)) expect.fail(JSON.stringify({ input: call, more }));
    });
  });

  it("an admin key, or a login in the address, is never repeated in an error", async () => {
    for (let i = 0; i < RUNS; i++) {
      const parts = Array.from({ length: 1 + int(2) }, () => `made-up-${int(1e9).toString(36).repeat(pick(1, 1, 99))}`);
      const inside = parts.join(pick("", "\n", "\r\n", "\t", " ", "é", "ключ", "🔑"));
      const key = pick("", " ", "\n") + inside + pick("", "\n");
      const address = `http://${pick("", `bob:${parts[0]}@`)}127.0.0.1:9`; // fetch refuses port 9: nothing is ever sent
      vi.stubEnv("ANTHROPIC_BASE_URL", address);
      const error = await fetchAnthropicUsage(key, 1).then(() => "", (err: Error) => err.message);
      if (parts.some((part) => error.includes(part))) expect.fail(JSON.stringify({ input: { key, address }, error }));
    }
  });
});
