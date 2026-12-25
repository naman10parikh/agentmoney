---
type: operations
status: active
created: 2026-05-26
updated: 2026-05-26
tags: [agentmoney, operations, harness]
source: CLAUDE.md
related: ["[[MOC - agentmoney]]", "[[Doc - CLAUDE]]", "[[ORG_MEMORY]]"]
---

# Ops — Harness

Navigation note for the inherited agent-native harness layer (forged from Energy via harness-forge,
CP103; scrubbed for public OSS in CP104).

- `.claude/` — `rules/` (`core.md` in every chat, the rest for matching files), `skills/` (on-demand
  capabilities), `hooks/`, `agents/` (the sub-agent roster — see [[Doc - AGENTS]]).
- `scripts/` — ops scripts: `memory-search.sh`.
- `identity/` — agent identity quad: `SOUL.md`, `MEMORY.md`, `HEARTBEAT.md`, `BRAND.md`.
- `memory/` — `MEMORY.md` (index), `LEARNINGS.md` (append-only), `topics/`, `daily/`, `archive/`.
- `eval/` — eval + observer layer (seeded; see `eval/README.md`).
- `brain/` — this Obsidian navigation graph.

This layer is generic methodology only — all maintainer-specific references were scrubbed for the
public repo. See [[Doc - CLAUDE]] for the operating brief and [[ORG_MEMORY]] for learnings.

## Related Notes

- [[MOC - agentmoney]]
- [[Doc - CLAUDE]]
- [[ORG_MEMORY]]
