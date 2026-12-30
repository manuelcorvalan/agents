# Business Case: opencode-agents — software factory

## Estrategia

Las agencias y consultoras entregan proyectos a clientes con deadline, proceso y trazabilidad: coordinar PM + especialistas + QA + release cuesta tiempo y gente. Los coding agents (Devin, Cursor, Copilot) ya resuelven el codeo; el gap que queda es la **orquestación con proceso auditable**.

Oportunidad: dar a esas agencias un equipo de agentes con el mismo proceso de software real (PM que coordina, PO, architect, QA, security, release, gates) y artefactos revisables, corriendo igual en OpenCode y Claude Code, gratis y open source. El valor no es "generar código rápido" sino "de idea a release con gates cumplidos y evidencia" — lo que una agencia necesita para facturar.

Posicionamiento: nicho. No competimos con coding agents; somos la capa de proceso encima de ellos.

## Target

- **Agencias / consultoras de software (5–50 devs)** — job-to-be-done: entregar proyectos a clientes con trazabilidad (backlog, gates, artefactos aprobados, release notes). Segmento primario.
- **Devs individuales** (secundario) — quieren el flujo PM + especialistas para proyectos propios sin montar la orquestación a mano.

## Propuesta de Valor

"Un equipo de agentes especializados con proceso de software real y artefactos revisables, multiplataforma (OpenCode + Claude Code)."

Diferenciador: gates de calidad (DoR / DoD / code review / security / release) y trazabilidad, no solo generación de código. Dos plataformas, un solo repo, mismos agentes.

## Métricas (KPIs)

| Métrica | Definición | Target | Frecuencia |
|---------|------------|--------|------------|
| Adopción | stars + installs + forks en GitHub | 100 stars / 50 installs | trimestral |
| Tiempo ahorrado | horas de dev por proyecto vs proceso manual | ≥ 30% menos | por proyecto |
| Calidad / consistencia | bugs escapados + % gates cumplidos por story | 0 🔴 escapados; DoD 100% | por release |
| Ingresos (aspiracional) | consultoría / onboarding pago encima del OSS | > 0 a 12 meses (validar) | trimestral |

## Riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|--------|--------------|---------|------------|
| Drift entre capas (agents/ vs .claude/ vs claude/) | alta | medio | generación de wrappers desde una fuente + `factory-init --check` en CI |
| Pérdida de contexto entre subagentes | alta | medio | contexto compartido auto-cargado (`docs/project.md` + FACTORY) |
| Changelog ausente en GitHub Projects | alta | medio | "discover, don't assume" + smoke test en vivo en DoD |
| Costo de modelos escala con adopción | media | medio | free twins (`free/*`) + gate de saldo |
| Adopción baja (nicho OSS) | media | alto | foco en agencias + casos de uso documentados + onboarding |

## Roadmap

| Fase | Alcance | Criterio de salida | Horizonte |
|------|---------|--------------------|-----------|
| Fase 1 — MVP | factory funcional, migración a GitHub Projects, docs y gates | un proyecto de ejemplo idea→release con todos los gates | en curso |
| Fase 2 — Robustez | matar drift (sync check), contexto auto-cargado, contrato de reporte estándar | CI verde + drift check 0 | 2–4 semanas |
| Fase 3 — Adopción | onboarding para agencias, casos de uso, smoke test en vivo | primeros usuarios externos + 100 stars | 3–6 meses |
