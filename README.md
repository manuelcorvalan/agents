# opencode-agents v3

Software factory para [OpenCode](https://opencode.ai) y [Claude Code](https://claude.ai/code): 18 agentes especializados que llevan un proyecto desde la idea hasta el release, con gates de calidad y artefactos revisables.

Mismo repo. Mismos agentes. Dos plataformas.

---

## Cómo funciona

```
Idea
 ├─ /business ──> BUSINESS.md
 ├─ /po ────────> PRD.md
 └─ /pm ────────> coordina todo el equipo

/pm
 1. Preflight: saldo DeepSeek + token Jira
 2. PO define backlog y DoR
 3. PM actualiza el Manual de Requerimientos
 4. Architect diseña ADRs y contratos
 5. Diseño produce artefactos → PM + PO revisan
 6. Backend / Frontend / Database implementan
 7. QA prueba, mide y verifica el DoD
 8. Code review → Security → Release
```

El PM **no implementa**: coordina, valida gates y delega.

---

## Preflight del PM

Antes de gastar tokens o crear tickets, el PM corre dos verificaciones:

```bash
~/.config/opencode/bin/deepseek-balance --json   # 0 saldo / 2 sin saldo / 3 desconocido
~/.config/opencode/bin/jira-check --json         # 0 ok / 1 falta config / 2 credencial inválida / 3 red
```

| Situación | Qué hace el sistema |
|---|---|
| **Sin saldo DeepSeek** | Delega a `free/<agente>` sobre `opencode/deepseek-v4.1-flash-free`. Si el PM está en pago sin saldo, usá el agente `free/pm` o cambiá `/models`. |
| **Sin token Jira** | PM pide `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_BASE_URL`, los guarda en `.env` sin imprimirlos y pide `direnv allow`. |
| **Jira no disponible** | Genera el backlog en `docs/backlog/OFFLINE-BACKLOG-<fecha>.md` y lo sincroniza después. |
| **Solo PM y QA** | Pueden crear user stories. Los demás agentes devuelven `STORY_REQUEST` al PM. |

---

## Agentes

### Producto y coordinación

| Agente | Modo | Modelo | Rol |
|---|---|---|---|
| `pm` | primary | pro | Coordina, valida gates, delega, mantiene el manual |
| `po` | all | pro | Visión, backlog, criterios de aceptación, DoR |
| `business` | all | pro | Caso de negocio, métricas, riesgos, roadmap |

### Ingeniería y diseño

| Agente | Modo | Modelo | Rol |
|---|---|---|---|
| `architect` | subagent | pro | ADRs, contratos de módulos, ERD, deuda técnica |
| `backend` | subagent | flash | APIs, lógica de servidor, auth |
| `frontend` | subagent | flash | UI, estado, integración |
| `database` | subagent | flash | Schemas, migraciones, queries |
| `web-design` | subagent | flash | Wireframes, mockups, design system, artefactos |
| `data-analyst` | subagent | flash | Análisis, reportes, visualizaciones |

### Calidad, entrega y soporte

| Agente | Modo | Modelo | Rol |
|---|---|---|---|
| `qa` | subagent | flash | Test plans, tests, DoD, medición de éxito |
| `security` | subagent | flash | Threat modeling, secret-scan, dependency audit |
| `devops` | all | pro | Stack, CI/CD, deploy, installation guide |
| `release-manager` | subagent | flash | Semver, changelog, release notes, rollback |
| `tech-writer` | subagent | flash | API docs, runbooks, changelog |
| `reporting` | subagent | flash | Reportes de estado y sprint desde Jira |

### Cavecrew

| Agente | Modo | Modelo | Rol |
|---|---|---|---|
| `cavecrew-investigator` | subagent | flash | Localiza código, read-only |
| `cavecrew-builder` | subagent | flash | Edita 1-2 archivos, sin refactors grandes |
| `cavecrew-reviewer` | subagent | flash | Review de diff con severidades |

> **Free twins**: cada agente tiene una copia `free/<agente>` con el mismo rol sobre el modelo gratuito. Se activan cuando no hay saldo DeepSeek.

---

## Comandos

| Comando | Qué hace |
|---|---|
| `/po` | Define o refina la visión del producto |
| `/business` | Construye el caso de negocio |
| `/pm` | Coordina el proyecto completo |
| `/devops` | Ejecuta tareas de infraestructura y deploy |
| `/report` | Genera un reporte desde Jira |

---

## Instalación rápida — OpenCode

```bash
git clone https://github.com/manuelcorvalan/agents.git ~/agents

# Enlazar agentes, comandos y scripts
ln -s ~/agents/agents   ~/.config/opencode/agents
ln -s ~/agents/commands ~/.config/opencode/commands
ln -s ~/agents/bin      ~/.config/opencode/bin

# Credenciales
cd ~/agents
cp .env.example .env
# Editar .env
direnv allow .
```

Opcional, para inicializar un proyecto:

```bash
bin/factory-init ~/mi-proyecto
```

Esto enlaza la factory, copia plantillas y crea `docs/design`, `docs/qa`, `docs/backlog` y `docs/operations`.

---

## Instalación — Claude Code

```bash
# .claude/ debe vivir dentro del proyecto
ln -s ~/agents/.claude ~/mi-proyecto/.claude
```

`.claude/agents/` contiene wrappers mínimos que apuntan a las definiciones canónicas en `agents/`. No se duplican roles.

---

## Variables de entorno

```bash
DEEPSEEK_API_KEY=sk-...

JIRA_EMAIL=tu-email@ejemplo.com
JIRA_API_TOKEN=tu-token-de-atlassian
JIRA_BASE_URL=https://tu-espacio.atlassian.net

# Opcional
CONTEXT7_API_KEY=
```

Nunca se hardcodean secretos. Se cargan con `direnv` o:

```bash
set -a && source .env && set +a && opencode
```

---

## Modelos y fallback

| Modelo | Uso |
|---|---|
| `deepseek/deepseek-v4-pro` | PM, PO, Business, Architect, DevOps |
| `deepseek/deepseek-flash` | Agentes técnicos y cavecrew |
| `opencode/deepseek-v4.1-flash-free` | Fallback gratuito (`free/*`) |

Regla: si `deepseek-balance` devuelve `exit 2`, el PM delega a `free/<agente>`. Ningún agente cambia su propio modelo en caliente.

---

## Artefactos y carpetas

| Carpeta | Contenido |
|---|---|
| `docs/design/<US-ID>/` | Wireframes, mockups, ERD, contratos |
| `docs/qa/` | Test plans y medición de éxito |
| `docs/backlog/` | Backlog offline mientras Jira no está configurado |
| `docs/operations/` | Installation guide y runbooks |
| `docs/adr/` | Decisiones de arquitectura |
| `templates/` | Plantillas canónicas de todos los artefactos |

El **Manual de Requerimientos** es `PRD.md`: actores, RF, RNF, artefactos aprobados, modelo de datos, stack, deploy, tests y log de iteraciones.

---

## Gates

| Gate | Owner | Bloquea si |
|---|---|---|
| DoR | PO define / PM valida | La story no está lista |
| Diseño | Architect | No hay ADR ni contrato |
| Artefactos | PM + PO | No hay aprobación de ambos |
| Code review | `cavecrew-reviewer` | Hay findings 🔴 |
| DoD | QA | Falta evidencia o test |
| Security | Security | Hay hallazgo crítico |
| Release | Release Manager | Algún gate está en rojo |

Detalle completo en [`STANDARDS.md`](STANDARDS.md).

---

## MCP

| Servidor | Para qué |
|---|---|
| **Jira** | Backlog, tickets, workflow, adjuntos |
| **CodeGraph** | Símbolos, call paths y blast radius |
| **Context7** | Documentación actualizada de librerías |
| **Repomix** | Empaquetar un repo grande en un archivo |
| **Mermaid** | Diagramas de flujo, secuencia y ER |
| **Excalidraw** | Wireframes y sketches editables |

Permisos por agente en [`opencode.json`](opencode.json).

---

## Estructura

```
agents/          definiciones canónicas
agents/free/     twins con modelo gratuito
commands/        slash commands
templates/       artefactos canónicos
bin/             factory-init, deepseek-balance, jira-check
docs/            adr, design, qa, backlog, operations, kb
opencode.json    MCP + permisos por agente
STANDARDS.md     DoD, DoR y gates
```

---

## Troubleshooting

**Los agentes no aparecen**

```bash
ls -la ~/.config/opencode/agents
ln -sfn ~/agents/agents ~/.config/opencode/agents
```

**Jira no responde**

```bash
~/.config/opencode/bin/jira-check --json
direnv allow .
```

**No hay saldo DeepSeek**

```bash
~/.config/opencode/bin/deepseek-balance --json
```

Usá `free/pm` o seleccioná `opencode/deepseek-v4.1-flash-free` en `/models`.

---

## Mantenimiento

```bash
cd ~/agents
git pull
~/.config/opencode/bin/deepseek-balance --self-test
~/.config/opencode/bin/jira-check --self-test
```

Reiniciá OpenCode después de cambiar agentes o configuración.
