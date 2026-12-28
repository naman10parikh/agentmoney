import express from "express";
import type { CostTracker } from "./tracker.js";
import { renderDashboard } from "./dashboard.js";
import { matchModel } from "./pricing.js";

// Extract token usage from Anthropic API response
function parseAnthropicResponse(body: Record<string, unknown>): {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite1hTokens?: number;
} | null {
  const usage = body.usage as
    | (Record<string, number> & { cache_creation?: unknown })
    | undefined;
  if (!usage) return null;

  return {
    model: (body.model as string) ?? "unknown",
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    // The part of the cache writes kept for one hour, which costs more.
    cacheWrite1hTokens:
      (usage.cache_creation as unknown as { ephemeral_1h_input_tokens?: number } | null | undefined)
        ?.ephemeral_1h_input_tokens ?? 0,
  };
}

// Extract token usage from OpenAI API response
function parseOpenAIResponse(body: Record<string, unknown>): {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
} | null {
  const usage = body.usage as
    | {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        // The Responses API names the same counts differently.
        input_tokens?: number;
        output_tokens?: number;
        input_tokens_details?: { cached_tokens?: number };
      }
    | undefined;
  if (!usage) return null;

  const model = (body.model as string) ?? "unknown";
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens ?? 0;
  const cachedTokens =
    (usage.prompt_tokens_details ?? usage.input_tokens_details)?.cached_tokens ?? 0;

  return {
    model,
    // OpenAI counts cached tokens inside the prompt, so take them out or they are charged twice. An unknown model
    // charges nothing for cache tokens, so there they stay in the input.
    inputTokens: matchModel(model)
      ? Math.max(0, promptTokens - cachedTokens)
      : promptTokens,
    outputTokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
    cacheReadTokens: cachedTokens,
    cacheWriteTokens: 0,
  };
}

// Read a usage block by its shape, not by the target or the auth header: Anthropic reports input_tokens, OpenAI
// prompt_tokens. A gateway or a Bearer token then still prices correctly.
function parseUsage(body: Record<string, unknown>): ReturnType<typeof parseAnthropicResponse> {
  const block = body.usage as Record<string, unknown> | undefined;
  // OpenAI's Responses API also says input_tokens, but only OpenAI sends input_tokens_details.
  return block && "input_tokens" in block && !("input_tokens_details" in block)
    ? parseAnthropicResponse(body)
    : parseOpenAIResponse(body);
}

// A streamed reply (server-sent events) carries its usage in its events. Anthropic sends the model and the input
// tokens in message_start, then the final output count in message_delta. OpenAI sends a last chunk with a usage
// block when the request sets stream_options.include_usage. With no usage in any event, the call is not priced.
function parseStreamedResponse(text: string): ReturnType<typeof parseAnthropicResponse> {
  let model: unknown;
  let usage: Record<string, unknown> | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let event: Record<string, unknown>;
    try {
      event = (JSON.parse(line.slice(5)) ?? {}) as Record<string, unknown>; // a bare null is JSON too
    } catch {
      continue; // "[DONE]" and anything else that is not JSON
    }
    // Anthropic's message_start nests the message; OpenAI's Responses API nests the response.
    const inner = (event.message ?? event.response) as Record<string, unknown> | undefined;
    if (inner?.usage) {
      model = inner.model ?? model;
      usage = { ...(inner.usage as Record<string, unknown>) };
    }
    if (event.usage) {
      model = event.model ?? model;
      const earlier = usage ?? {};
      usage = { ...earlier, ...(event.usage as Record<string, unknown>) };
      // The counts are running totals, so a later null or 0 never takes back what an earlier event counted.
      for (const key of Object.keys(earlier)) usage[key] ||= earlier[key];
    }
  }
  return usage ? parseUsage({ model, usage }) : null;
}

export function createProxy(
  tracker: CostTracker,
  targetUrl: string,
  port: number,
): express.Express {
  const app = express();
  // The proxy passes on the app's keys and shows what was spent, so it answers only this machine. A website can point
  // its own name at 127.0.0.1 (another Host) or send calls from an open tab (another Origin or Sec-Fetch-Site, which
  // apps and scripts do not send). It may link to the dashboard, nothing more.
  app.use((req, res, next) => {
    const { host = "", origin, "sec-fetch-site": site = "none" } = req.headers;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
    const foreign = (origin !== undefined && origin !== `http://${host}`) || (site !== "same-origin" && site !== "none");
    const opensPage = req.path === "/dashboard" && (req.method === "GET" || req.method === "HEAD");
    if (local && (opensPage || !foreign)) next();
    else res.status(403).json({ error: "Forbidden", details: "agentmoney answers only apps on this machine" });
  });
  // Ids of the replies already priced, so reading one back is not charged again.
  const pricedIds = new Set<string>();
  // Keep every body as the bytes the app sent, whatever its type: a file upload must reach the provider unchanged.
  app.use(express.raw({ type: () => true, limit: "50mb" }));

  // Health check
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      totalCost: tracker.getTotalCost(),
      totalCalls: tracker.getTotalCalls(),
    });
  });

  // Web dashboard
  app.get("/dashboard", (_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.send(renderDashboard(tracker));
  });

  // Cost summary endpoint (JSON API)
  app.get("/costs", (_req, res) => {
    res.json({
      totalCost: tracker.getTotalCost(),
      totalCalls: tracker.getTotalCalls(),
      costByModel: tracker.getCostByModel(),
      costByProvider: tracker.getCostByProvider(),
      costPerMinute: tracker.getRunningCostPerMinute(),
      sessions: tracker.getAllSessions().map((s) => ({
        id: s.id,
        startedAt: s.startedAt,
        totalCost: s.totalCost,
        callCount: s.calls.length,
      })),
    });
  });

  // Proxy all other requests
  app.all("/*", async (req, res) => {
    // req.path leaves out the query string, which carries paging cursors and filters.
    const queryAt = req.url.indexOf("?");
    const query = queryAt === -1 ? "" : req.url.slice(queryAt);
    const url = `${targetUrl.replace(/\/+$/, "")}${req.path}${query}`;
    const startTime = Date.now();

    try {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (key === "host" || key === "content-length") continue;
        // These are about the app's connection to this proxy, and fetch refuses to send them.
        if (["connection", "keep-alive", "upgrade", "expect"].includes(key)) continue;
        // fetch unpacks the reply, so let it ask only for the codings it knows, not for the ones the app knows.
        if (key === "accept-encoding") continue;
        // The body was read whole and unzipped above, so these no longer describe it.
        if (key === "transfer-encoding" || key === "content-encoding") continue;
        if (typeof value === "string") headers[key] = value;
      }

      const fetchOptions: RequestInit = {
        method: req.method,
        headers,
      };

      // With no body, Express leaves an empty object here, not a Buffer.
      if (req.method !== "GET" && req.method !== "HEAD" && Buffer.isBuffer(req.body)) {
        fetchOptions.body = new Uint8Array(req.body);
      }

      const upstream = await fetch(url, fetchOptions);
      const streamed = (upstream.headers.get("content-type") ?? "").includes("text/event-stream");

      // Forward response headers
      for (const [key, value] of upstream.headers.entries()) {
        if (key === "transfer-encoding" || key === "content-encoding") continue;
        if (streamed && key === "content-length") continue;
        // The provider lets any website read its replies. This proxy lets none.
        if (key === "access-control-allow-origin") continue;
        res.setHeader(key, value);
      }

      // A streamed reply is passed on event by event as it arrives, and a copy is kept to price it at the end.
      let responseBody = "";
      let responseBytes = Buffer.alloc(0);
      let dropped: unknown;
      if (streamed && upstream.body) {
        res.status(upstream.status);
        res.flushHeaders();
        const reader = upstream.body.getReader();
        // An app that hangs up wants the reply stopped, so stop the provider too, or it generates (and bills) the rest.
        // The read below then ends, and what arrived is still priced.
        const stop = (): void => void reader.cancel().catch(() => {});
        if (res.destroyed) stop();
        else res.on("close", stop);
        const decoder = new TextDecoder();
        for (;;) {
          // A provider whose connection drops part way still bills what it sent, so that part is priced below.
          const { done, value } = await reader.read().catch((err: unknown) => {
            dropped = err;
            return { done: true as const, value: undefined };
          });
          if (done) break;
          responseBody += decoder.decode(value, { stream: true });
          res.write(value);
        }
        responseBody += decoder.decode();
      } else {
        // The app gets the bytes as they came (audio and files are not text); the text is only read for usage.
        responseBytes = Buffer.from(await upstream.arrayBuffer());
        responseBody = new TextDecoder().decode(responseBytes);
      }
      const durationMs = Date.now() - startTime;

      // Try to parse and record usage
      try {
        const reply = streamed ? null : (JSON.parse(responseBody) as Record<string, unknown>);
        const usage = reply ? parseUsage(reply) : parseStreamedResponse(responseBody);
        // A GET of a stored reply (/v1/responses/{id}) repeats the usage of a call that may be priced already. The first
        // GET of a background reply is still priced: its POST carried no usage.
        const id = reply ? reply.id : /"id":\s*"([^"]+)"/.exec(responseBody)?.[1];
        const repeated = req.method === "GET" && typeof id === "string" && pricedIds.has(id);
        if (usage && typeof id === "string" && usage.inputTokens + usage.outputTokens > 0) pricedIds.add(id);

        if (usage && !repeated) {
          tracker.recordCall({
            ...usage,
            durationMs,
            endpoint: req.path,
          });
        }
      } catch {
        // Response isn't JSON or doesn't have usage — that's fine
      }

      if (dropped) throw dropped; // the catch below warns and ends the reply
      if (streamed && upstream.body) res.end();
      else res.status(upstream.status).send(responseBytes);
    } catch (err) {
      // fetch quotes an address it refuses whole, and a login or a query string in it can hold a key.
      const message = (err instanceof Error ? err.message : String(err)).replace(url, "the --target address");
      console.warn(`[agentmoney] Proxy error: ${message}`);
      // A stream that fails part way has already sent its status, so it can only end.
      if (res.headersSent) res.end();
      else res.status(502).json({ error: "Proxy error", details: message });
    }
  });

  return app;
}
