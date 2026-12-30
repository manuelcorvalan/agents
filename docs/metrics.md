# docs/metrics.md — Catálogo de KPIs de la software factory

Fuente de verdad de las métricas del equipo. Define **qué** medimos, **cómo** se
calcula, **de dónde** sale el dato, el **target** y la **frecuencia**.

- **Owner:** Reporting (`agents/reporting.md`) — extrae, calcula y publica.
- **Consumidor:** PM (`agents/pm.md`) — usa el panel para decidir y reportar.
- **Relacionado:** `STANDARDS.md` (gates/DoD), `docs/kb/` (retro/post-mortem), `agents/release-manager.md` (cierre de release).

> Convenciones (ADR-0006): la fuente es **GitHub Projects** vía `gh` CLI. `O` =
> `GITHUB_PROJECT_OWNER`, `N` = `GITHUB_PROJECT_NUMBER`. Fuente base:
> `gh project item-list <N> --owner <O> --format json` (`--format` no se puede
> combinar con `--field`/`--field-id`: gh falla con "cannot use --format with
> --field or --field-id"). Pedir `--format json` solo y leer los campos del JSON.
> Las claves del JSON son minúsculas: `status`, `priority`, `title`, `content`,
> `id`; `content.type` es `"DraftIssue"` o `"Issue"`.
> Descubrir los campos con `gh project field-list <N> --owner <O> --format json`
> → `{"fields":[{"id","name","type","options"?}]}`. Nunca asumir `Points` ni
> `Status`.
> Los **status names son las `options` del single-select** del proyecto
> (case-sensitive) y varían por proyecto (proyecto 5: `Todo`, `In Progress`,
> `Done`; no hay `Blocked`) — validar contra `field-list` antes de reportar.
> **Story points:** usar un campo numérico solo si `field-list` lo muestra; si no,
> leer el body del issue (`**Story Points**: N`); si tampoco existe, reportar
> `N/D`.
> GitHub Projects v2 **no tiene changelog** (no hay historial de transiciones):
> los KPIs que dependen de transiciones se marcan **DEGRADED** y se reportan
> `N/D — changelog no disponible`, nunca se estiman.

---

## 1. Resumen del catálogo

| KPI | Fórmula (resumen) | Fuente | Target | Frecuencia |
|---|---|---|---|---|
| Throughput (stories) | count stories Done en el sprint | `item-list --format json`: `Status = Done` | Trend ↑ / baseline | Por sprint |
| Throughput (story points) | Σ story points de stories Done | `item-list --format json`: `Status = Done` + campo numérico descubierto (`field-list`), si no body `**Story Points**`, si no `N/D` | Trend ↑ / baseline | Por sprint |
| Lead time (PRD→prod) | releaseDate(fixVersion) − created(story/PRD) | **DEGRADED** — `N/D — changelog no disponible` | ≤ 10 días | Por release |
| Cycle time por fase | avg(entrada fase N+1 − entrada fase N) | **DEGRADED** — `N/D — changelog no disponible` | ≤ 2 días/fase | Por sprint |
| First-pass yield (FPY) | 1 − (stories con rework / stories Done) | **DEGRADED** — `N/D — changelog no disponible` | ≥ 80% | Por sprint |
| Defectos escapados | count bugs `escaped` creados post-release | GitHub Issues: `gh issue list --label escaped` | 0 por release | Por release |
| Rework rate | stories devueltas de Review/QA / stories Done | **DEGRADED** — `N/D — changelog no disponible` | ≤ 15% | Por sprint |
| Cobertura promedio | avg(line coverage) y avg(branch coverage) | CI coverage report | ≥ 80% | Por sprint |
| Tokens por agente | tokens in/out por agente | skill `caveman-stats` | Trend ↓ / presupuesto | Por sprint |
| Costo por agente | tokens × tarifa (o flat-rate) | `caveman-stats` + billing | Dentro de presupuesto | Por sprint |

---

## 2. KPIs de entrega

### 2.1 Throughput — stories
- **Definición:** cantidad de stories que quedan en `Done` dentro de la ventana del sprint.
- **Fórmula:** `count(stories con Status = Done en la ventana del sprint)`.
- **Fuente:** GitHub Projects vía `gh project item-list`.
  ```bash
  gh project field-list <N> --owner <O> --format json   # descubrir Status y sus options
  gh project item-list <N> --owner <O> --format json > items.json
  # filtrar items con status == "Done" (option descubierta) y aplicar la ventana del sprint
  ```
- **Target:** establecer baseline en el primer sprint y perseguir tendencia creciente sostenida.
- **Frecuencia:** por sprint (al cierre).
- **Owner:** Reporting.

### 2.2 Throughput — story points
- **Definición:** suma de story points de las stories completadas en el sprint.
- **Fórmula:** `Σ story points(stories Done del sprint)`, con la primera fuente disponible: campo numérico descubierto → body del issue `**Story Points**` → `N/D`.
- **Fuente:** GitHub Projects vía `gh project item-list`. Descubrir los campos con `gh project field-list <N> --owner <O> --format json`; NO asumir `Points` (el proyecto 5 no tiene campo numérico de puntos; tiene `Priority` P0/P1/P2).
  ```bash
  gh project field-list <N> --owner <O> --format json
  gh project item-list <N> --owner <O> --format json > items.json
  # 1. si field-list muestra campo numérico: sumar ese campo en los items con status == "Done"
  # 2. si no: gh issue view <num> --json body | grep -oE '\*\*Story Points\*\*: *[0-9]+'
  # 3. si no: reportar "N/D"
  ```
- **Target:** trend ↑ / baseline por sprint. **Asunción obligatoria:** indicar de dónde salieron los puntos (campo numérico, body, o `N/D`) y si las stories tienen estimación; sin estimación, reportar solo throughput en stories.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

### 2.3 Lead time (PRD→prod) — DEGRADED
- **Estado:** **DEGRADED** — `N/D — changelog no disponible`.
- **Definición:** tiempo total desde que se crea la story/PRD hasta que llega a producción (primer release que la incluye).
- **Fórmula:** `releaseDate(fixVersion) − created(story)`; para PRD→prod usar `created(PRD/epic)` como origen.
- **Fuente:** ninguna utilizable. GitHub Projects v2 no expone historial de transiciones (changelog); `gh project item-list` solo da el estado actual y `content.createdAt`, no la fecha de llegada a producción. **No estimar** (ADR-0006).
- **Target:** ≤ 10 días (ajustar por tipo de producto).
- **Frecuencia:** por release.
- **Owner:** Reporting + Release Manager.

### 2.4 Cycle time por fase — DEGRADED
- **Estado:** **DEGRADED** — `N/D — changelog no disponible`.
- **Definición:** tiempo medio que una story pasa en cada fase del workflow (`To Do → In Progress → In Review → QA → Done`).
- **Fórmula:** por issue, `t(entrada fase N+1) − t(entrada fase N)`; luego promedio por fase.
- **Fuente:** ninguna utilizable. Requiere timestamps de entrada a cada fase (changelog), que GitHub Projects v2 no provee vía `gh project`. **No estimar** (ADR-0006).
- **Target:** ≤ 2 días por fase (ajustar); foco en detectar la fase cuello de botella.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

---

## 3. KPIs de calidad

### 3.1 First-pass yield (FPY) — DEGRADED
- **Estado:** **DEGRADED** — `N/D — changelog no disponible`.
- **Definición:** % de stories que pasan QA/review al primer intento, sin loop de rework.
- **Fórmula:** `FPY = 1 − (stories con rework / stories Done)`.
- **Fuente:** ninguna utilizable. Ambas cohortes (rework y Done) requieren transiciones `In Review/QA → In Progress`, que no existen sin changelog. **No estimar** (ADR-0006).
- **Target:** ≥ 80%.
- **Frecuencia:** por sprint.
- **Owner:** QA + Reporting.

### 3.2 Defectos escapados a prod
- **Definición:** bugs detectados en producción después de un release, no capturados por QA.
- **Fórmula:** `count(bugs con label escaped creados después de la fecha del release)`.
- **Fuente:** GitHub Issues vía `gh issue list`.
  ```bash
  gh issue list --state all --label escaped --json number,title,createdAt
  # filtrar createdAt >= <release-date>
  ```
- **Target:** 0 por release.
- **Frecuencia:** por release (ventana de observación post-deploy).
- **Owner:** QA + Reporting.

### 3.3 Rework rate — DEGRADED
- **Estado:** **DEGRADED** — `N/D — changelog no disponible`.
- **Definición:** % de stories devueltas desde review/QA a desarrollo (incluye reaperturas).
- **Fórmula:** `stories devueltas / stories Done` (misma cohorte del sprint).
- **Fuente:** ninguna utilizable. Requiere transiciones `In Review/QA → In Progress` y cambios de resolution, no disponibles sin changelog. **No estimar** (ADR-0006).
- **Target:** ≤ 15%.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

### 3.4 Cobertura promedio
- **Definición:** cobertura media de tests (líneas y branches) de las stories mergeadas en el sprint.
- **Fórmula:** `avg(line coverage)` y `avg(branch coverage)` sobre los reportes de coverage de CI.
- **Fuente:** **CI coverage report** (sin cambios). El umbral por story vive en `STANDARDS.md` (DoD ≥ 80%).
- **Target:** ≥ 80% líneas y branches.
- **Frecuencia:** por sprint.
- **Owner:** QA + DevOps.

---

## 4. KPIs de costo (tokens)

### 4.1 Tokens por agente
- **Definición:** consumo real de tokens (in/out) por agente dentro del sprint.
- **Fórmula:** lectura directa del session log vía skill **`caveman-stats`** (sin estimación manual).
- **Fuente:** `caveman-stats` (hook mode-tracker). En OpenCode/DeepSeek marcar `N/D` y declarar la plataforma.
- **Target:** tendencia ↓ / dentro del presupuesto por sprint.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

### 4.2 Costo por agente
- **Definición:** costo monetario estimado del consumo por agente.
- **Fórmula:** `tokens × tarifa del modelo` (DeepSeek, por token) o flat-rate (suscripción Claude Code).
- **Fuente:** `caveman-stats` + billing del proveedor.
- **Target:** dentro del presupuesto definido por sprint.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

### 4.3 Ahorro por optimización
- **Definición:** tokens ahorrados por las capas de optimización (caveman, RTK, CodeGraph).
- **Fórmula:** diferencia reportada por `caveman-stats` / contadores de RTK y CodeGraph.
- **Fuente:** `caveman-stats` (ver `README.md` §Optimización de tokens).
- **Target:** tendencia ↑ en ahorro sin caída de calidad.
- **Frecuencia:** por sprint.
- **Owner:** Reporting.

---

## 5. Panel por sprint (formato de salida)

```
PANEL KPI — Sprint <N> (<inicio> → <fin>) — <owner>/<N> — Plataforma <OpenCode|Claude Code>
Throughput:      <n> stories / <sp> SP        target: trend ↑      PASS/FAIL
Lead time:       N/D — changelog no disponible  target: ≤10 días   DEGRADED
Cycle time:      N/D — changelog no disponible  target: ≤2d/fase   DEGRADED
FPY:             N/D — changelog no disponible  target: ≥80%       DEGRADED
Escapados:       <n> (release <tag>)           target: 0           PASS/FAIL
Rework:          N/D — changelog no disponible  target: ≤15%       DEGRADED
Cobertura:       <pct>% lines / <pct>% branches  target: ≥80%      PASS/FAIL
Tokens:          <in>/<out> — costo <$>        (por agente abajo)
Asunciones: <origen de points (campo numérico|body|N/D)? status names (field-list)? ventana?>
```

## 6. Loop de retro
Al cierre de cada release (`SHIPPED`), Reporting genera el **post-mortem**
(qué falló, causa raíz, acciones con owner y due date) y alimenta `docs/kb/`
(`lessons-learned.md`, siguiendo el formato de `docs/kb/README.md`). Si la
lección implica una regla vinculante, se propone un ADR en `docs/adr/`. Ver el
detalle del proceso en `agents/reporting.md` §Retro loop.
