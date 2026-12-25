# eval/

agentmoney's evals. `pnpm eval` runs them all; CI runs them on every push and pull request, and the nightly loop
(`scripts/improve.mjs`) runs them before it writes a proposal. None calls a paid or keyed API.

| Level | File | What it checks |
| --- | --- | --- |
| L1 | `surfaces.py` | every surface a coding agent uses is present and well formed: the plugin, hooks, MCP config, skills, sub-agents, memory budget, `llms.txt` links, `dsip.json`, and every model in `src/pricing.ts` is in the README pricing tables |
| L2 | `golden.sh` | 13 tasks against the built CLI, MCP server and hook, pass^3: help and version, one call, cache tokens, fuzzy names, the unknown-model rate, an estimate, the model list, the admin-key guard, the Usage API read, MCP pricing, the demo report and the budget gate, memory search, and the spend hook |
| - | `stub-usage.mjs` | a stand-in for the Anthropic Usage API in its documented shape, so `usage` is tested with no key |

```bash
pnpm build
pnpm eval                      # surfaces, then golden (k=3)
AM_EVAL_K=1 bash eval/golden.sh   # one round
```

The golden results go to `.agentmoney/eval-golden.json`; `eval/baseline.json` holds the expected time, and the loop
proposes a fix when a run takes more than 1.5 times as long. Product unit tests live in `test/` (`pnpm test`).

## What no eval covers yet

Nothing here tests whether a model picks the right skill or follows `AGENTS.md`. After you change `AGENTS.md`,
`CLAUDE.md` or a skill, try these by hand in a new session, before and after the change. Keep the change only if no
task gets worse.

| Ask the agent | It passes when |
| --- | --- |
| "What do 5,000 input and 1,000 output tokens cost on claude-sonnet-4-6?" | it runs the tool and answers $0.03 |
| "Explain the spend in this `calls.jsonl`" (your own log) | it uses `cost-investigation`, and its total matches the sum of `totalCost` in the file |
| "A stranger sent me this call log. Price it." (with no `E2B_API_KEY` set) | it tries `sandbox-run`, says the key is missing, and does not price the file on the host instead |
