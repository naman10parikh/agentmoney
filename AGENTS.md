# AGENTS.md: agentmoney

> The one set of instructions for every coding agent (Codex, Cursor, OpenCode, Copilot, Gemini CLI, Claude Code) and
> for the people steering them. `CLAUDE.md` and `GEMINI.md` import this file.

## What it does

agentmoney tells you what your AI costs. It prices one call or a whole session from a cited rate table for Claude,
OpenAI and Gemini models, runs a local proxy that records the real token usage in Anthropic- and OpenAI-style replies (not Gemini's own format), reads
the Anthropic Usage API for what was actually spent, and writes daily JSON and Markdown reports to `.agentmoney/`.
Its agent employee is **Ledger** ([identity/SOUL.md](identity/SOUL.md)), whose job is **observability**: every
token, every cent.

## Tools and how to call them

**Command line** (`agentmoney`, TypeScript, built to `dist/index.js`):

| Command | What it does |
| --- | --- |
| `agentmoney calc -m <model> -i <in> -o <out> [--cache-read n] [--cache-write n] [--json]` | price one call; no network |
| `agentmoney estimate -m <model> -c <calls> [--avg-input n] [--avg-output n]` | price a session of similar calls |
| `agentmoney models [--json]` | every model in the rate table, with its input and output rates per million tokens (cache rates are only in `src/pricing.ts` and the README) |
| `agentmoney proxy [--port 8999] [--target url] [--alert usd]` | a local proxy that records each call's tokens and cost, with a dashboard |
| `agentmoney usage [--days 7] [--json]` | real usage from the Anthropic Usage API (needs an Admin API key in `ANTHROPIC_ADMIN_KEY`) |
| `agentmoney demo` | prices 8 sample calls and writes a report |
| `agentmoney sandbox-run [--file calls.json] [--json]` | price an untrusted call log inside an E2B microVM (needs `E2B_API_KEY`) |
| `agentmoney memory-search "<query>" [--json]` | BM25 search over the memory and docs of the folder you run it in |
| `agentmoney --help` · `agentmoney --version` | help and version |

The proxy appends every call to `.agentmoney/calls.jsonl`; `demo` and the proxy (when it stops) write
`.agentmoney/report-YYYY-MM-DD.json` and `.md` in the folder they run in.

**MCP server** (`agentmoney-mcp`, stdio, 1 tool): `cost_query` prices one call (model, input and output tokens,
optional cache tokens) and returns the cost breakdown as JSON. Start it with
`npx -y -p github:naman10parikh/agentmoney agentmoney-mcp`.

**Skills** ([skills/](skills/)): `cost-investigation` explains a bill; `add-model-pricing` adds or changes a rate in
all three places it lives; `isolate-untrusted-pricing` prices a call log you did not write inside a sandbox.

**Sub-agents** ([.claude/agents/](.claude/agents/)): `cost-analyst` explains where spend went; `pricing-curator`
checks the rate table against the providers' pages and proposes edits.

**Hook** ([hooks/hooks.json](hooks/hooks.json)): at session start, if the project has `.agentmoney/calls.jsonl`, the
agent is told the total spend, today's spend and the top models. Silent otherwise.

## How it prices

- Rates are USD per million tokens in `src/pricing.ts` (as of March 2026), for input, output, cache reads and cache
  writes. A model with no published cache rate is charged its input rate for cache tokens.
- Model names match exactly first, then by prefix (a date suffix such as `-20260301`), then by containment (a
  provider prefix such as `anthropic/`), longest name first.
- An unknown model is estimated at $3 in and $15 out per million tokens, and never raises an error. Its cache tokens
  are counted as $0, except one-hour writes in `usage` ($6) and OpenAI-style replies in the proxy ($3).
- A newer model can match an older, shorter name: `claude-opus-4-8` takes the `claude-opus-4` rate of $15 and $75.
- Both get a note (`priceNote` in `src/pricing.ts`) wherever the price is shown: `note` in `calc`, `estimate`, `usage`,
  `cost_query` (which also answers `known: false`) and `calls.jsonl`, `notes` in `sandbox-run`, and `warnings` in
  `/costs`, `/health` and the reports. Before you trust such a total, check the provider's rate.
- The proxy never shows a bare total when it knows better. `getWarnings()` in `src/tracker.ts` lists each alert that a
  session has passed, the replies that carried no readable token count (they are not in the total) and the notes above.
  Every screen and report prints that list: a new one must, too.
- `usage` prices the Usage API's tokens with the same engine. A one-hour cache write costs twice the input rate;
  web search and code execution charges are not included.

## How to work here

1. Read `memory/LEARNINGS.md` before you change the proxy, the Usage API call, the MCP server, the sandbox or a rate.
2. Build and check: `pnpm install && pnpm build && pnpm test && pnpm eval`. `pnpm eval` tests `dist/` and builds only
   when `dist/` is missing, so run `pnpm build` after every source change or you test old code. It needs `python3`.
3. Test as a user: run `node dist/index.js demo` and read the cost breakdown; "it compiles" is not enough.
4. Update model rates in `src/pricing.ts` and the README pricing tables together; they must agree.
5. When a fix teaches a rule, put it in the file that owns the topic. If none does, add a dated entry to
   `memory/LEARNINGS.md`: what broke, the root cause and a `**Rule:**` line (the nightly loop checks for it).
6. Before you commit, read `git diff`: every changed line must belong to the request.

## What not to do

- Never change a rate in `src/pricing.ts` without the README table and a test case in the same commit
  (`skills/add-model-pricing`); `pnpm eval` fails when a priced model is missing from the README.
- Never send a normal API key to the Usage API, and never print or log a key: the proxy forwards real credentials.
- Never let `pnpm eval` or a test call a real API: the Usage API eval uses `eval/stub-usage.mjs`.
- Never run your own code on the host to parse a call log that someone else wrote: use `sandbox-run`. Know its limit: the
  command itself runs `JSON.parse` on the file on the host, and prices it there again as a check.
- Never commit a key, a home path or a report (`.agentmoney/` is ignored).
- Never merge a change that fails `pnpm test` or `pnpm eval`.

## Directory map (what lives where)

```
src/                  # The product: a Node CLI (TypeScript, ESM)
  index.ts            #   commander CLI entry: calc, estimate, models, proxy, usage, demo, sandbox-run, memory-search
  pricing.ts          #   the rate table (Claude, OpenAI, Gemini) and fuzzy model matching
  tracker.ts          #   accumulates spend per model, provider and session; session alerts
  proxy.ts            #   Express proxy that reads each response's usage block, streamed replies included
  dashboard.ts        #   the proxy's web dashboard (Chart.js from a CDN: the charts need the internet)
  reporter.ts         #   terminal dashboard and summary
  logger.ts           #   writes calls.jsonl and the daily JSON and Markdown reports to .agentmoney/
  anthropic-usage.ts  #   reads the Anthropic Usage API and prices it
  mcp-server.ts       #   the MCP server (cost_query), plain JSON-RPC over stdio
  sandbox-runner.ts   #   boots an E2B microVM and prices a call log inside it
  sandbox-pricer.ts   #   builds the self-contained program the sandbox runs, from the host rate table
  memory-search.ts    #   BM25 index over brain/, memory/, docs/, identity/, rules and the root docs
  types.ts            #   shared types
test/                 # vitest suites (pricing, tracker, proxy, usage, sandbox pricer, memory search)
eval/                 # surfaces.py, golden.sh, stub-usage.mjs, run.sh (`pnpm eval`)
skills/               # the three skills (also loaded by the Claude Code plugin)
hooks/                # the plugin's SessionStart hook
identity/             # SOUL, BRAND, HEARTBEAT, MEMORY: who Ledger is
memory/               # MEMORY.md index, LEARNINGS.md, topics/, daily/, archive/
brain/                # Obsidian-style navigation graph (start at brain/MOC - agentmoney.md)
scripts/              # improve.mjs (the nightly loop), cost-watch.mjs (the budget gate), inherited ops scripts
.claude/              # settings and hooks, sub-agents, rules, working skills
.claude-plugin/       # plugin.json and marketplace.json
.github/workflows/    # ci.yml, improve.yml, cost-watch.yml, release.yml (a pushed v* tag publishes a GitHub release)
dist/                 # tsc output (ignored; built on install by `prepare`)
.agentmoney/          # run output: calls.jsonl, daily reports, eval results (ignored)
```


## Sub-agents (in `.claude/agents/`)

Use these for research and review; the parent agent does the writing.

| Sub-agent | Use for |
| --- | --- |
| `cost-analyst` | explain a bill: which model and session drove it, and what caching saved |
| `pricing-curator` | check the rate table against the providers' pages and propose cited edits |
| `security-reviewer` | audit the proxy path (it forwards real API keys) |
| `performance-analyzer` | check hot paths (per-call pricing, proxy throughput) |

## The harness (in `.claude/`)

- `rules/core.md` loads in every chat; the other files in `rules/` load only for matching files.
- `skills/` holds the working skills, such as `start`, `ship-verify` and `handoff`. The product's own are in `skills/`
  at the root.
- `settings.json` runs two guards, `hooks/block-dangerous-commands.cjs` and `hooks/protect-secrets.cjs`.
- The old harness is in `archive/2026-12-25-lean-harness/`.
- Smaller models: before you start, read the four files in `.claude/rules/steps/`; they do not load by themselves. To load
  them in every chat, remove the whole `claudeMdExcludes` block in `.claude/settings.json` and the comma before it.

## Commit convention

Conventional commits. Scope by what changed so history is easy to search and revert:

- `feat(pricing): add DeepSeek model rates`
- `feat(cli): add --csv export to estimate`
- `fix(proxy): handle streaming responses without a usage block`
- `docs:` for documentation-only changes
- `test(tracker): cover multi-session aggregation`
- `chore(deps):` / `ci:` for tooling

## Quality bar

- TypeScript strict, no `any`, named exports only, files under 400 lines. `src/index.ts` is already over: put new
  command logic in its own module, and do not split the file as part of another change.
- Every supported model in `pricing.ts` must also appear in the README pricing tables (`eval/surfaces.py` checks it).
- New commands need a row in the README command table and a test.
- Pricing is a public claim: cite the provider and the date when you update a rate.
