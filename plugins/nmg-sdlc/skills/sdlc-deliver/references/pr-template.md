# Pull Request Body Template

Use this structure when opening or updating a delivery PR via `gh api`:

```markdown
Closes #<N>

## Summary
- <1–3 concise bullets describing the delivered behavior>

## Acceptance Criteria → Verification Evidence

| AC | Criterion | Proof (Test / Live Run / Artifact) |
| --- | --- | --- |
| AC1 | <criterion summary> | `<exact command or scenario>` — passed at `<short-sha>` |

## Verification Summary
- **Tier 1**: `<commands>` — passed
- **Tier 2**: `<live stack / simulator / browser case, or "N/A — <reason>">` (note if unrunnable on cloud host; do not auto-merge)
- **Visual / Log Inspection**: `<screenshots/video reviewed + crash/error logs clean, or N/A>`
- **Fresh-Context Review**: Passed against `REVIEW.md` (`0` Important findings remaining)
- **Version**: `<X.Y.Z>` (`<patch|minor|major>`) or `N/A (no VERSION file)`
```
