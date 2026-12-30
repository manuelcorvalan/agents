<!--
  TEMPLATE CANÓNICO: Offline Backlog (sin GitHub Project configurado)
  Fuente: templates/offline-backlog.md — software factory opencode-agents
  Owner: PM (agents/pm.md) / QA para test cases
  Uso: cuando GITHUB_PROJECT_OWNER/GITHUB_PROJECT_NUMBER no está configurado. Un bloque por story.
  Luego: PM lee este archivo y crea los issues con `gh issue create` + `gh project item-add`.
-->

# Offline Backlog: <proyecto>

- **Fecha**: <ISO-8601>
- **Motivo**: GitHub Project no configurado (<variables faltantes: GITHUB_PROJECT_OWNER / GITHUB_PROJECT_NUMBER / GITHUB_PROJECT_URL>)
- **Estado de sync**: <pending | synced>
- **Proyecto destino**: owner `<GITHUB_PROJECT_OWNER>` · número `<GITHUB_PROJECT_NUMBER>` (<GITHUB_PROJECT_URL>)

## Convención de sync

- Cada bloque `### US-###` se convierte en un GitHub Issue tipo `Story`, agregado al proyecto.
- Título del issue = título del bloque.
- Body del issue = descripción + AC + dependencias + artefactos.
- `labels` = `offline-backlog`, `<feature>`.
- Al sincronizar, escribir la URL/número del item en **GitHub Item** y marcar `synced`.

---

### US-001 — <título>

- **GitHub Item**: <pendiente / URL del issue / #<n>>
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
  1. Crear cada issue:
     gh issue create --repo <owner>/<repo> --title "<título>" --body "<body>" --label offline-backlog
     (sin repo vinculado: gh project item-create <number> --owner <owner> --title "<título>" --body "<body>")
  2. Agregar cada issue al proyecto:
     gh project item-add <number> --owner <owner> --url <issue-url>
  3. Fijar campos del item (ver docs/project.md para los field IDs):
     gh project item-edit --id <item-id> --project-id <project-id> --field-id <status-field-id> --single-select-option-id <opt>
     gh project item-edit --id <item-id> --project-id <project-id> --field-id <points-field-id> --number <points>
     (o por nombre: --field "Status" --value "..." ; --field "Points" --number <n>)
  4. Vincular artefactos por URL en el body del issue o en un comentario (no hay campo de adjunto).
  5. Actualizar este archivo con la URL/ID del item y estado `synced`.
-->
