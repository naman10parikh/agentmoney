#!/usr/bin/env node

import { Command, InvalidArgumentError } from "commander";
import chalk from "chalk";
import { CostTracker } from "./tracker.js";
import { createProxy } from "./proxy.js";
import { printDashboard, printSummary, printJson } from "./reporter.js";
import { logCall, logUnpriced, reportDates, writeReport, writeMarkdownReport } from "./logger.js";
import { hasLoggedCalls } from "./logger.js";
import { calculateCost, detectProvider, listModels, priceNote, priceNotes } from "./pricing.js";
import { adminKeyFromEnv, fetchAnthropicUsage, printUsageReport } from "./anthropic-usage.js";
import { search as memorySearch } from "./memory-search.js";
import type { SandboxCallInput } from "./sandbox-runner.js";
import { readFileSync } from "node:fs";

const program = new Command();

// Commander passes (value, previous) to an option's coercion fn. Using the bare
// `parseInt` makes the *previous/default* value the radix, so any integer option
// with a non-zero default (e.g. --limit 5, --avg-input 2000) parses in a bogus
// base and yields NaN. This base-10 wrapper ignores the second arg and parses
// correctly. (Bug surfaced via `memory-search --limit`.)
// It also refuses anything but digits: parseInt reads "5,000" and "5k" as 5, which prices the wrong amount.
const toInt = (value: string): number => {
  if (!/^\d+$/.test(value.trim())) {
    throw new InvalidArgumentError("It must be a whole number in digits only, such as 5000.");
  }
  return parseInt(value, 10);
};

// parseFloat reads "0,50" as 0 and "1,000" as 1, so anything but a plain amount is NaN, which the command refuses.
const toUsd = (value: string): number =>
  /^(\d+(\.\d*)?|\.\d+)$/.test(value.trim()) ? parseFloat(value) : NaN;

program
  .name("agentmoney")
  .description("Track what your AI agents actually spend.")
  .version("1.0.1");

// Proxy mode: intercept API calls
program
  .command("proxy")
  .description("Start a local proxy that intercepts and tracks API calls")
  .option("-p, --port <port>", "Proxy port", "8999")
  .option("-t, --target <url>", "Target API URL", "https://api.anthropic.com")
  .option(
    "--alert <amount>",
    "Alert when session cost exceeds this (USD)",
    toUsd,
  )
  .action(async (opts) => {
    if (Number.isNaN(opts.alert)) {
      console.error(chalk.red("\n  Error: --alert must be an amount in USD, such as 5.00.\n"));
      process.exit(1);
    }
    const alerts = opts.alert !== undefined // 0 is an amount too: warn from the first cent
      ? [
          {
            type: "session" as const,
            threshold: opts.alert,
            action: "warn" as const,
          },
        ]
      : [];
    const tracker = new CostTracker(alerts);
    tracker.startSession();

    // Each request path starts with a slash, so the target must not end with one.
    const app = createProxy(tracker, opts.target.replace(/\/+$/, ""), parseInt(opts.port));

    // Log every call
    const origRecord = tracker.recordCall.bind(tracker);
    tracker.recordCall = (params) => {
      const call = origRecord(params);
      logCall(call);
      return call;
    };
    const origUnpriced = tracker.recordUnpriced.bind(tracker);
    tracker.recordUnpriced = (endpoint) => {
      origUnpriced(endpoint);
      logUnpriced(endpoint, tracker.getCurrentSession()?.id ?? "");
    };

    // Listen on this machine only, or anyone on the same network could read the spend and use the proxy. An app on
    // Node 18 looks for "localhost" at ::1 and nowhere else, so listen there too.
    app.listen(parseInt(opts.port), "::1").on("error", () => {
      // Intentionally silent: a machine without IPv6 has no ::1, and needs none.
    });
    app.listen(parseInt(opts.port), "127.0.0.1", () => {
      console.log();
      console.log(chalk.cyan.bold("agentmoney proxy") + chalk.dim(" running"));
      console.log();
      console.log(
        `  Proxy:     ${chalk.green(`http://localhost:${opts.port}`)}`,
      );
      // A login in the address stays off the screen.
      console.log(`  Target:    ${chalk.dim(opts.target.replace(/^(\w+:\/\/)?[^/]*@/, "$1"))}`);
      console.log(
        `  Dashboard: ${chalk.green(`http://localhost:${opts.port}/dashboard`)}`,
      );
      console.log(
        `  API:       ${chalk.green(`http://localhost:${opts.port}/costs`)}`,
      );
      if (opts.alert !== undefined) {
        console.log(
          `  Alert:     ${chalk.yellow(`$${opts.alert} per session`)}`,
        );
      }
      console.log();
      console.log(chalk.dim("  Set your API base URL to the proxy:"));
      console.log(
        chalk.dim(`  ANTHROPIC_BASE_URL=http://localhost:${opts.port}`),
      );
      console.log();

      // Live dashboard update every 5 seconds
      setInterval(() => printDashboard(tracker), 5000);
    });

    // Graceful shutdown
    const shutdown = () => {
      console.log();
      printSummary(tracker);
      const paths = reportDates(tracker).flatMap((date) => [
        writeReport(tracker, date),
        writeMarkdownReport(tracker, date),
      ]);
      console.log(chalk.dim(`Reports: ${paths.join(", ")}`));
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

// Calculate cost for a single API call
program
  .command("calc")
  .description("Calculate cost for a single API call")
  .requiredOption("-m, --model <model>", "Model name (e.g., claude-sonnet-4-6)")
  .requiredOption("-i, --input <tokens>", "Input tokens", toInt)
  .requiredOption("-o, --output <tokens>", "Output tokens", toInt)
  .option("--cache-read <tokens>", "Cache read tokens", toInt, 0)
  .option("--cache-write <tokens>", "Cache write tokens", toInt, 0)
  .option("--json", "Output as JSON", false)
  .action((opts) => {
    const costs = calculateCost(
      opts.model,
      opts.input,
      opts.output,
      opts.cacheRead,
      opts.cacheWrite,
    );
    const note = priceNote(opts.model);

    if (opts.json) {
      console.log(
        JSON.stringify({ model: opts.model, ...opts, ...costs, note }, null, 2),
      );
      return;
    }

    console.log();
    console.log(chalk.cyan.bold("agentmoney calc"));
    console.log();
    console.log(`  Model:      ${opts.model} (${detectProvider(opts.model)})`);
    console.log(
      `  Input:      ${opts.input.toLocaleString()} tokens → $${costs.inputCost.toFixed(6)}`,
    );
    console.log(
      `  Output:     ${opts.output.toLocaleString()} tokens → $${costs.outputCost.toFixed(6)}`,
    );
    if (opts.cacheRead > 0 || opts.cacheWrite > 0) {
      console.log(`  Cache:      $${costs.cacheCost.toFixed(6)}`);
    }
    console.log(
      `  ${chalk.bold(`Total:      $${costs.totalCost.toFixed(6)}`)}`,
    );
    if (note) console.log(chalk.yellow(`  Note:       ${note}`));
    console.log();
  });

// Estimate cost for a session
program
  .command("estimate")
  .description("Estimate cost for a session (calls * avg tokens)")
  .requiredOption("-m, --model <model>", "Model name")
  .requiredOption("-c, --calls <n>", "Number of API calls", toInt)
  .option("--avg-input <tokens>", "Avg input tokens per call", toInt, 2000)
  .option("--avg-output <tokens>", "Avg output tokens per call", toInt, 500)
  .action((opts) => {
    const perCall = calculateCost(opts.model, opts.avgInput, opts.avgOutput);
    const total = perCall.totalCost * opts.calls;

    console.log();
    console.log(chalk.cyan.bold("agentmoney estimate"));
    console.log();
    console.log(`  Model:      ${opts.model}`);
    console.log(`  Calls:      ${opts.calls}`);
    console.log(
      `  Per call:   $${perCall.totalCost.toFixed(6)} (${opts.avgInput} in / ${opts.avgOutput} out)`,
    );
    console.log(`  ${chalk.bold(`Estimated:  $${total.toFixed(4)}`)}`);
    const note = priceNote(opts.model);
    if (note) console.log(chalk.yellow(`  Note:       ${note}`));
    console.log();
  });

// List supported models and pricing
program
  .command("models")
  .description("List supported models and their pricing")
  .option("--json", "Output as JSON", false)
  .action((opts) => {
    const models = listModels();

    if (opts.json) {
      const data = models.map((m) => {
        const cost = calculateCost(m, 1_000_000, 1_000_000);
        return {
          model: m,
          provider: detectProvider(m),
          inputPer1M: cost.inputCost,
          outputPer1M: cost.outputCost,
        };
      });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    console.log();
    console.log(chalk.cyan.bold("Supported models"));
    console.log();
    console.log(
      `  ${"Model".padEnd(35)} ${"Input/1M".padStart(10)} ${"Output/1M".padStart(10)}`,
    );
    console.log(
      chalk.dim(`  ${"─".repeat(35)} ${"─".repeat(10)} ${"─".repeat(10)}`),
    );

    // A rate can have more than two decimals, such as $0.075.
    const rate = (usd: number) =>
      usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false });
    for (const model of models) {
      const cost = calculateCost(model, 1_000_000, 1_000_000);
      const provider = detectProvider(model);
      const color =
        provider === "anthropic"
          ? chalk.yellow
          : provider === "openai"
            ? chalk.green
            : chalk.blue;
      console.log(
        `  ${color(model.padEnd(35))} $${rate(cost.inputCost).padStart(9)} $${rate(cost.outputCost).padStart(9)}`,
      );
    }

    console.log();
  });

// Demo mode: simulate API calls to test the tracker
program
  .command("demo")
  .description("Run a demo simulation to see how tracking works")
  .action(async () => {
    const tracker = new CostTracker([
      { type: "session", threshold: 0.05, action: "warn" },
    ]);
    tracker.startSession("demo");

    console.log(chalk.cyan.bold("\nagentmoney demo\n"));
    console.log(chalk.dim("Simulating 8 API calls...\n"));

    const calls = [
      { model: "claude-sonnet-4-6", inputTokens: 3200, outputTokens: 800 },
      { model: "claude-sonnet-4-6", inputTokens: 5100, outputTokens: 1200 },
      {
        model: "claude-haiku-4-5",
        inputTokens: 1500,
        outputTokens: 400,
      },
      { model: "claude-sonnet-4-6", inputTokens: 8000, outputTokens: 2500 },
      { model: "claude-opus-4-6", inputTokens: 4000, outputTokens: 1800 },
      { model: "gpt-4o", inputTokens: 2000, outputTokens: 600 },
      {
        model: "claude-sonnet-4-6",
        inputTokens: 12000,
        outputTokens: 3000,
        cacheReadTokens: 8000,
      },
      {
        model: "claude-haiku-4-5",
        inputTokens: 900,
        outputTokens: 200,
      },
    ];

    for (const call of calls) {
      tracker.recordCall({
        ...call,
        cacheReadTokens: call.cacheReadTokens ?? 0,
        durationMs: Math.floor(Math.random() * 3000) + 500,
      });
      await new Promise((r) => setTimeout(r, 300));
      process.stdout.write(chalk.green("."));
    }

    console.log("\n");
    printSummary(tracker);

    // The demo's spend is made up, so it must not go into a report of real calls.
    if (hasLoggedCalls(new Date().toISOString().slice(0, 10))) {
      console.log(chalk.dim("Reports not saved: today's report is for the real calls logged here, and this spend is simulated."));
    } else {
      const jsonPath = writeReport(tracker);
      const mdPath = writeMarkdownReport(tracker);
      console.log(chalk.dim(`Reports saved: ${jsonPath}, ${mdPath}`));
    }
    console.log();
  });

// Fetch actual usage from Anthropic API
program
  .command("usage")
  .description("Fetch real usage from the Anthropic Usage API (needs an Admin API key in ANTHROPIC_ADMIN_KEY)")
  .option("-d, --days <n>", "Number of days to fetch", toInt, 7)
  .option("--json", "Output as JSON", false)
  .action(async (opts) => {
    const apiKey = adminKeyFromEnv();
    if (!apiKey) {
      console.error(
        chalk.red(
          "\n  Error: ANTHROPIC_ADMIN_KEY is not set. The Usage API needs an Admin API key (sk-ant-admin...).\n",
        ),
      );
      process.exit(1);
    }
    if (!Number.isInteger(opts.days) || opts.days < 1) {
      console.error(chalk.red("\n  Error: --days must be a whole number of 1 or more.\n"));
      process.exit(1);
    }

    try {
      const summaries = await fetchAnthropicUsage(apiKey, opts.days);

      if (opts.json) {
        console.log(JSON.stringify(summaries, null, 2));
      } else {
        printUsageReport(summaries);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`\n  Error: ${msg}\n`));
      process.exit(1);
    }
  });

// Memory search: BM25 over this repo's own knowledge corpus
program
  .command("memory-search")
  .description("Search the repo's knowledge corpus (brain/, memory/, docs) with BM25")
  .argument("<query...>", "Search terms")
  .option("-l, --limit <n>", "Max results", toInt, 5)
  .option("--json", "Output as JSON", false)
  .action((queryParts: string[], opts) => {
    const query = queryParts.join(" ");
    const hits = memorySearch(query, process.cwd(), opts.limit);

    if (opts.json) {
      console.log(JSON.stringify({ query, hits }, null, 2));
      return;
    }

    console.log();
    console.log(chalk.cyan.bold(`agentmoney memory-search`) + chalk.dim(` "${query}"`));
    console.log();
    if (hits.length === 0) {
      console.log(chalk.dim("  No matches in the corpus."));
      console.log();
      return;
    }
    hits.forEach((h, i) => {
      console.log(`  ${chalk.green(`[${i + 1}]`)} ${h.path} ${chalk.dim(`(score ${h.score.toFixed(2)})`)}`);
      if (h.snippet) console.log(chalk.dim(`      ${h.snippet}`));
    });
    console.log();
  });

// Sandbox run: price an untrusted call log inside an isolated E2B microVM
program
  .command("sandbox-run")
  .description("Price a call log inside an isolated E2B sandbox (needs E2B_API_KEY)")
  .option("-f, --file <path>", "JSON file with an array of API calls to price")
  .option("--json", "Output as JSON", false)
  .action(async (opts) => {
    // Untrusted input: either a caller-supplied JSON file or a built-in sample.
    let calls: SandboxCallInput[];
    if (opts.file) {
      calls = JSON.parse(readFileSync(opts.file, "utf8")) as SandboxCallInput[];
    } else {
      calls = [
        { model: "claude-sonnet-4-6", inputTokens: 5000, outputTokens: 1000 },
        { model: "claude-opus-4-6", inputTokens: 4000, outputTokens: 1800 },
        { model: "gpt-4o", inputTokens: 2000, outputTokens: 600 },
      ];
    }

    if (!opts.json) {
      console.log();
      console.log(chalk.cyan.bold("agentmoney sandbox-run") + chalk.dim(" (E2B isolated)"));
      console.log(chalk.dim(`  Pricing ${calls.length} call(s) inside a Firecracker microVM...`));
      console.log();
    }

    try {
      // Loaded only here: the E2B SDK needs Node 20 or newer, and every other command runs on Node 18.
      const { runPricingInSandbox, priceOnHost } = await import("./sandbox-runner.js");
      const result = await runPricingInSandbox(calls);
      const hostTotal = priceOnHost(calls);
      const notes = priceNotes(calls.map((call) => String(call.model ?? "unknown")));

      if (opts.json) {
        console.log(JSON.stringify({ ...result, hostTotal, notes }, null, 2));
        return;
      }

      console.log(`  Sandbox:    ${chalk.green(result.sandboxId)}`);
      console.log(`  Boot:       ${result.bootMs}ms   Run: ${result.runMs}ms   Exit: ${result.exitCode}`);
      console.log(`  In-sandbox: ${chalk.bold(`$${result.totalCost.toFixed(6)}`)}`);
      console.log(`  Host check: $${hostTotal.toFixed(6)}`);
      for (const [model, note] of Object.entries(notes)) console.log(chalk.yellow(`  Note:       ${model}: ${note}`));
      console.log();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`  Error: ${msg}`));
      console.error(chalk.dim("  (Real code path; boot needs a valid E2B_API_KEY + network.)"));
      console.log();
      process.exit(1);
    }
  });

// Default action: show status overview when no subcommand given
program.action(() => {
  console.log();
  console.log(chalk.cyan.bold("  agentmoney") + chalk.dim(" v1.0.1"));
  console.log(chalk.dim("  Stop guessing what AI costs you.\n"));

  console.log(chalk.white("  Commands:"));
  console.log(
    `    ${chalk.green("proxy")}      Start a cost-tracking proxy for live API monitoring`,
  );
  console.log(
    `    ${chalk.green("usage")}      Fetch real spending data from Anthropic API`,
  );
  console.log(
    `    ${chalk.green("calc")}       Calculate cost for a single API call`,
  );
  console.log(`    ${chalk.green("estimate")}   Estimate cost for a session`);
  console.log(
    `    ${chalk.green("models")}     List all supported models and pricing`,
  );
  console.log(`    ${chalk.green("demo")}       Run a demo simulation`);
  console.log();

  console.log(chalk.white("  Quick start:"));
  console.log(
    chalk.dim("    $ agentmoney proxy                     # Start the proxy"),
  );
  console.log(
    chalk.dim("    $ ANTHROPIC_BASE_URL=http://localhost:8999 your-app"),
  );
  console.log(
    chalk.dim(
      "    $ agentmoney usage                     # See real Anthropic spending",
    ),
  );
  console.log(
    chalk.dim("    $ agentmoney calc -m claude-sonnet-4-6 -i 5000 -o 1000"),
  );
  console.log();
});

program.parse();
