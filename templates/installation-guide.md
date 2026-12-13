<!--
  TEMPLATE CANÓNICO: Installation Guide
  Fuente: templates/installation-guide.md — software factory opencode-agents
  Owner: DevOps (agents/devops.md)
  Uso: copy to docs/operations/INSTALLATION.md after the user confirms the
       deployment target. Deployment target and stack live in the PRD too.
-->

# Installation Guide: <proyecto>

- **Versión**: <vX.Y.Z>
- **Owner**: DevOps
- **Fecha**: <ISO-8601>
- **Target de despliegue**: <local / VPS / AWS / GCP / Azure / Vercel / otro>
- **Confirmado por el usuario**: <sí / no — fecha>

## Stack

<!-- Debe coincidir con la sección Technology Stack del PRD. -->
| Capa | Tecnología | Versión | Justificación |
|------|------------|---------|---------------|
| Frontend | <...> | <...> | <...> |
| Backend | <...> | <...> | <...> |
| Base de datos | <...> | <...> | <...> |
| Infra / deploy | <...> | <...> | <...> |
| Observabilidad | <...> | <...> | <...> |

## Requisitos previos

- <runtime / CLI / cuenta / permisos>
- <variables de entorno requeridas — nombres, nunca valores>

## Instalación

```bash
# 1. Clonar
<comando>

# 2. Dependencias
<comando>

# 3. Configuración
<comando>

# 4. Base de datos / migraciones
<comando>

# 5. Build
<comando>
```

## Ejecución local

```bash
<comando>
```

## Despliegue

```bash
# target: <target confirmado>
<comando o pipeline>
```

## Verificación

- [ ] Health check responde <URL / comando>
- [ ] Migraciones aplicadas
- [ ] Variables de entorno cargadas
- [ ] Logs sin errores críticos
- [ ] Rollback probado

## Rollback

```bash
<comando para volver a la versión anterior>
```

## Troubleshooting

| Síntoma | Causa probable | Acción |
|---------|----------------|--------|
| <...> | <...> | <...> |

<!--
  Regla: no escribir este documento sin la confirmación del usuario sobre
  dónde desplegar. Si no confirma, dejar la sección "Target" como pendiente
  y no inventar un proveedor.
-->
