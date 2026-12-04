# ADR-0004: No build step — N/A

- **Status:** accepted
- **Date:** 2026-11-23
- **Deciders:** DevOps
- **Related:** `templates/ci.yml` (build job, commented out; was `.github/workflows/ci.yml` until BOOT-018 gave the factory its own CI), IMP-017

## Context

The CI pipeline template (`templates/ci.yml`) ships a `build` job in a
commented-out state, to be enabled "if your stack builds". The opencode-agents
factory repo is a collection of agent/command definitions, Markdown, YAML, and
shell scripts — no `package.json`, no compiled artifact, no distributable. There
is nothing to compile, bundle, or package before release. The decision needed is
whether to enable the `build` job with a working command or record that a build
step does not apply.

## Decision

We will not enable a `build` job. The repo has no buildable artifact, so the
build step is recorded as **N/A**. The `build` job in `templates/ci.yml`
stays commented out with its `# ADAPT:` marker, and this ADR is the durable
record of why. The release gate's `build` column is satisfied vacuously: there
is no build to be red.

## Consequences

- **Positive:** no fake `npm run build` that fails or misleads; pipeline stays
  honest about what it actually validates (lint, test, secret-scan, audit).
- **Negative:** if the factory ever gains a buildable artifact (e.g. a CLI
  package), this decision must be revisited and the `build` job enabled.
- **Follow-ups:** none. Reopen this ADR only when a compiled/packageable
  artifact is introduced.

## Alternatives considered

- **Enable `build` with `npm run build`** — trivial, but the repo has no
  `package.json` and nothing to build; it would fail or be a no-op. Rejected.
- **Remove the `build` job entirely** — would drop the template guidance for
  downstream projects that DO build. Rejected; keep the commented template.
