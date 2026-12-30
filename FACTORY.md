# FACTORY.md — contexto compartido de la software factory

Auto-cargado por todos los agentes (OpenCode: `opencode.json` `instructions`; Claude Code: el PM lo lee y lo pasa en delegación). Leé esto antes de trabajar.

## Proyecto activo

- El proyecto de GitHub Projects activo vive en `docs/project.md` (owner + número + field IDs) o en env `GITHUB_PROJECT_OWNER` / `GITHUB_PROJECT_NUMBER`.
- Antes de cualquier `gh project` call: leé `docs/project.md` y corré `gh project field-list` para resolver Status y sus opciones. **No asumas nombres de campo ni opciones.**

## Formato de reporte (obligatorio al PM)

Devolvé siempre: `archivos cambiados | tests | riesgos | veredicto DONE/NOT DONE | STORY_REQUEST?`.

Si detectás un bug, story faltante o scope gap: devolvé `STORY_REQUEST` (problema + evidencia + AC propuesta + prioridad). No crees stories ni issues.

## Ownership (para paralelizar sin colisiones)

| Dominio | Agente dueño |
|---|---|
| `opencode.json`, `.claude/settings.json`, `.mcp.json`, `bin/`, `.github/` | devops |
| `agents/*.md`, `.claude/`, `claude/` (definiciones + capa Claude) | backend |
| `agents/reporting.md`, `docs/metrics.md` | data-analyst |
| `templates/`, `README.md`, `PRD.md`, `STANDARDS.md`, `CLAUDE.md`, `BUSINESS.md` | tech-writer |
| `docs/adr/` | architect |

## Convenciones

- Interno agente↔agente: terse (caveman). Al usuario: claro, sin caveman.
- Solo PM y QA crean user stories.
- `ponytail`: cambio mínimo que resuelve, sin sobre-ingeniería.
