# opencode-agents v3

Software factory para [OpenCode](https://opencode.ai) y [Claude Code](https://claude.ai/code): 18 agentes especializados que llevan un proyecto de la idea al release, con gates de calidad y artefactos revisables. Mismo repo, mismos agentes, dos plataformas.

## Instalación

**OpenCode**

```bash
git clone https://github.com/manuelcorvalan/agents.git ~/agents
ln -s ~/agents/agents   ~/.config/opencode/agents
ln -s ~/agents/commands ~/.config/opencode/commands
ln -s ~/agents/bin      ~/.config/opencode/bin
cd ~/agents && cp .env.example .env   # editar credenciales
direnv allow .
```

**Claude Code**

```bash
ln -s ~/agents/.claude ~/mi-proyecto/.claude
```

Para inicializar un proyecto nuevo: `bin/factory-init ~/mi-proyecto`.

## Cómo funciona

Idea → `/business` → `/po` (PRD) → `/pm` coordina el equipo.

```mermaid
flowchart TB
    IDEA([Idea]) --> BIZ["business<br/>caso de negocio"]
    BIZ --> PO["po<br/>PRD + backlog"]
    PO --> PM["PM<br/>orquesta y valida gates"]
    PM --> G1{"DoR"}
    G1 --> ARCH["architect<br/>ADR + contratos"]
    ARCH --> WD["web-design<br/>artefactos"]
    WD --> G2{"PM + PO aprueban"}
    G2 --> IMPL["backend · frontend · database"]
    IMPL --> QA["qa<br/>tests + DoD"]
    QA --> CR["cavecrew-reviewer<br/>code review"]
    CR --> SEC["security<br/>threat model + audit"]
    SEC --> RM["release-manager<br/>semver + changelog"]
    RM --> TW["tech-writer<br/>docs + runbooks"]
```

El PM **no implementa**: coordina, valida gates y delega. Los técnicos corren como `subagent` (invocados con `task()`); `po`, `business` y `devops` son `all` (directos o como subagente). Solo `pm` y `qa` crean user stories.

## Agentes

| Agente | Rol |
|---|---|
| `pm` | Coordina, valida gates, delega |
| `po` | Visión, backlog, DoR |
| `business` | Caso de negocio, métricas, riesgos |
| `architect` | ADRs, contratos de módulos, ERD |
| `backend` · `frontend` · `database` | Implementación |
| `web-design` | Wireframes, design system |
| `data-analyst` | Análisis, reportes |
| `qa` | Tests, DoD, medición de éxito |
| `security` | Threat modeling, audits |
| `devops` | Stack, CI/CD, deploy |
| `release-manager` | Semver, changelog, rollback |
| `tech-writer` | Docs, runbooks |
| `reporting` | Reportes desde GitHub Projects |
| `cavecrew-investigator` · `-builder` · `-reviewer` | Localizar código · editar 1-2 archivos · review de diff |

Cada agente tiene un twin `free/<agente>` sobre el modelo gratuito (`opencode/deepseek-v4.1-flash-free`), activado cuando no hay saldo DeepSeek.

## MCP e integración

| Servidor | Para qué |
|---|---|
| **CodeGraph** | Símbolos, call paths, blast radius |
| **Context7** | Docs actualizadas de librerías |
| **Repomix** | Empaquetar un repo grande |
| **Mermaid** | Diagramas de flujo, secuencia y ER |
| **Excalidraw** | Wireframes editables |

Backlog y seguimiento van por **GitHub Projects** con la CLI `gh` (Bash), no por MCP ([ADR-0006](docs/adr/0006-github-projects-instead-of-jira.md)). Variables: `GITHUB_PROJECT_OWNER`, `GITHUB_PROJECT_NUMBER`, `GITHUB_PROJECT_URL`.

Permisos por agente ([`opencode.json`](opencode.json)):

| Agente | CodeGraph | Graphify | Context7 | Repomix | Mermaid | Excalidraw | GitHub Projects (gh) |
|---|---|---|---|---|---|---|---|
| `pm` | — | — | — | ✅ | ✅ | ✅ | ✅ |
| `po` | — | — | — | — | ✅ | ✅ | ◐ |
| `architect` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ◐ |
| `backend` · `frontend` · `database` | ✅ | ✅ | ✅ | — | — | — | ◐ |
| `data-analyst` | ✅ | ✅ | — | — | — | — | ◐ |
| `qa` | ✅ | ✅ | ✅ | — | — | — | ✅ |
| `web-design` | — | — | — | — | ✅ | ✅ | ◐ |
| `devops` | — | — | ✅ | — | — | — | ◐ |
| `security` | ✅ | ✅ | ✅ | — | — | — | ◐ |
| `tech-writer` | — | — | — | ✅ | ✅ | — | ◐ |
| `reporting` | — | — | — | — | — | — | ✅ |

✅ = escribe (`gh issue create`, `gh project item-add`, `gh project item-edit`) · ◐ = solo lectura (`gh project view`, `gh project item-list`). Los `free/<agente>` heredan la misma matriz.

`business`, `release-manager` y `cavecrew-*` no usan MCP.

Plugins globales: `ponytail` (cambio mínimo), `caveman` (compresión), `graphify` (knowledge graph). Control fino por agente en `opencode.json` y en `.claude/agents/*.md` (`tools:`).

## Referencias

- [`STANDARDS.md`](STANDARDS.md) — DoD, DoR y gates de calidad
- [`CLAUDE.md`](CLAUDE.md) — arquitectura de la factory (una definición, varias capas)
- `PRD.md` — manual de requerimientos
- `.env.example` — variables (`DEEPSEEK_API_KEY`, `GITHUB_PROJECT_*`, `CONTEXT7_API_KEY`)
