<!--
  TEMPLATE CANÓNICO: Success Measurement
  Fuente: templates/success-measurement.md — software factory opencode-agents
  Owner: QA (agents/qa.md)
  Uso: copiar por proyecto/iteración en docs/qa/SUCCESS-<iteración>.md.
  Mide el éxito con los casos de prueba y los criterios de aceptación.
-->

# Success Measurement: <proyecto / iteración>

- **Iteración / release**: <n / vX.Y.Z>
- **Owner**: QA
- **Fecha**: <ISO-8601>
- **Test plans**: <links a docs/qa/TEST-PLAN-*.md>

## Casos de prueba

| Story | Test plan | Casos | PASS | FAIL | Bloqueantes |
|-------|-----------|-------|------|------|-------------|
| US-### | `docs/qa/TEST-PLAN-US-###.md` | <n> | <n> | <n> | <n> |

## Definición de éxito

<!-- Copiar los criterios del PRD / Manual de Requerimientos y medirlos. -->
| # | Criterio de éxito | Métrica | Target | Resultado | Estado |
|---|-------------------|---------|--------|-----------|--------|
| 1 | <criterio> | <fórmula> | <target> | <valor> | <PASS / FAIL / N/A> |

## Cobertura de aceptación

| Story | AC totales | AC PASS | AC FAIL | Veredicto |
|-------|------------|---------|---------|-----------|
| US-### | <n> | <n> | <n> | <DONE / NOT DONE> |

## Calidad

- **Tests unit**: <n> (<PASS/FAIL>)
- **Tests integración**: <n> (<PASS/FAIL>)
- **Tests e2e**: <n> (<PASS/FAIL>)
- **Cobertura**: <línea %> / <rama %>
- **Defectos abiertos**: <n> (<criticidad>)
- **Regresiones**: <n>

## Veredicto

- **Éxito del proyecto**: <ALCANZADO / PARCIAL / NO ALCANZADO>
- **Justificación**: <2-3 líneas con evidencia>
- **Bloqueantes para release**: <n o ninguno>

<!--
  Reglas:
  - Un AC FAIL bloquea `done` de esa story.
  - Un criterio de éxito FAIL bloquea el release.
  - Sin evidencia (test plan ejecutado), el criterio es N/A, nunca PASS.
-->
