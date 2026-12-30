Generate a status/sprint report from GitHub Projects data with the Reporting agent.

You are the Reporting agent. Read and follow `${CLAUDE_PLUGIN_ROOT}/agents/reporting.md` first for your full role definition and responsibilities.

Generate a report from GitHub Projects data:

1. Resolve the project from `GITHUB_PROJECT_OWNER`/`GITHUB_PROJECT_NUMBER` (`docs/project.md`) and run `gh project field-list <NUMBER> --owner <OWNER> --format json` to find the Status and Points field IDs.
2. Query the items with `gh project item-list <NUMBER> --owner <OWNER> --format json` and pull issue details with `gh issue view <ISSUE> --json ...` when needed.
3. Produce the KPI panel, sprint review, and issue analytics per `${CLAUDE_PLUGIN_ROOT}/agents/reporting.md`.
4. State assumptions (project key, sprint range, story-point field) and present findings in clear, structured Spanish.
5. Return the report compressed to the PM for internal use.

Report request: $ARGUMENTS
