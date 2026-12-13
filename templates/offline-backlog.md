<!--
  TEMPLATE CANÓNICO: Offline Backlog (sin Jira)
  Fuente: templates/offline-backlog.md — software factory opencode-agents
  Owner: PM (agents/pm.md) / QA para test cases
  Uso: cuando JIRA_* no está configurado. Un bloque por story.
  Luego: PM lee este archivo y crea los issues con jira_issues action=create.
-->

# Offline Backlog: <proyecto>

- **Fecha**: <ISO-8601>
- **Motivo**: Jira no configurado (<variables faltantes>)
- **Estado de sync**: <pending | synced>
- **Proyecto Jira destino**: <PROJ>

## Convención de sync

- Cada bloque `### US-###` se convierte en un issue tipo `Story`.
- `summary` = título del bloque.
- `description` = descripción + AC + dependencias + artefactos.
- `labels` = `offline-backlog`, `<feature>`.
- Al sincronizar, escribir el `PROJ-###` en **Jira Key** y marcar `synced`.

---

### US-001 — <título>

- **Jira Key**: <pendiente / PROJ-###>
- **Prioridad**: <High / Medium / Low>
- **Story Points**: <1 / 2 / 3 / 5 / 8 / 13>
- **Labels**: <feature, ...>
- **Dependencias**: <N/A o lista>
- **Descripción**: As a <rol> I want <funcionalidad> so that <beneficio>.
- **Acceptance Criteria**:
  - [ ] AC-1: Given <...> When <...> Then <...>
  - [ ] AC-2: <...>
- **Artefactos de diseño**: <rutas en docs/design/ o N/A>
- **Test plan**: <ruta en docs/qa/ o N/A>

### US-002 — <título>

<!-- copiar bloque anterior -->

<!--
  Al terminar el sync:
  1. Crear cada issue con jira_search action=create_metadata primero.
  2. jira_issues action=create por story.
  3. Adjuntar artefactos con jira_attachments action=upload.
  4. Actualizar este archivo con Jira Key y estado synced.
-->
