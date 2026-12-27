# Feature / Enhancement Issue Template

Use for `enhancement` issues. Keep the title concise and verb-first, ACs observable
Given/When/Then, and bodies free of generated `Depends on` lines (use official
GitHub `blocked-by` edges instead).

```markdown
## User Story

**As a** [specific software user or actor]
**I want** [observable action or capability]
**So that** [concrete outcome]

## Background

[Concise functional problem and user-visible context.]

## Current State

[Repository-grounded summary of existing behavior, relevant files, and the gap.]

## Impact Analysis

### Code & Functionality Impact

- **Impacted modules & files**: [affected files, classes/modules, interfaces, and callers/dependents]
- **Boundaries & data/API/config impact**: [contracts, schemas, state, persistence, or config surfaces touched]
- **Test suites impacted**: [unit, BDD, integration, or E2E suites requiring updates or new coverage]

### User Experience Impact

- **Affected user flows**: [end-to-end journeys, navigation, or interaction paths changed]
- **States & edge cases**: [initial, loading, empty, error, offline, or boundary states affected]
- **Accessibility, compatibility & regression risks**: [keyboard/screen-reader, responsive, light/dark, or backward-compatibility impact]

## Design Reference
<!-- Optional — include only for UI/frontend issues with Stitch Canvas mockups or DESIGN.md; omit completely for non-UI issues. Resolve URLs with `stitch url project` / `stitch url node`. -->

- **Stitch Project**: [<Project Title>](https://stitch.google.com/projects/<projectId>) (`<projectId>`)
- **DESIGN.md**: `DESIGN.md` (Stitch project file and/or committed repo path)

| Node / Screen ID | Title / State Variant | ETag | Canvas Link |
| --- | --- | --- | --- |
| `<node_id>` | [Screen title, e.g. Initial Load / Collapsed State / Dark Mode] | `<optional-etag>` | [Open in Stitch Canvas](https://stitch.google.com/projects/<projectId>?node-id=<node_id>) |

## Acceptance Criteria

### AC1: [Observable happy path]

**Given** [precondition]
**When** [action]
**Then** [observable outcome]

### AC2: [Observable boundary or error behavior]

**Given** [precondition]
**When** [action]
**Then** [observable error or fallback outcome]

## Functional Requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| FR1 | [executable software behavior] | Must |

## Out of Scope

- [Adjacent software behavior intentionally excluded from this issue]

## Implementation Guidance

<!-- Architectural blueprint only — never paste implementation code dumps or diffs. -->

### Technology & Stack Best Practices

- [Idiomatic conventions, framework patterns, security/resilience norms, and repo tooling rules for this project's stack]

### SOLID & Architecture Blueprint

- **Responsibilities & boundaries (SRP/OCP)**: [target module ownership, extension points, and how to avoid God-file or blast-radius creep]
- **Contracts & dependency seams (LSP/ISP/DIP)**: [narrow interfaces, injected dependencies, and offline test seams]
- **Compatibility, rollout & verification constraints**: [cold-start/upgrade safety, migration/fallback strategy, and key Tier 1/Tier 2 proof points]
```
