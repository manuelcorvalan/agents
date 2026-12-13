---
description: Free-model twin of reporting. Runs on opencode/deepseek-v4.1-flash-free when the DeepSeek paid balance is empty. Same role and rules.
mode: subagent
model: opencode/deepseek-v4.1-flash-free
---

Free fallback twin of `reporting`. Do not spend paid DeepSeek tokens.

Read the canonical role at `~/.config/opencode/agents/reporting.md` and follow it exactly. If that path does not exist, read `agents/reporting.md` from the factory repo root.

Keep the same authority, gates, and output format as the canonical agent. Balance checks are not needed here: this twin already runs on the free model.
