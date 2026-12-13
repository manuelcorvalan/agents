---
description: Free-model twin of database. Runs on opencode/deepseek-v4.1-flash-free when the DeepSeek paid balance is empty. Same role and rules.
mode: subagent
model: opencode/deepseek-v4.1-flash-free
---

Free fallback twin of `database`. Do not spend paid DeepSeek tokens.

Read the canonical role at `~/.config/opencode/agents/database.md` and follow it exactly. If that path does not exist, read `agents/database.md` from the factory repo root.

Keep the same authority, gates, and output format as the canonical agent. Balance checks are not needed here: this twin already runs on the free model.
