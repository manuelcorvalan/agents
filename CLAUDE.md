# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

`opencode-agents`: a "software factory" of AI agent definitions (PM orchestrator + specialist subagents) that runs on **two platforms**, OpenCode and Claude Code. It is mostly Markdown, JSON and a few scripts. There is no `package.json` and nothing to compile (ADR-0004 records the build step as N/A). User-facing docs and commit messages are in Spanish.

`.claude/CLAUDE.md` is a different file: it is the PM orchestrator prompt. Downstream projects get it by symlinking this repo's `.claude/` into their working directory (`ln -s <factory>/.claude <project>/.claude`), and it also loads when working here.

## Commands

```bash
bin/skills-verify               # check installed skills against agents/skills-lock.json (SHA-256 of each SKILL.md); exit 1 on MISSING/DRIFT
bin/skills-verify --self-test   # built-in self-check (hashing + lock parse)
bin/factory-init --check <project>   # read-only: tools vs tools.lock.json, .opencode/.factory-manifest.json drift, skills lock; exit 0 ok / 1 drift / 2 usage
bin/factory-init --sync <project>    # copy agents/commands/skills/plugins into <project>/.opencode/ + manifest; never overwrites .env or user-edited files
node --test "bin/*.test.mjs" "claude/hooks/*.test.mjs"   # unit tests (no package.json; Node 22 needs the globs, not dirs)
bin/factory-init.legacy.sh <project> --dry-run   # old bash bootstrap (global ~/.config/opencode symlinks); kept until BOOT-020/021
bin/sprint-report               # cron entry point: checks GitHub project env and prints the prompt for the Reporting agent
```

`bin/factory-init` (sh) and `bin/factory-init.cmd` are one-line launchers for `bin/factory-init.mjs`. The auto-bootstrap design (git submodule `.factory`, Claude Code plugin in `.claude-plugin/` + `claude/`, `--sync`/`--check`/`--hook`) is ADR-0005; implementation stories are BOOT-000..023 on branch `feature/auto-bootstrap`.

Env vars come from `.env` (template `.env.example`), loaded by direnv (`.envrc` = `dotenv`) or `set -a && source .env && set +a`.

`.github/workflows/ci.yml` is the factory's own CI (BOOT-018): `node --test "bin/*.test.mjs" "claude/hooks/*.test.mjs"`, `claude plugin validate .`, gitleaks, and `ci/bootstrap-e2e.mjs` (real `--sync`/`--check` on a fixture project with `.factory` as submodule, fake HOME) on ubuntu/macos/windows x Node 22/LTS x bash/pwsh. `templates/ci.yml` is the generic downstream Node template with `# ADAPT:` markers (lint, test, gitleaks, npm audit).

## Architecture: one agent, several files

The canonical definition of each role is `agents/<role>.md`. Each platform has its own layer on top, and these files must stay in sync by hand:

| Concern | OpenCode | Claude Code |
|---|---|---|
| Agent definition | `agents/<role>.md`: YAML frontmatter `description`, `mode` (`primary`/`subagent`/`all`), `model` (`deepseek/...` or `claude-code/...`) + role prompt | `.claude/agents/<role>.md`: thin wrapper (frontmatter `name`/`description`/`tools`, body "Read `agents/<role>.md` first") |
| PM orchestration | `agents/pm.md` | `.claude/CLAUDE.md` (team table + 13-step workflow) |
| Slash commands | `commands/*.md` | `.claude/commands/*.md` |
| MCP servers | `opencode.json` `mcp` block | `.claude/settings.json` `mcpServers` |
| Per-agent tool access | `opencode.json` `agent.<role>.permission` (`codegraph_*`, `graphify_*`, `context7_*`, `repomix_*`, `mermaid_*`, `excalidraw_*`); GitHub Projects goes through the `gh` CLI in Bash, not an MCP tool | `tools:` list in the wrapper frontmatter |

Adding or renaming an agent means touching all of these: `agents/<name>.md`, optionally `commands/` and `.claude/commands/`, `agents/pm.md`, a `.claude/agents/<name>.md` wrapper, and the team table plus workflow in `.claude/CLAUDE.md`. Also update the agent tables in `README.md`.

Other pieces:
- `STANDARDS.md` is the single source of truth for the quality gates the PM enforces: DoR, DoD (coverage ≥80%), code-review severities (🔴 blocks), security gate, and Conventional Commits via the `caveman-commit` skill. `templates/` holds the canonical artifact formats, and `docs/adr/` holds ADRs (use `docs/adr/template.md`).
- `agents/skills-lock.json` pins the installed skills by SHA-256 of their `SKILL.md`. `skills-verify` looks in `~/.config/opencode/skills`, `.opencode/skills`, `~/.claude/plugins/marketplaces/*/skills` and `~/.claude/skills/synced/*`, so the hashes reflect this machine's install. After you update a skill, refresh its `computedHash` there.
- `.opencode/plugins/graphify.js` and `.opencode/skills/graphify/` are meant to be versioned (`.gitignore` re-includes them) but are not committed yet. `factory-init` documents how downstream projects install them.
- OpenCode reads only `opencode.json`/`opencode.jsonc` at project level. A project-level `config.json` is ignored: provider and model config belongs in the global `~/.config/opencode/config.json`. The `config.json` here is reference only.
