<!--
  TEMPLATE CANÓNICO: Design Artifact
  Fuente: templates/design-artifact.md — software factory opencode-agents
  Owner: Web Design / Architect (agentes de diseño)
  Uso: copiar por artefacto dentro de docs/design/<US-ID>/.
  Review: PM + PO. Nada se implementa sin estado APPROVED.
-->

# Design Artifact: <US-### / nombre>

- **Story**: <US-###>
- **Owner (design)**: <web-design / architect / data-analyst>
- **Tipo**: <wireframe / mockup / flow / design-system / ERD / API contract / otro>
- **Estado**: <draft | in_review | changes_requested | approved>
- **Iteración**: <n>
- **Fecha**: <ISO-8601>

## Input inicial

<!-- De dónde salió la idea. Si el usuario no dio nada, registrar qué se preguntó. -->
- **Fuente**: <imagen Figma / URL / CSS / sketch / descripción / ninguna>
- **Referencia**: <link o ruta>
- **Skill/plugin usado**: <excalidraw / mermaid / generate_image / browser / ninguno>
- **Pregunta al usuario**: <qué se preguntó si faltaba input>

## Archivos

<!-- Rutas relativas al repo. Incluir capturas y fuentes editables. -->
| Archivo | Formato | Qué muestra |
|---------|---------|-------------|
| `docs/design/<US>/<archivo>.png` | PNG | <pantalla / flujo> |
| `docs/design/<US>/<archivo>.excalidraw` | Excalidraw | <fuente editable> |
| `docs/design/<US>/tokens.css` | CSS | <tokens / estilos> |

## Decisiones de diseño

- **Layout**: <...>
- **Componentes**: <...>
- **Tokens** (color, spacing, tipografía): <...>
- **Estados**: <default / hover / active / disabled / error / loading / empty>
- **Accesibilidad**: <contraste, foco, teclado, WCAG>

## Criterios de aceptación del artefacto

- [ ] Cubre todos los AC de la story
- [ ] Respeta el stack y contratos del Architect
- [ ] Es implementable por Frontend sin ambigüedad
- [ ] Incluye estados y responsive

## Review PM + PO

| Iteración | Reviewer | Veredicto | Feedback | Fecha |
|-----------|----------|-----------|----------|-------|
| 1 | PM | <approved / changes_requested> | <...> | <ISO> |
| 1 | PO | <approved / changes_requested> | <...> | <ISO> |

## GitHub Project

- **Issue**: <URL del issue / #<n> / `offline`>
- **Comment**: <link al review / feedback en el issue>

<!--
  Regla: si PM y PO no aprueban, el artefacto vuelve a draft con feedback.
  Si aprueban, PM vincula el artefacto al issue del proyecto de GitHub (por URL en el body o comentario) y delega implementación a Frontend/Backend.
-->
