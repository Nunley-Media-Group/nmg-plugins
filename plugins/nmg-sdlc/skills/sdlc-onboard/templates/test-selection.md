# Selective Test & E2E Routing

Use this guide to keep Tier 2 verification fast and diff-scoped.

## Non-Runtime Paths (Skip Tier 2)

Changes confined to `docs/`, `steering/`, `README.md`, `.github/workflows/`, or `.agents/`
run no application code — skip heavy integration/E2E cases.

## Targeted Tier 2 Selection

| Changed Area | Focused Verification Command |
| --- | --- |
| `<api/routes/**>` | `<focused API integration test>` |
| `<mobile/lib/**>` | `<focused named integration test>` |

## When Full Suite (`Tier 3`) Is Justified

Reserve full multi-platform / full E2E runs for root app bootstrap changes, native build-config
updates, pre-release checks, or explicit user requests.
