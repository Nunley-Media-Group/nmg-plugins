# Bug Report Issue Template

Use for `bug` issues. Keep the title verb-first describing the fix, ground root
cause in the repo, and keep bodies free of manual dependency lines.

```markdown
## Bug Report

[Concise description of the incorrect observable behavior.]

## Root Cause Analysis

[Repository-grounded hypothesis: affected code paths, incorrect logic, and trigger.]

## Reproduction Steps

1. [Precondition]
2. [Action]
3. [Triggering step]

## Expected Behavior

[Observable correct behavior.]

## Actual Behavior

[Observable incorrect behavior.]

## Environment

| Factor | Value |
| --- | --- |
| **OS / Platform** | [only when relevant to reproduction] |
| **Version / Commit** | [relevant version or commit] |

## Impact Analysis

### Code & Functionality Impact

- **Impacted modules & files**: [affected files, callers/dependents, and related subsystems]
- **Boundaries & data/API/config impact**: [contracts, persisted state, migrations, or config surfaces touched]
- **Test suites impacted**: [regression unit, BDD, integration, or E2E suites requiring updates or new coverage]

### User Experience Impact

- **Affected user flows**: [end-to-end journeys or interactions affected by the bug and its fix]
- **States & edge cases**: [initial, loading, empty, error, offline, or boundary states impacted]
- **Accessibility, compatibility & regression risks**: [user-visible side effects, upgrade safety, or regression risks]

## Design Reference
<!-- Optional — include only for UI/frontend bugs with Stitch Canvas mockups or DESIGN.md; omit completely for non-UI bugs. Resolve URLs with `stitch url project` / `stitch url node`. -->

- **Stitch Project**: [<Project Title>](https://stitch.google.com/projects/<projectId>) (`<projectId>`)
- **DESIGN.md**: `DESIGN.md` (Stitch project file and/or committed repo path)

| Node / Screen ID | Expected Screen / State | ETag | Canvas Link |
| --- | --- | --- | --- |
| `<node_id>` | [Expected visual state from Stitch Canvas] | `<optional-etag>` | [Open in Stitch Canvas](https://stitch.google.com/projects/<projectId>?node-id=<node_id>) |

## Acceptance Criteria

### AC1: Bug Is Fixed

**Given** [reproduction precondition]
**When** [action that previously triggered the bug]
**Then** [observable correct behavior]

### AC2: Related Behavior Is Preserved

**Given** [related scenario]
**When** [related action]
**Then** [existing behavior remains intact]

## Functional Requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| FR1 | [corrective software behavior] | Must |

## Out of Scope

- [Adjacent improvement intentionally excluded from this fix]

## Implementation Guidance

<!-- Architectural blueprint only — never paste implementation code dumps or diffs. -->

### Technology & Stack Best Practices

- [Idiomatic conventions, error-handling/resilience patterns, and repo tooling rules for fixing this bug cleanly]

### SOLID & Architecture Blueprint

- **Root-cause boundary & modularity (SRP/OCP)**: [minimal surgical fix boundary, avoiding patch-stacking or God-file growth]
- **Contracts & dependency seams (LSP/ISP/DIP)**: [interfaces, injected dependencies, and offline regression-test seams]
- **Compatibility, rollout & verification constraints**: [cold-start/upgrade safety, fallback behavior, and key Tier 1/Tier 2 proof points]
```
