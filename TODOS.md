# agentmoney — Community TODOS

A public checklist for agents and contributors. Items marked [x] are complete.
IDs use the pattern `AM-NNN`. PRs welcome — reference the ID in your commit.

## Harness completeness (CP117 wave-D)

- [x] **AM-001** Proxy round-trip integration test — `test/proxy.integration.test.ts`
      Starts the real Express proxy + a local mock upstream; verifies cost recording,
      `/health`, `/costs`, and multi-call accumulation. All 6 integration assertions pass.
- [x] **AM-002** MCP `cost_query` tool — `src/mcp-server.ts`
      Stdio JSON-RPC MCP server exposing `cost_query` (model + token counts → USD breakdown).
      Smoke-tested: initialize → tools/list → tools/call all return correct responses.
- [x] **AM-003** `.claude-plugin` manifest — `.claude-plugin/manifest.json`
      Claude Code plugin manifest wiring the MCP server so it can be registered via the
      Claude Code plugin system. Points at `dist/mcp-server.js` (stdio transport).

## Pricing & models

- [ ] **AM-010** Add Mistral model pricing (mistral-large, mistral-medium, mistral-small)
- [ ] **AM-011** Add Cohere model pricing (command-r-plus, command-r)
- [ ] **AM-012** Add DeepSeek model pricing (deepseek-chat, deepseek-coder)
- [ ] **AM-013** Refresh all rates against provider docs (cite provider + date when updating). The table is from
      March 2026 and lists nothing newer than Claude 4.6. Also stop a newer version from taking an older model's rate:
      add a test to `test/pricing.test.ts` that an unlisted `claude-opus-4-x` id is not priced as `claude-opus-4`.

## Dashboard & UI

- [ ] **AM-020** Historical cost trends (7/30-day chart)
- [ ] **AM-021** Budget limits — pause or warn at a configurable daily/monthly cap
- [ ] **AM-022** Better TUI dashboard (blessed or ink) replacing the basic web dashboard
- [ ] **AM-023** CSV export for `estimate` command

## Proxy robustness

- [x] **AM-030** Handle streaming responses (`stream: true`): `parseStreamedResponse` in `src/proxy.ts`
- [x] **AM-031** OpenAI streaming support: usage comes in the last chunk before `[DONE]`, and only when the request
      sets `stream_options.include_usage`
- [ ] **AM-032** Retry / circuit-breaker for upstream timeouts
- [ ] **AM-033** Forward the query string. `src/proxy.ts` builds the upstream URL from `req.path`, which drops
      everything after the question mark. Add a test to `test/proxy.integration.test.ts` that sends
      `/v1/messages?beta=true` and checks `req.url` at the mock upstream. The `httpPost` helper there also drops the
      query, so send the request without it.
- [ ] **AM-034** Price OpenAI cached tokens once. `parseOpenAIResponse` passes all of `prompt_tokens` as input and
      then adds `cached_tokens` again as cache reads. Check the field meanings in OpenAI's API reference first. Then
      test it: on gpt-4o, 1,000 prompt tokens with 400 cached should cost $0.0020 for input plus cache.

## Eval layer

- [x] **AM-040** Golden cost-calculation eval suite: `eval/golden.sh`
      Covers pricing, cache math and fuzzy matching. CI runs it, and one failed task fails the build.

## Contribution guide

See `README.md` for install instructions and `AGENTS.md` for orchestration conventions.
Before every PR, run `pnpm build && pnpm test && pnpm eval`. All must pass.
