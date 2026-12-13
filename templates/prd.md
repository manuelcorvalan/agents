<!--
  TEMPLATE CANÓNICO: PRD / Manual de Requerimientos
  Fuente: templates/prd.md — software factory opencode-agents
  Owner: PM (agents/pm.md) con PO y DevOps. Se actualiza cada iteración.
  Uso: copiar, reemplazar placeholders <...>, borrar los comentarios de plantilla antes de commitear.
  Este documento ES el Manual de Requerimientos: funcionales, no funcionales,
  actores, artefactos aprobados, modelo de datos, stack y despliegue.
-->

# PRD / Manual de Requerimientos: <nombre-del-producto>

- **Versión**: <vX.Y.Z / iteración n>
- **Última actualización**: <ISO-8601>
- **Owner**: PM
- **Colaboradores**: PO, Architect, DevOps, QA

## 1. Product Vision

<!-- 1-3 frases. Qué es, para quién, qué problema resuelve. -->
<Descripción clara de la visión del producto.>

## 2. Actores

<!-- Quién usa el sistema y con qué permisos. Base para authz y user stories. -->
| Actor | Descripción | Necesidad principal | Permisos |
|-------|-------------|---------------------|----------|
| <actor> | <quién es> | <qué necesita> | <rol / permisos> |

## 3. Requerimientos Funcionales

<!-- Qué debe hacer el sistema. Numerados, verificables, ligados a stories. -->
| ID | Requerimiento | Story | Prioridad | Estado |
|----|---------------|-------|-----------|--------|
| RF-01 | <comportamiento> | US-### | <High/Med/Low> | <pending/done> |

## 4. Requerimientos No Funcionales

<!-- Performance, seguridad, disponibilidad, accesibilidad, compliance. -->
| ID | Categoría | Requerimiento | Métrica / target |
|----|-----------|---------------|------------------|
| RNF-01 | <performance / seguridad / UX / ...> | <...> | <...> |

## 5. Core Features (MVP)

<!-- Solo lo imprescindible para validar la hipótesis. Numeradas. -->
### 1. <Feature 1>
<Descripción breve + valor al usuario.>

### N. <Feature N>
<...>

## 6. Out of Scope (MVP)

- <Ítem fuera de alcance 1>
- <Ítem fuera de alcance 2>

## 7. Artefactos de diseño aprobados

<!-- Solo artefactos con estado APPROVED por PM + PO. Rutas reales.
     PM los adjunta al ticket de Jira con jira_attachments action=upload. -->
| Story | Artefacto | Archivo | Estado | Jira attachment |
|-------|-----------|---------|--------|-----------------|
| US-### | <wireframe / mockup / ERD> | `docs/design/<US>/<archivo>` | <approved> | <id / offline> |

## 8. Modelo de datos

<!-- ERD de alto nivel. El detalle vive en el ADR / migraciones. -->
```
<entidades, relaciones, ownership>
```

## 9. Stack tecnológico

<!-- DevOps propone según la naturaleza del proyecto. Confirmar con el usuario. -->
| Capa | Tecnología | Versión | Justificación |
|------|------------|---------|---------------|
| Frontend | <...> | <...> | <...> |
| Backend | <...> | <...> | <...> |
| Base de datos | <...> | <...> | <...> |
| Infra / deploy | <...> | <...> | <...> |

## 10. Despliegue

- **Target**: <local / VPS / AWS / GCP / Azure / Vercel / otro>
- **Confirmado por el usuario**: <sí / no — fecha>
- **Installation guide**: <`docs/operations/INSTALLATION.md` o pendiente>
- **Ambientes**: <dev / staging / prod>

## 11. Test y éxito

- **Test plans**: <`docs/qa/TEST-PLAN-*.md`>
- **Success measurement**: <`docs/qa/SUCCESS-*.md`>
- **Criterios de éxito**:
  1. <criterio medible>
  2. <criterio medible>

## 12. Log de iteraciones

| Iteración | Fecha | Cambios | Aprobado por |
|-----------|-------|---------|--------------|
| 1 | <ISO> | <alcance inicial> | <PM + PO> |

---

<!-- Checklist pre-entrega del PM/PO:
  [ ] Visión y actores definidos
  [ ] RF y RNF completos y verificables
  [ ] MVP acotado (out of scope explícito)
  [ ] Artefactos de diseño aprobados y enlazados
  [ ] Modelo de datos documentado
  [ ] Stack propuesto por DevOps y confirmado
  [ ] Target de despliegue confirmado por el usuario
  [ ] Test plans y criterios de éxito definidos
  [ ] Log de iteraciones actualizado
-->
