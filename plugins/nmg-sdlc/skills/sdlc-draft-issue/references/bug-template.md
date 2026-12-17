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

## Design Reference
<!-- Optional — include only for UI/frontend bugs with Stitch Canvas mockups or DESIGN.md; omit completely for non-UI bugs. Resolve URLs with `stitch url project` / `stitch url node`. -->

- **Stitch Project**: [<Project Title>](https://stitch.google.com/projects/<projectId>) (`<projectId>`)
- **DESIGN.md**: `DESIGN.md` (Stitch project file and/or committed repo path)

| Node / Screen ID | Expected Screen / State | Canvas Link |
| --- | --- | --- |
| `<node_id>` | [Expected visual state from Stitch Canvas] | [Open in Stitch Canvas](https://stitch.google.com/projects/<projectId>?node-id=<node_id>) |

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
```
