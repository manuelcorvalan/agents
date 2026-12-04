# ADR-0003: MCP additions — Playwright (e2e/web-design) and a database MCP

- **Status:** proposed
- **Date:** 2026-11-23
- **Deciders:** Architect
- **Related:** `agents/qa.md`, `agents/web-design.md`, `agents/database.md`, `opencode.json`, [ADR-0002](0002-serena-vs-codegraph.md)

## Context

The factory currently wires five MCP servers: Jira, Context7, Repomix, Mermaid,
and Excalidraw. Two further integrations were proposed:

1. **Playwright MCP** (e.g. `@playwright/mcp`) — browser automation for
   end-to-end tests (QA) and visual verification during web design.
2. **A database MCP** (e.g. Postgres/MySQL/Supabase MCP) — live schema
   introspection and query access for the `database` agent.

Both would expand the tool surface and the fixed context every session carries.
At a 64k context, each added MCP server adds its tool schema to every agent that
is granted it, so adoption must clear a real, demonstrated need (same bar ADR-0002
applied to Serena).

## Decision

**Do not adopt either MCP server now.** Record both as evaluated-and-deferred:
re-open if a concrete gap materializes, with a narrow, role-scoped grant.

Rationale:

- **Playwright — no demonstrated gap.** QA already designs *and* implements e2e
  tests using the project's existing test framework (`agents/qa.md`); Web Design
  produces wireframes/design systems, not browser automation. No story currently
  requires browser-driven testing that the existing framework cannot express.
- **Database MCP — safety outweighs convenience.** The `database` agent already
  works through code, migrations, and Context7 docs. A live DB MCP would expose
  write/DDL access to the model, which is a destructive-op and credential-exposure
  surface that the migration/ORM flow deliberately avoids. Introspection gain is
  marginal while the schema is co-located in the repo.

## Consequences

**Positive**
- Tool surface and context cost stay unchanged.
- No new credential surface (DB MCP would need live connection strings).
- No new install surface (`npx` deps) to maintain and audit.

**Negative**
- e2e stays framework-bound; browser-specific visual checks (screenshots, layout
  diffs) are not available until this is revisited.
- Live-schema introspection is unavailable; the `database` agent reads the
  committed schema instead of the running database.

**Follow-ups**
- Re-open Playwright if a story requires browser automation the current e2e
  framework cannot do (e.g. visual-regression or cross-browser checks).
- Re-open the DB MCP only for **read-only** introspection against a non-prod
  schema, gated to the `database` agent, never with write/DDL access.
- If adopted, grant narrowly in `opencode.json` (`permission.<agent>`) rather
  than globally.

## Alternatives considered

- **Adopt Playwright now** — strong browser coverage; rejected because no story
  needs it yet and it adds install + schema cost against the 64k budget.
- **Adopt a DB MCP now** — live schema introspection and query convenience;
  rejected because write/DDL exposure and live credentials outweigh the gain
  while the schema lives in the repo.
- **Adopt both with read-only DB + Playwright for QA only** — scoped but still
  adds two tool surfaces before any demonstrated need; deferred until a story
  demands them.
