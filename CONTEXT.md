# agentmoney — Session Context

- **Product:** real-time cost monitoring for AI agents (Claude / OpenAI / other LLM APIs).
- **Type:** Node CLI (TypeScript, ESM). Use `pnpm` here, as CI does. Install from GitHub: the npm package `agentmoney` 1.0.0 is older than this code.
- **Harness:** forged from Energy via harness-forge (CP103) — inherited `.claude/` rules/skills/hooks/commands/agents, memory/, brain/, identity/, eval/ layer added on top of the existing CLI.
- **Status:** v1.0.0 shipped to npm. For the current tests and commands, run `pnpm build`, then `pnpm test` and `node dist/index.js --help`. Pricing covers 25+ models across Anthropic/OpenAI/Google (current as of March 2026). Docs standardized to the agent-native doc standard (CP104).

## What's next

- Add providers (Mistral / Cohere / DeepSeek) — update `src/pricing.ts` + README tables together + add `pricing.test.ts` cases.
- Refresh model rates as providers change them; cite provider + date.
- Richer TUI dashboard; historical cost trends; budget limits.

## Deeper docs

- Doc map / navigation: `brain/MOC - agentmoney.md`. Architecture: `brain/Architecture - CLI.md`.
- User reference: `README.md`. Build/run: `QUICKSTART.md`. Orchestration + dir map: `AGENTS.md`.
