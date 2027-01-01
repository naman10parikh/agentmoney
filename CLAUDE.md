@AGENTS.md

# Claude Code in agentmoney

Everything any coding agent needs is in `AGENTS.md`, imported above. This file holds only what is specific to Claude
Code.

## What loads when you open this repository

- **Hooks** (`.claude/settings.json`): `PreToolUse` on Bash runs `.claude/hooks/block-dangerous-commands.cjs`, and on
  Read, Edit, Write, Bash, Grep and NotebookEdit runs `.claude/hooks/protect-secrets.cjs`, which keeps `.env` files
  and keys out of the session.
- **MCP** (`.mcp.json`): only agentmoney's own server, `agentmoney-mcp`. The inherited development servers (GitHub,
  Context7 and an Obsidian vault over `brain/`) are only for work on this repository, so they live in
  `.mcp.dev.json`. Load them with `claude --mcp-config .mcp.dev.json`.

## The plugin

`.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` make this repository a Claude Code plugin: the
skills in `skills/`, the two sub-agents, the MCP server and the SessionStart hook in `hooks/hooks.json`, which tells
the agent what the project's `.agentmoney/calls.jsonl` says was spent. Check it with `claude plugin validate .`
after you change any of those files.

## Working here

- `agentmoney usage` needs an Admin API key (`ANTHROPIC_ADMIN_KEY`); never paste one into a file or a chat.
- Done means the checks in `AGENTS.md` pass on a fresh build, and you ran the command you changed and read its output.
- How it ships: users install from GitHub (`npx -p github:naman10parikh/agentmoney`), so a push to `main` reaches them:
  push only when the checks in `AGENTS.md` pass. A pushed `v*` tag publishes a public GitHub release. The npm package `agentmoney` 1.0.0 is older than this code.
