# ADR-0006: Replace Jira with GitHub Projects via `gh` CLI

- **Status:** accepted 2026-12-30 (rev. 2, same day: QA field/JSON findings folded in)
- **Date:** 2026-12-30 (rev. 2, same day)
- **Deciders:** Architect (signed); PM (approved); QA (rev. 2 findings)
- **Related:** [ADR-0003](0003-mcp-additions-playwright-and-db.md), [ADR-0005](0005-auto-bootstrap-factory-in-projects.md), `opencode.json`, `.claude/settings.json`, `.mcp.json`, `.env.example`, `bin/jira-check`, `bin/sprint-report`

## Context

The factory integrates with Jira through the `@nexus2520/jira-mcp-server` MCP
server, surfaced to PM/QA/Reporting (and `free/` twins) as `jira_search`,
`jira_issues`, `jira_comments`, `jira_workflow`, `jira_attachments`. That
integration spans config (`opencode.json`, `.claude/settings.json`,
`.mcp.json`), env (`JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_BASE_URL`), a preflight
script (`bin/jira-check`), the report entry point (`bin/sprint-report`), the PM
workflow (`.claude/CLAUDE.md`, `agents/pm.md`, `claude/pm-context.md`,
`claude/skills/pm/SKILL.md`), the reporting agent, and templates/docs
(`offline-backlog`, `prd`, `design-artifact`, `metrics`, `STANDARDS.md`).

The user wants Jira replaced by **GitHub Projects**, with two hard requirements:

1. The PM must **ask the user for the project Code/URL/ID** when it starts.
2. Every subagent must be able to **see** the project to continue its tasks.

Verified facts (2026-12-30, `gh` 2.106, account `manuelcorvalan`):

- `gh` has **built-in** `gh project` (no extension). Subcommands: `create`,
  `close`, `copy`, `delete`, `edit`, `field-create`, `field-delete`,
  `field-list`, `item-add`, `item-archive`, `item-create`, `item-delete`,
  `item-edit`, `item-list`, `link`, `list`, `mark-template`, `unlink`, `view`.
- `gh project list` already returns real projects (numbers 5, 6).
- GitHub Projects v2 has **no** Jira-style `PROJ` key. Identifier = `owner` +
  project `number`. URLs: `https://github.com/users/<owner>/projects/<n>` or
  `https://github.com/orgs/<owner>/projects/<n>`.
- Items are GitHub **Issues** or **Draft Issues** (`content.type` is `Issue`
  or `DraftIssue`). A real Issue requires a linked repository; with no linked
  repo the fallback is a draft item (`gh project item-create`).
- `gh project item-list --format json` **cannot** be combined with
  `--field`/`--field-id` (gh errors: "cannot use --format with --field or
  --field-id"). Call `--format json` alone and read fields from the JSON, whose
  keys are lowercase: `status`, `priority`, `title`, `content`, `id`.
- Status is a single-select field whose **options vary per project** (project 5
  uses `Todo`/`In Progress`/`Done`; no guaranteed `Blocked`). Discover options
  via `gh project field-list`.
- There is **no guaranteed "Points" number field**; story points may live in a
  number field, in the issue body (`**Story Points**: N`), or in a `Priority`
  single-select. Contract: discover fields via `gh project field-list`; treat
  Points as `N/D` when no number-type field exists.
- The token already carries the `project` scope (`gh auth status` shows it).

Constraint from ADR-0005: the factory already requires **Node + Git for
Windows**, so `gh` via Bash is portable on all three OSes without adding a
prerequisite.

## Decision

**Replace the Jira MCP integration with the `gh` CLI driven through Bash.** No
new MCP server. The PM resolves the project once at startup from
`GITHUB_PROJECT_OWNER` + `GITHUB_PROJECT_NUMBER` (asking the user via the
`question` tool when missing), writes a `docs/project.md` with the resolved
field IDs, and every subagent reads the project through `gh project view` /
`item-list`. User stories become **GitHub Issues** added to the project.

Specifics:

1. **Transport:** `gh project …` / `gh issue …` shell commands, invoked by
   agents that already hold a Bash tool grant (PM, QA, Reporting). This uses the
   user's existing GitHub auth; no per-project token to store.
2. **Identifier scheme:** `owner` + `number` (e.g. `manuelcorvalan` + `5`).
   Human-facing story IDs stay `US-###` as a label/title prefix; the machine
   identifier is the issue URL/number.
3. **Item = GitHub Issue.** Stories are real issues (`gh issue create` in the
   linked repo, then `gh project item-add`), not draft issues, because issues
   carry a stable URL, comments, labels, and body — needed for acceptance
   criteria, design-artifact attachment, and `STORY_REQUEST` cross-reference.
   Draft issues (`gh project item-create`) are the fallback when no repo is
   linked.
4. **Status and points:** resolved via `gh project field-list`, never assumed.
   Status is a single-select field whose options vary per project, so the PM
   records the option IDs (not names) in `docs/project.md`. Points exist only
   when `field-list` shows a number-type field; otherwise story points live in
   the issue body (`**Story Points**: N`) or a `Priority` single-select and are
   reported `N/D`. On `item-list`, `--format json` is used alone (no
   `--field`/`--field-id`); values are read from the lowercase JSON keys.
5. **Auth scope:** `project` (already present on this machine). Enforced by
   preflight; the one-time command is `gh auth refresh -s project`.

### Signed contract (commands)

```sh
# Discover fields first: Status options + whether a number-type Points field exists
gh project field-list <NUMBER> --owner <OWNER> --format json

# Full item list — --format json ALONE (never with --field/--field-id)
gh project item-list <NUMBER> --owner <OWNER> --format json
# JSON keys are lowercase (status, priority, title, content, id);
# content.type is "Issue" or "DraftIssue".

# Status change — one field per call; option ID from field-list
gh project item-edit --project-id <PROJECT_ID> --id <ITEM_ID> \
  --field-id <STATUS_FIELD_ID> --single-select-option-id <OPTION_ID>

# Points change — only if field-list showed a number-type Points field
gh project item-edit --project-id <PROJECT_ID> --id <ITEM_ID> \
  --field-id <POINTS_FIELD_ID> --number <SP>
# else write story points into the issue body: **Story Points**: N

# Real issue (requires a linked repo)
gh issue create <REPO> --title "..." --body "..."
gh project item-add <NUMBER> --owner <OWNER> --url <ISSUE_URL>

# Draft-item fallback (no linked repo)
gh project item-create <NUMBER> --owner <OWNER> --title "..." --body "..."
```

## Consequences

**Positive**
- Zero new dependency: `gh` is installed, authed, and cross-platform under the
  existing Git Bash prerequisite (ADR-0005). No MCP schema/context cost.
- One identity surface: GitHub auth replaces Jira email + API token + base URL,
  so fewer secrets in `.env`.
- The project is visible to *every* subagent via `gh project view/item-list`
  with only two env vars — satisfies requirement 4 with no per-agent grants.
- Reversible: moving back to Jira (or to a future MCP) is a config revert plus
  this ADR's supersession; the item↔story mapping is one file (`docs/project.md`).

**Negative**
- **Loss of the Jira changelog.** GitHub Projects v2 exposes no transition
  history through `gh project`. Lead time (PRD→prod), cycle time by phase,
  first-pass yield, and rework rate — all computed from Jira changelog — can no
  longer be derived from the project. They degrade to *unavailable* or to a
  best-effort reconstruction from issue timeline events
  (`gh issue view --json timelineItems`), which does not capture the same
  state machine. Throughput remains computable from `item-list`; story points
  are computable only when `field-list` exposes a number field, else they fall
  back to the issue body or `N/D`.
  See `docs/metrics.md` for the per-KPI impact.
- No native attachment field. Design artifacts are linked by URL in the issue
  body or as issue comments rather than Jira-style uploaded attachments.
- `gh project item-edit` updates a non-draft issue one field at a time; a
  status+points change is two calls.
- `gh project` requires a linked repository for real issues; draft-only
  projects lose comments/labels.

**Follow-ups**
- Port `bin/jira-check` → `bin/gh-project-check`; rewrite `bin/sprint-report`
  preconditions and prompt.
- Update the PM workflow (`agents/pm.md`, `.claude/CLAUDE.md`,
  `claude/pm-context.md`, `claude/skills/pm/SKILL.md`, `commands/pm.md`,
  `claude/commands/pm.md`) to ask for the project and use `gh project`.
- Update the Reporting agent + `commands/report.md` to query `gh project
  item-list --format json` instead of JQL.
- Rewrite `docs/metrics.md` to mark changelog-dependent KPIs degraded.
- Update templates (`offline-backlog`, `prd`, `design-artifact`) and
  `STANDARDS.md` §5 attachment step.
- Security: confirm no Jira secrets remain in `.env`; `git` history is out of
  scope (secrets were always in gitignored `.env`).

## Alternatives considered

- **github-mcp-server (MCP)** — richer tool surface, model-native tool calls;
  rejected because it adds an install + tool-schema context cost, needs a
  separate PAT, and duplicates what the authed `gh` CLI already does. It also
  does not remove the "how do subagents see the project" problem.
- **GraphQL API directly (`projectV2` queries)** — most flexible, single source
  of truth, no CLI dependency; rejected because it needs hand-written queries,
  a token with `read:project`/`project` scopes, and more code to maintain for
  no gain over `gh` at this scale.
- **Keep Jira MCP alongside GitHub Projects** — no migration risk, gradual;
  rejected because the user asked for replacement, and running both doubles the
  secret + config + tool surface.
- **`gh` CLI via Bash (chosen)** — zero new dependency, already authed, portable
  under the ADR-0005 Git Bash prerequisite, smallest change.
