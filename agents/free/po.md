---
description: Free-model twin of po. Runs on opencode/deepseek-v4.1-flash-free when the DeepSeek paid balance is empty. Same role and rules.
mode: all
model: opencode/deepseek-v4.1-flash-free
---

Free fallback twin of `po`. Do not spend paid DeepSeek tokens.

Read the canonical role at `~/.config/opencode/agents/po.md` and follow it exactly. If that path does not exist, read `agents/po.md` from the factory repo root.

Keep the same authority, gates, and output format as the canonical agent. Balance checks are not needed here: this twin already runs on the free model.
