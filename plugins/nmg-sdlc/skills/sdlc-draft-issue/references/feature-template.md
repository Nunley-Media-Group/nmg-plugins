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

## Design Reference
<!-- Optional — include only for UI/frontend issues with Stitch Canvas mockups or DESIGN.md; omit completely for non-UI issues. Resolve URLs with `stitch url project` / `stitch url node`. -->

- **Stitch Project**: [<Project Title>](https://stitch.google.com/projects/<projectId>) (`<projectId>`)
- **DESIGN.md**: `DESIGN.md` (Stitch project file and/or committed repo path)

| Node / Screen ID | Title / State Variant | Canvas Link |
| --- | --- | --- |
| `<node_id>` | [Screen title, e.g. Initial Load / Collapsed State / Dark Mode] | [Open in Stitch Canvas](https://stitch.google.com/projects/<projectId>?node-id=<node_id>) |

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

## Technical Notes

[Interface, data, security, compatibility, or verification constraints that affect implementation.]
```
